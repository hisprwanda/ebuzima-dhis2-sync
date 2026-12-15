// Aggregations beyond a plain count / sum, shared by the browser app and the runner.
//
//   fast engine : ERPNext does the arithmetic (count / sum), also split into category option combos
//                 by sex, age group, ... - each split is one more filtered query (see expandBreakdown)
//   row engine  : the individual records are read and counted here. Needed for "distinct patients",
//                 "new cases" (first ever), repeat visits, "N or more visits", bed-days, conditions on
//                 a child table (e.g. an encounter's diagnosis) and splits by a field of the patient
//                 record (e.g. age from the patient's date of birth).
//   calculated  : a ratio / percentage of two other mappings of the same data set.
import { buildFilters, computeValue, getList } from './erpnext.mjs'
import { getLimits } from './limits.mjs'
import { stockValues, stockIssue } from './stock.mjs'
import { classifyValue, compileRules, normalizeText, topUnclassified } from './classify.mjs'

export const AGGREGATIONS = [
    { value: 'count', label: 'Count records', rows: false },
    { value: 'sum', label: 'Sum a field', rows: false },
    { value: 'distinct', label: 'Count distinct patients (or any other field)', rows: true },
    { value: 'new', label: 'New cases: patients with no earlier matching record', rows: true },
    { value: 'repeat', label: 'Repeat visits: records that are not a patient’s first', rows: true },
    { value: 'atleast', label: 'Patients with N or more records in the period', rows: true },
    { value: 'beddays', label: 'Bed-days: days occupied between two date fields', rows: true },
    { value: 'stock', label: 'Stock: balance, receipts, issues or stock-out days (stock ledger)', rows: true },
]
export const ROW_AGGS = new Set(AGGREGATIONS.filter((a) => a.rows).map((a) => a.value))

export const isCalc = (m) => m.source === 'calc'
export const hasBreakdown = (m) => !!(m.breakdown && m.breakdown.by)
export const bucketsOf = (m) => (hasBreakdown(m) ? m.breakdown.buckets || [] : [])
export const entityOf = (m) => m.entityField || 'patient'

// Must the individual records be read (row engine) rather than let ERPNext count?
export const needsRows = (m) =>
    !isCalc(m) &&
    m.source !== 'report' &&
    (ROW_AGGS.has(m.aggregation) ||
        !!m.childDoctype ||
        (hasBreakdown(m) && m.breakdown.source === 'patient') ||
        isExtended(m))

export function bucketLabel(b, by) {
    if (b.label) return b.label
    if (by === 'age') {
        const hasMax = b.max !== '' && b.max !== null && b.max !== undefined
        return hasMax ? `${b.min}-${b.max}` : `${b.min}+`
    }
    return String(b.value ?? '')
}

// ---- dates ---------------------------------------------------------------------------------
const DAY = 86400000
const dayOf = (s) => {
    const t = String(s || '').slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null
    return Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10))
}
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)

// Whole years between a date of birth and a reference date; null when either is not a date.
export function ageOn(dob, asOf) {
    const b = dayOf(dob)
    const a = dayOf(asOf)
    if (b === null || a === null || b > a) return null
    const bd = new Date(b)
    const ad = new Date(a)
    let years = ad.getUTCFullYear() - bd.getUTCFullYear()
    const beforeBirthday =
        ad.getUTCMonth() < bd.getUTCMonth() ||
        (ad.getUTCMonth() === bd.getUTCMonth() && ad.getUTCDate() < bd.getUTCDate())
    if (beforeBirthday) years--
    return years
}

// A date `years` years before `date` (Feb 29 falls back to Feb 28).
function yearsBefore(date, years) {
    const d = new Date(dayOf(date))
    const y = d.getUTCFullYear() - years
    const m = d.getUTCMonth()
    let day = d.getUTCDate()
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
    day = Math.min(day, last)
    return isoDay(Date.UTC(y, m, day))
}

