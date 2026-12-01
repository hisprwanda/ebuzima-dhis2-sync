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

export const AGGREGATIONS = [
    { value: 'count', label: 'Count records', rows: false },
    { value: 'sum', label: 'Sum a field', rows: false },
    { value: 'distinct', label: 'Count distinct patients (or any other field)', rows: true },
    { value: 'new', label: 'New cases: patients with no earlier matching record', rows: true },
    { value: 'repeat', label: 'Repeat visits: records that are not a patient’s first', rows: true },
    { value: 'atleast', label: 'Patients with N or more records in the period', rows: true },
    { value: 'beddays', label: 'Bed-days: days occupied between two date fields', rows: true },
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
    (ROW_AGGS.has(m.aggregation) || !!m.childDoctype || (hasBreakdown(m) && m.breakdown.source === 'patient'))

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

// Values of one row-engine mapping for every company in one period:
//   Map(company -> [{ bucket: index | null, value }])
export async function rowsValues({ baseUrl, creds, mapping: m, companies, range }) {
    const agg = m.aggregation || 'count'
    const entity = entityOf(m)
    const bd = hasBreakdown(m) ? m.breakdown : null
    const buckets = bd ? bd.buckets || [] : []
    const counter = { n: 0 }
    const dateFilter = (dateField) => (dateField ? [[dateField, 'between', [range.start, range.end]]] : [])

    // which fields of the records are needed
    const want = new Set(['name'])
    if (m.companyField) want.add(m.companyField)
    if (['distinct', 'new', 'repeat', 'atleast'].includes(agg)) want.add(entity)
    if (agg === 'beddays') {
        want.add(m.startField)
        if (m.endField) want.add(m.endField)
    }
    if (agg === 'sum') want.add(m.sumField)
    const patientSource = bd && bd.source === 'patient'
    const patientLink = (bd && bd.patientField) || entity
    if (bd && !patientSource) want.add(bd.by === 'field' ? bd.field : bd.dobField || 'dob')
    if (patientSource) want.add(patientLink)
    const fields = [...want].filter(Boolean)

    // which records
    let filters
    let or_filters
    if (agg === 'beddays') {
        if (!m.startField) throw new Error('Bed-days needs the admission date field')
        filters = [
            ...extraFilters(m),
            [m.startField, '<=', `${range.end} 23:59:59`],
        ]
        if (m.endField) or_filters = [[m.endField, '>=', range.start], [m.endField, 'is', 'not set']]
    } else {
        filters = buildFilters({ ...m, companyField: '' }, '', range)
    }

    const byCompany = new Map()
    const add = (row) => {
        const c = m.companyField ? row[m.companyField] : ''
        if (!byCompany.has(c)) byCompany.set(c, [])
        byCompany.get(c).push(row)
    }
    const companyChunks = m.companyField ? chunk(companies, 40) : [null]
    for (const cs of companyChunks) {
        const f = cs ? [...filters, [m.companyField, 'in', cs]] : filters
        const rows = await fetchAll(baseUrl, creds, { doctype: m.doctype, fields, filters: f, ...(or_filters ? { or_filters } : {}) }, counter)
        rows.forEach(add)
    }

    // optional: only records that have a matching row in a child table (e.g. a diagnosis)
    let childFilters = []
    if (m.childDoctype) {
        try {
            childFilters = JSON.parse(m.childFilters || '[]')
        } catch (e) {
            throw new Error('Child table filters are not valid JSON')
        }
        if (!Array.isArray(childFilters)) throw new Error('Child table filters must be a JSON array')
    }
    // names (of the records given) that have a matching child row
    const withChild = async (names) => {
        const parents = new Set()
        await Promise.all(
            chunk(names, 200).map(async (ns) => {
                const rows = await fetchAll(
                    baseUrl,
                    creds,
                    { doctype: m.childDoctype, parent: m.doctype, fields: ['parent'], filters: [...childFilters, ['parent', 'in', ns]], order_by: 'parent asc' },
                    counter
                )
                rows.forEach((r) => parents.add(r.parent))
            })
        )
        return parents
    }
    if (m.childDoctype) {
        const parents = await withChild([...byCompany.values()].flat().map((r) => r.name))
        for (const [c, rows] of byCompany) byCompany.set(c, rows.filter((r) => parents.has(r.name)))
    }

    // attributes of the patient behind each record (sex, date of birth, ...)
    const patients = new Map()
    if (patientSource) {
        const attr = bd.by === 'field' ? bd.field : bd.dobField || 'dob'
        const ids = [...new Set([...byCompany.values()].flat().map((r) => r[patientLink]).filter(Boolean))]
        await Promise.all(
            chunk(ids, 200).map(async (ns) => {
                const rows = await fetchAll(
                    baseUrl,
                    creds,
                    { doctype: bd.patientDoctype || 'Patient', fields: ['name', attr], filters: [['name', 'in', ns]] },
                    counter
                )
                rows.forEach((r) => patients.set(r.name, r[attr]))
            })
        )
    }

    // records of the same patient before the period (for "new" and "repeat")
    const seen = new Set()
    if (agg === 'new' || agg === 'repeat') {
        if (!m.dateField) throw new Error('This aggregation needs a date field')
        const ids = [...new Set([...byCompany.values()].flat().map((r) => r[entity]).filter(Boolean))]
        const base = extraFilters(m)
        const groupFields = [m.companyField, entity].filter(Boolean)
        await Promise.all(
            chunk(ids, 200).map(async (ns) => {
                const hist = [...base, [m.dateField, '<', range.start], [entity, 'in', ns]]
                let rows
                if (m.childDoctype) {
                    // earlier records only count when they also have the matching child row
                    const all = await fetchAll(baseUrl, creds, { doctype: m.doctype, fields: ['name', ...groupFields], filters: hist }, counter)
                    const ok = await withChild(all.map((r) => r.name))
                    rows = all.filter((r) => ok.has(r.name))
                } else {
                    rows = await fetchAll(
                        baseUrl,
                        creds,
                        {
                            doctype: m.doctype,
                            fields: groupFields,
                            filters: hist,
                            group_by: groupFields.join(', '),
                            order_by: groupFields.map((g) => `${g} asc`).join(', '),
                        },
                        counter
                    )
                }
                rows.forEach((r) => seen.add(`${m.companyField ? r[m.companyField] : ''}\u0000${r[entity]}`))
            })
        )
    }

    // bucket of a record: index into `buckets`, -1 when it fits none (it is then left out)
    const bucketOf = (row) => {
        const v = bd.source === 'patient' ? patients.get(row[patientLink]) : row[bd.by === 'field' ? bd.field : bd.dobField || 'dob']
        if (bd.by === 'field') return buckets.findIndex((b) => String(b.value ?? '').trim() === String(v ?? '').trim())
        const age = ageOn(v, range.end)
        if (age === null) return -1
        return buckets.findIndex((b) => {
            const hasMax = b.max !== '' && b.max !== null && b.max !== undefined
            return age >= Number(b.min) && (!hasMax || age <= Number(b.max))
        })
    }

    const measure = (part, company) => {
        const round = (n) => Math.round(n * 1000) / 1000
        const ids = part.map((r) => r[entity]).filter((x) => x !== null && x !== undefined && x !== '')
        const isNew = (id) => !seen.has(`${company}\u0000${id}`)
        switch (agg) {
            case 'sum':
                return round(part.reduce((a, r) => a + (Number(r[m.sumField]) || 0), 0))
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
                return part.reduce((a, r) => a + bedDays(r[m.startField], m.endField ? r[m.endField] : null, range), 0)
            default:
                return part.length
        }
    }

    const out = new Map()
    for (const company of companies) {
        const rows = (m.companyField ? byCompany.get(company) : byCompany.get('')) || []
        if (!bd) {
            out.set(company, [{ bucket: null, value: measure(rows, m.companyField ? company : '') }])
            continue
        }
        const parts = buckets.map(() => [])
        for (const r of rows) {
            const i = bucketOf(r)
            if (i >= 0) parts[i].push(r)
        }
        out.set(company, parts.map((p, i) => ({ bucket: i, value: measure(p, m.companyField ? company : '') })))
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
        const map = await rowsValues({ baseUrl, creds, mapping: m, companies: [company], range })
        const bd = hasBreakdown(m) ? m.breakdown : null
        return {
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