// Days a stay occupied a bed within [start, end]. The day of admission counts, the day of discharge
// does not; a stay that starts and ends on the same day counts as one. No end = still admitted.
export function bedDays(startValue, endValue, range) {
    const s = dayOf(startValue)
    if (s === null) return 0
    const ps = dayOf(range.start)
    const pe = dayOf(range.end) + DAY // first day after the period
    const e = dayOf(endValue)
    const from = Math.max(s, ps)
    const to = Math.min(e === null ? pe : e, pe)
    let d = Math.round((to - from) / DAY)
    if (d <= 0) d = s >= ps && s < pe && (e === null || e <= s) && e !== null ? 1 : 0
    return Math.max(0, d)
}

// ---- splits that ERPNext can do itself ----------------------------------------------------
function extraFilters(m) {
    const t = (m.filters || '').trim()
    if (!t) return []
    const parsed = JSON.parse(t)
    if (!Array.isArray(parsed)) throw new Error('Filters must be a JSON array')
    return parsed
}

// One mapping with a split (sex, age group, ...) becomes one mapping per bucket, each with its own
// category option combo and an extra filter. Mappings that need the row engine, or have no split,
// come back unchanged.
export function expandBreakdown(m, range) {
    if (!hasBreakdown(m) || needsRows(m) || isCalc(m) || m.source === 'report') return [m]
    const bd = m.breakdown
    let base
    try {
        base = extraFilters(m)
    } catch (e) {
        return [m] // the invalid filter is reported when the mapping is computed
    }
    const out = []
    for (const b of bd.buckets || []) {
        const added = []
        if (bd.by === 'field') {
            added.push([bd.field, '=', b.value])
        } else {
            const asOf = range?.end || isoDay(Date.now())
            const hasMax = b.max !== '' && b.max !== null && b.max !== undefined
            added.push([bd.dobField || 'dob', '<=', yearsBefore(asOf, Number(b.min) || 0)])
            if (hasMax) added.push([bd.dobField || 'dob', '>', yearsBefore(asOf, Number(b.max) + 1)])
        }
        const label = bucketLabel(b, bd.by)
        out.push({
            ...m,
            breakdown: undefined,
            baseName: m.name,
            name: `${m.name || m.doctype} [${label}]`,
            categoryOptionCombo: b.categoryOptionCombo,
            filters: JSON.stringify([...base, ...added]),
        })
    }
    return out
}

// ---- the row engine ------------------------------------------------------------------------
const chunk = (arr, n) => {
    const out = []
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
    return out
}

async function fetchAll(baseUrl, creds, params, counter) {
    const { erpPageSize, erpMaxRows } = getLimits()
    const rows = []
    for (let start = 0; ; start += erpPageSize) {
        const page = await getList(baseUrl, creds, {
            order_by: 'name asc',
            ...params,
            limit_start: start,
            limit_page_length: erpPageSize,
        })
        if (!Array.isArray(page)) throw new Error('ERPNext returned an unexpected answer for a record list')
        rows.push(...page)
        counter.n += page.length
        if (counter.n > erpMaxRows) {
            throw new Error(
                `More than ${erpMaxRows} records are needed for one period. Narrow the filters, send a shorter period, or raise the record limit in the load controls.`
            )
        }
        if (page.length < erpPageSize) break
    }
    return rows
}

// ---- sources: one or several forms behind one indicator -----------------------------------------
// The mapping itself is the first form. `m.sources` adds more (Malaria is recorded in Outpatient
// Consultation, Patient Encounter, Inpatient, Antenatal, Maternity ...). Every form is read into the same
// plain record { src, name, company, entity, patient, date, raw } so counting does not care where it came from.
//
// Options of a form (all optional, the extra forms inherit company / entity / sum fields from the first):
//   childDoctype, childFilters  only records with a matching row in that table (a diagnosis)
//   childLink                   the table is a separate doctype that links to the record by this field
//                               (otherwise it is a child table of the record)
//   childMode                   'parent' (default): read the records, then look for the diagnosis rows
//                               'child-first': find the (few) diagnosis rows of the period first, then only
//                               those records - far cheaper for a rare diagnosis among many visits
//   parentDoctype               the form is itself a child table (e.g. Rapid Test rows); its patient, company
//                               and date come from the parent record named here
//   resultField, resultClass    only records whose free-text result field classifies as this class
const SRC_KEYS = [
    'doctype', 'companyField', 'dateField', 'entityField', 'filters', 'childDoctype', 'childFilters', 'childLink',
    'childMode', 'parentDoctype', 'parentFilters', 'resultField', 'resultClass', 'sumField', 'startField',
    'endField', 'patientField', 'bdField',
]

export function sourcesOf(m) {
    const primary = {
        name: m.doctype,
        ...Object.fromEntries(SRC_KEYS.map((k) => [k, m[k]])),
        entityField: entityOf(m),
        patientField: m.breakdown?.patientField,
        bdField: undefined,
    }
    const extra = (m.sources || []).map((s, i) => {
        const o = Object.fromEntries(SRC_KEYS.map((k) => [k, s[k]]))
        return {
            ...o,
            name: s.name || s.doctype || `form ${i + 2}`,
            companyField: s.companyField || m.companyField,
            dateField: s.dateField || m.dateField,
            entityField: s.entityField || entityOf(m),
            sumField: s.sumField || m.sumField,
            startField: s.startField || m.startField,
            endField: s.endField || m.endField,
            childMode: s.childMode,
        }
    })
    return [primary, ...extra]
}

const linksOf = (m) =>
    (m.links || []).map((l, i) => ({
        name: l.name || l.doctype || `link ${i + 1}`,
        type: l.type === 'excludes' ? 'excludes' : 'requires',
        ...Object.fromEntries(SRC_KEYS.map((k) => [k, l[k]])),
        companyField: l.parentDoctype ? l.companyField : '',
        entityField: l.entityField || entityOf(m),
        beforeDays: Math.max(0, Number(l.beforeDays) || 0),
        afterDays: Math.max(0, Number(l.afterDays) || 0),
    }))

// Everything that needs more than the single-form engine.
export const isExtended = (m) =>
    !!((m.sources && m.sources.length) || (m.links && m.links.length) || m.resultField || m.ageAt === 'record' ||
        m.childMode === 'child-first' || m.childLink || m.parentDoctype)

// Why a mapping with these options cannot run yet ('' = fine).
export function extendedIssue(m) {
    if (m.aggregation === 'stock') return stockIssue(m)
    const need = (o, label) => {
        if (!o.doctype) return `${label}: choose the form`
        if (!o.parentDoctype && !o.dateField) return `${label}: choose the date field`
        if (o.parentDoctype && !o.dateField) return `${label}: choose the date field of the parent form`
        if (o.resultField && !o.resultClass) return `${label}: say which result class to count`
        if (o.childDoctype && o.childLink && o.childMode === 'child-first' && !(o.childFilters || '').trim()) return `${label}: add a condition for the diagnosis table`
        return ''
    }
    for (const [i, s] of (m.sources || []).entries()) {
        const issue = need({ ...s, dateField: s.dateField || m.dateField }, `Extra form ${i + 1}`)
        if (issue) return issue
    }
    for (const [i, l] of (m.links || []).entries()) {
        const issue = need(l, `Linked record ${i + 1}`)
        if (issue) return issue
    }
    if (m.resultField && !m.resultClass) return 'Choose which result class to count'
    return ''
}

const shiftDay = (date, days) => isoDay(dayOf(date) + days * DAY)

// The records of ONE form in a window. window: { kind: 'between', from, to } | { kind: 'before', to } |
// { kind: 'overlap', from, to } (bed-days: stays that touch the period).
async function fetchSource({ baseUrl, creds, m, src, srcIndex, companies, window, entityIn, counter, classifier, diag, extraFields = [] }) {
    const { dateField, companyField, entityField } = src
    const filtersOf = (text, what) => {
        const t = (text || '').trim()
        if (!t) return []
        let v
        try {
            v = JSON.parse(t)
        } catch (e) {
            throw new Error(`${what} are not valid JSON`)
        }
        if (!Array.isArray(v)) throw new Error(`${what} must be a JSON array`)
        return v
    }
    const own = filtersOf(src.filters, `Filters of ${src.name}`)
    const windowFilters = (field) =>
        !field || !window
            ? []
            : window.kind === 'before'
              ? [[field, '<', window.to]]
              : [[field, 'between', [window.from, window.to]]]

    const rawFields = new Set(extraFields)
    if (src.sumField) rawFields.add(src.sumField)
    if (src.startField) rawFields.add(src.startField)
    if (src.endField) rawFields.add(src.endField)
    if (src.resultField) rawFields.add(src.resultField)
    if (src.bdField) rawFields.add(src.bdField)
    if (src.patientField) rawFields.add(src.patientField)

    const toRec = (row, parent) => {
        const p = parent || row
        const entity = entityField ? p[entityField] : undefined
        return {
            src: srcIndex,
            name: row.name,
            company: companyField ? p[companyField] ?? '' : '',
            entity: entity === null || entity === undefined || entity === '' ? undefined : entity,
            patient: (src.patientField && !parent ? row[src.patientField] : undefined) || entity || undefined,
            date: dateField ? String(p[dateField] ?? '') : '',
            raw: row,
        }
    }

    let recs
    if (src.parentDoctype) {
        // the form is a child table: patient / company / date come from the parent record
        const pFields = [...new Set(['name', companyField, dateField, entityField].filter(Boolean))]
        const pFilters = [...filtersOf(src.parentFilters, `Parent filters of ${src.name}`), ...windowFilters(dateField)]
        if (entityIn) pFilters.push([entityField, 'in', entityIn])
        const parents = new Map()
        const chunks = companyField && companies ? chunk(companies, 40) : [null]
        for (const cs of chunks) {
            const rows = await fetchAll(baseUrl, creds, {
                doctype: src.parentDoctype,
                fields: pFields,
                filters: cs ? [...pFilters, [companyField, 'in', cs]] : pFilters,
            }, counter)
            rows.forEach((r) => parents.set(r.name, r))
        }
        recs = []
        const cFields = [...new Set(['name', 'parent', ...rawFields])]
        await Promise.all(
            chunk([...parents.keys()], 200).map(async (ns) => {
                const rows = await fetchAll(baseUrl, creds, {
                    doctype: src.doctype,
                    parent: src.parentDoctype,
                    fields: cFields,
                    filters: [...own, ['parent', 'in', ns]],
                    order_by: 'parent asc',
                }, counter)
                for (const r of rows) recs.push(toRec(r, parents.get(r.parent)))
            })
        )
    } else {
        const fields = [...new Set(['name', companyField, dateField, entityField, ...rawFields].filter(Boolean))]
        const overlap = window && window.kind === 'overlap'
        let filters = [...own]
        let or_filters
        if (overlap) {
            if (!src.startField) throw new Error('Bed-days needs the admission date field')
            filters.push([src.startField, '<=', `${window.to} 23:59:59`])
            if (src.endField) or_filters = [[src.endField, '>=', window.from], [src.endField, 'is', 'not set']]
        } else {
            filters = [...filters, ...windowFilters(dateField)]
        }
        if (entityIn) filters.push([entityField, 'in', entityIn])

        let names = null
        if (src.childDoctype && src.childMode === 'child-first' && window && window.kind === 'between') {
            names = await childFirstNames({ baseUrl, creds, src, window, counter, filtersOf, margin: Number(m.childWindowDays) >= 0 ? Number(m.childWindowDays) : 3 })
        }
        recs = []
        const wanted = companies ? new Set(companies) : null
        if (names) {
            await Promise.all(
                chunk([...names], 200).map(async (ns) => {
                    const rows = await fetchAll(baseUrl, creds, { doctype: src.doctype, fields, filters: [...filters, ['name', 'in', ns]], ...(or_filters ? { or_filters } : {}) }, counter)
                    for (const r of rows) {
                        const rec = toRec(r)
                        if (!companyField || !wanted || wanted.has(rec.company)) recs.push(rec)
                    }
                })
            )
        } else {
            const chunks = companyField && companies ? chunk(companies, 40) : [null]
            for (const cs of chunks) {
                const rows = await fetchAll(baseUrl, creds, {
                    doctype: src.doctype,
                    fields,
                    filters: cs ? [...filters, [companyField, 'in', cs]] : filters,
                    ...(or_filters ? { or_filters } : {}),
                }, counter)
                rows.forEach((r) => recs.push(toRec(r)))
            }
            if (src.childDoctype) {
                const ok = await childParents({ baseUrl, creds, src, names: recs.map((r) => r.name), counter, filtersOf })
                recs = recs.filter((r) => ok.has(r.name))
            }
        }
    }

    if (src.resultField && src.resultClass) {
        const keep = []
        for (const r of recs) {
            const text = r.raw[src.resultField]
            const cls = classifyValue(text, classifier)
            if (cls === null && diag) {
                const t = normalizeText(text) || '(empty)'
                diag.unclassified.set(t, (diag.unclassified.get(t) || 0) + 1)
            }
            if (cls === src.resultClass) keep.push(r)
        }
        recs = keep
    }
    return recs
}

// names (of the given records) that have a matching row in the diagnosis table
async function childParents({ baseUrl, creds, src, names, counter, filtersOf }) {
    const cf = filtersOf(src.childFilters, `Conditions on ${src.childDoctype}`)
    const found = new Set()
    await Promise.all(
        chunk(names, 200).map(async (ns) => {
            const link = src.childLink
            const rows = await fetchAll(baseUrl, creds, link
                ? { doctype: src.childDoctype, fields: [link], filters: [...cf, [link, 'in', ns]], order_by: `${link} asc` }
                : { doctype: src.childDoctype, parent: src.doctype, fields: ['parent'], filters: [...cf, ['parent', 'in', ns]], order_by: 'parent asc' },
            counter)
            rows.forEach((r) => found.add(link ? r[link] : r.parent))
        })
    )
    return found
}

// Diagnosis rows of the period first (by their own creation time, a few days of margin each side), so only
// the records they belong to are read.
async function childFirstNames({ baseUrl, creds, src, window, counter, filtersOf, margin }) {
    const cf = filtersOf(src.childFilters, `Conditions on ${src.childDoctype}`)
    const from = `${shiftDay(window.from, -margin)} 00:00:00`
    const to = `${shiftDay(window.to, margin)} 23:59:59`
    const link = src.childLink
    const rows = await fetchAll(baseUrl, creds, link
        ? { doctype: src.childDoctype, fields: [link], filters: [...cf, ['creation', 'between', [from, to]]], order_by: `${link} asc` }
        : { doctype: src.childDoctype, parent: src.doctype, fields: ['parent'], filters: [...cf, ['creation', 'between', [from, to]]], order_by: 'parent asc' },
    counter)
    return new Set(rows.map((r) => (link ? r[link] : r.parent)).filter(Boolean))
}

// Values of one row-engine mapping for every company in one period:
//   Map(company -> [{ bucket: index | null, value }])
// `diag` (optional) is filled with what was read, for the "test" box: { sources, links, unclassified }.
export async function rowsValues({ baseUrl, creds, mapping: m, companies, range, diag }) {
    if (m.aggregation === 'stock') return stockValues({ baseUrl, creds, mapping: m, companies, range, diag })
    const agg = m.aggregation || 'count'
    const bd = hasBreakdown(m) ? m.breakdown : null
    const buckets = bd ? bd.buckets || [] : []
    const counter = { n: 0 }
    const sources = sourcesOf(m)
    const links = linksOf(m)
    const d = diag || {}
    d.sources = d.sources || {}
    d.links = d.links || {}
    d.unclassified = d.unclassified || new Map()

    const patientSource = !!(bd && bd.source === 'patient')
    const usesResult = [...sources, ...links].some((s) => s.resultField)
    const classifier = usesResult ? compileRules(m.classify && m.classify.rules) : []
    const needEntity = ['distinct', 'new', 'repeat', 'atleast'].includes(agg) || links.length > 0 || patientSource
    sources.forEach((s, i) => {
        if (!s.doctype) throw new Error(`Form ${i + 1} is not chosen`)
        if (!needEntity) s.entityField = ''
        if (!bd || patientSource) s.bdField = ''
        else s.bdField = s.bdField || (bd.by === 'field' ? bd.field : bd.dobField || 'dob')
        if (agg !== 'sum') s.sumField = ''
        if (agg !== 'beddays') {
            s.startField = ''
            s.endField = ''
        }
    })
    const withCompany = sources.filter((s) => s.companyField)
    if (withCompany.length && withCompany.length !== sources.length) {
        throw new Error('Every form needs a company field (or none of them)')
    }
    const hasCompany = withCompany.length > 0

    // 1. the records of every form in the period
    const window = agg === 'beddays' ? { kind: 'overlap', from: range.start, to: range.end } : { kind: 'between', from: range.start, to: range.end }
    let recs = []
    for (const [i, src] of sources.entries()) {
        if (agg !== 'beddays' && !src.dateField) throw new Error(`${src.name}: choose the date field`)
        const part = await fetchSource({ baseUrl, creds, m, src, srcIndex: i, companies, window, counter, classifier, diag: d })
        d.sources[src.name] = (d.sources[src.name] || 0) + part.length
        recs.push(...part)
    }

    // 2. linked records: a positive test within 3 days, a delivery in the previous 42 days ...
    for (const link of links) {
        if (!link.doctype || !link.dateField) throw new Error(`${link.name}: choose the form and its date field`)
        const lo = shiftDay(range.start, -link.beforeDays)
        const hi = shiftDay(range.end, link.afterDays)
        const entities = [...new Set(recs.map((r) => r.entity).filter(Boolean))]
        const byEntity = new Map()
        await Promise.all(
            chunk(entities, 200).map(async (ns) => {
                const linked = await fetchSource({
                    baseUrl, creds, m, src: link, srcIndex: -1, companies: null,
                    window: { kind: 'between', from: lo, to: hi }, entityIn: ns, counter, classifier, diag: d,
                })
                for (const l of linked) {
                    const t = dayOf(l.date)
                    if (l.entity === undefined || t === null) continue
                    if (!byEntity.has(l.entity)) byEntity.set(l.entity, [])
                    byEntity.get(l.entity).push(t)
                }
            })
        )
        let kept = 0
        const before = recs.length
        recs = recs.filter((r) => {
            const t = dayOf(r.date)
            const hit =
                r.entity !== undefined &&
                t !== null &&
                (byEntity.get(r.entity) || []).some((x) => x >= t - link.beforeDays * DAY && x <= t + link.afterDays * DAY)
            const ok = link.type === 'excludes' ? !hit : hit
            if (ok) kept++
            return ok
        })
        d.links[link.name] = { kept, dropped: before - kept }
    }

    // group by company
    const byCompany = new Map()
    for (const r of recs) {
        const c = hasCompany ? r.company : ''
        if (!byCompany.has(c)) byCompany.set(c, [])
        byCompany.get(c).push(r)
    }

    // 3. attributes of the patient behind each record (sex, date of birth, ...)
    const patients = new Map()
    if (patientSource) {
        const attr = bd.by === 'field' ? bd.field : bd.dobField || 'dob'
        const ids = [...new Set(recs.map((r) => r.patient).filter(Boolean))]
        await Promise.all(
            chunk(ids, 200).map(async (ns) => {
                const rows = await fetchAll(baseUrl, creds, { doctype: bd.patientDoctype || 'Patient', fields: ['name', attr], filters: [['name', 'in', ns]] }, counter)
                rows.forEach((r) => patients.set(r.name, r[attr]))
            })
        )
    }

    // 4. records of the same patient before the period, in any of the forms (for "new" and "repeat")
    const seen = new Set()
    if (agg === 'new' || agg === 'repeat') {
        const ids = [...new Set(recs.map((r) => r.entity).filter(Boolean))]
        for (const src of sources) {
            if (!src.dateField) throw new Error(`${src.name}: this aggregation needs a date field`)
            const plain = !src.childDoctype && !src.parentDoctype && !src.resultField
            await Promise.all(
                chunk(ids, 200).map(async (ns) => {
                    let rows
                    if (plain) {
                        const groupFields = [src.companyField, src.entityField].filter(Boolean)
                        let base = []
                        try {
                            base = JSON.parse((src.filters || '').trim() || '[]')
                        } catch (e) {
                            throw new Error(`Filters of ${src.name} are not valid JSON`)
                        }
                        const params = {
                            doctype: src.doctype,
                            fields: groupFields,
                            filters: [...base, [src.dateField, '<', range.start], [src.entityField, 'in', ns]],
                        }
                        try {
                            rows = await fetchAll(baseUrl, creds, {
                                ...params,
                                group_by: groupFields.join(', '),
                                order_by: groupFields.map((g) => `${g} asc`).join(', '),
                            }, counter)
                        } catch (e) {
                            // an older ERPNext that refuses grouping: read the rows and de-duplicate here
                            if (e.status !== 417 && e.status !== 400 && e.status !== 500) throw e
                            rows = await fetchAll(baseUrl, creds, params, counter)
                        }
                        rows.forEach((r) => seen.add(`${hasCompany ? r[src.companyField] : ''}\u0000${r[src.entityField]}`))
                    } else {
                        rows = await fetchSource({
                            baseUrl, creds, m, src, srcIndex: 0, companies: null,
                            window: { kind: 'before', to: range.start }, entityIn: ns, counter, classifier, diag: d,
                        })
                        rows.forEach((r) => seen.add(`${hasCompany ? r.company : ''}\u0000${r.entity}`))
                    }
                })
            )
        }
    }

    // bucket of a record: index into `buckets`, -1 when it fits none (it is then left out)
    const bucketOf = (r) => {
        const src = sources[r.src]
        const v = patientSource ? patients.get(r.patient) : r.raw[src.bdField]
        if (bd.by === 'field') return buckets.findIndex((b) => String(b.value ?? '').trim() === String(v ?? '').trim())
        const asOf = m.ageAt === 'record' && dayOf(r.date) !== null ? r.date.slice(0, 10) : range.end
        const age = ageOn(v, asOf)
        if (age === null) return -1
        return buckets.findIndex((b) => {
            const hasMax = b.max !== '' && b.max !== null && b.max !== undefined
            return age >= Number(b.min) && (!hasMax || age <= Number(b.max))
        })
    }

    const measure = (part, company) => {
        const round = (n) => Math.round(n * 1000) / 1000
        const ids = part.map((r) => r.entity).filter((x) => x !== null && x !== undefined && x !== '')
        const isNew = (id) => !seen.has(`${company}\u0000${id}`)
        switch (agg) {
            case 'sum':
                return round(part.reduce((a, r) => a + (Number(r.raw[sources[r.src].sumField]) || 0), 0))
            case 'distinct':
                return new Set(ids).size
            case 'new':
                return [...new Set(ids)].filter(isNew).length
            case 'repeat':
                return part.length - [...new Set(ids)].filter(isNew).length
            case 'atleast': {
                const counts = new Map()
                ids.forEach((id) => counts.set(id, (counts.get(id) || 0) + 1))
                const n = Math.max(1, Number(m.minCount) || 1)
                return [...counts.values()].filter((c) => c >= n).length
            }
            case 'beddays':
                return part.reduce((a, r) => {
                    const s = sources[r.src]
                    return a + bedDays(r.raw[s.startField], s.endField ? r.raw[s.endField] : null, range)
                }, 0)
            default:
                return part.length
        }
    }

    const out = new Map()
    for (const company of companies) {
        const rows = byCompany.get(hasCompany ? company : '') || []
        const key = hasCompany ? company : ''
        if (!bd) {
            out.set(company, [{ bucket: null, value: measure(rows, key) }])
            continue
        }
        const parts = buckets.map(() => [])
        for (const r of rows) {
            const i = bucketOf(r)
            if (i >= 0) parts[i].push(r)
        }
        out.set(company, parts.map((p, i) => ({ bucket: i, value: measure(p, key) })))
    }
    return out
}


// ---- calculated mappings (ratio / percentage) ---------------------------------------------
export const baseName = (m) => m.baseName || m.name

// Value of a calculated mapping from the already computed rows of one period and company.
// -> { value } | { error } | { skip, note }
export function calcRatio(m, rows) {
    const find = (name) => rows.filter((r) => baseName(r.mapping) === name)
    const part = (name, what) => {
        if (!name) return { error: `Choose the ${what} mapping` }
        const found = find(name)
        if (!found.length) return { error: `${what} mapping “${name}” was not found (labels must match exactly)` }
        const bad = found.find((r) => r.error)
        if (bad) return { error: `${what} “${name}” failed: ${bad.error}` }
        return { value: found.reduce((a, r) => a + Number(r.value || 0), 0) }
    }
    const n = part(m.numerator, 'numerator')
    if (n.error) return n
    const d = part(m.denominator, 'denominator')
    if (d.error) return d
    if (d.value === 0) return { skip: true, note: 'denominator is 0, nothing to send' }
    const mult = m.multiplier === '' || m.multiplier === undefined ? 100 : Number(m.multiplier)
    const dec = m.decimals === '' || m.decimals === undefined ? 1 : Math.max(0, Math.min(6, Number(m.decimals)))
    const f = 10 ** dec
    return { value: Math.round((n.value / d.value) * mult * f) / f }
}

// ---- trying a mapping out (the "Test against ERPNext" box) -----------------------------------
// -> [{ label, value }]
export async function previewMapping({ baseUrl, creds, mapping: m, company, range }) {
    if (isCalc(m)) return { note: 'Calculated from the other two mappings when data is sent.', values: [] }
    if (needsRows(m)) {
        const diag = {}
        const map = await rowsValues({ baseUrl, creds, mapping: m, companies: [company], range, diag })
        const bd = hasBreakdown(m) ? m.breakdown : null
        return {
            details: describeDiag(diag),
            values: (map.get(company) || []).map((r) => ({
                label: bd ? bucketLabel((bd.buckets || [])[r.bucket], bd.by) : 'Value',
                value: r.value,
            })),
        }
    }
    const parts = expandBreakdown(m, range)
    const values = []
    for (const e of parts) {
        values.push({ label: e === m ? 'Value' : e.name, value: await computeValue(baseUrl, creds, e, company, range) })
    }
    return { values }
}

// A few plain lines about what a row-engine test read, for the test box.
export function describeDiag(d) {
    const lines = []
    for (const [name, n] of Object.entries(d.sources || {})) lines.push(`${name}: ${n} record(s) in the period`)
    for (const [name, v] of Object.entries(d.links || {})) lines.push(`${name}: ${v.kept} kept, ${v.dropped} dropped`)
    if (d.items) lines.push(`${d.items.length} item(s) matched the pattern${d.items.length ? ': ' + d.items.slice(0, 8).join(', ') : ''}`)
    if (d.unclassified && d.unclassified.size) {
        lines.push('Results no rule recognised: ' + topUnclassified(d.unclassified).map((x) => `“${x.text}” ×${x.count}`).join(', '))
    }
    return lines
}
