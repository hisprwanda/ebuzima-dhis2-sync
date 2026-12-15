// Logic shared by the browser app and the scheduled runner.
import { calcRatio, baseName, extendedIssue, bucketLabel, bucketsOf, expandBreakdown, hasBreakdown, isCalc, needsRows, rowsValues } from './advanced.mjs'
import { bumpErpStat, computeValue, groupedValues, runReport } from './erpnext.mjs'
import { getLimits } from './limits.mjs'
import { findBy, identifier } from './match.mjs'
import { normalizeReport, parseReportFilters, reportCell, reportRows, tokenContext } from './report.mjs'

export const DATASET_FIELDS =
    'id,name,displayName,periodType,' +
    'organisationUnits[id,code,name,displayName,path],' +
    'dataSetElements[dataElement[id,code,name,displayName,' +
    'categoryCombo[categoryOptionCombos[id,code,name,displayName]]]]'

export const DEFAULT_SCHEME = {
    orgUnit: 'UID',
    dataElement: 'UID',
    categoryOptionCombo: 'UID',
}

export function normalizeDataSetMeta(ds) {
    const seen = new Set()
    const dataElements = []
    for (const dse of ds.dataSetElements || []) {
        const de = dse.dataElement
        if (!de || seen.has(de.id)) continue
        seen.add(de.id)
        dataElements.push({
            id: de.id,
            code: de.code,
            name: de.name,
            displayName: de.displayName,
            cocs: de.categoryCombo?.categoryOptionCombos || [],
        })
    }
    return {
        id: ds.id,
        name: ds.name,
        displayName: ds.displayName || ds.name,
        periodType: ds.periodType,
        organisationUnits: ds.organisationUnits || [],
        dataElements,
    }
}

// A mapping that reads from an ERPNext report.
export const isReport = (m) => m.source === 'report'
// A report whose rows carry the data element (and org unit) themselves.
export const isRowsReport = (m) => isReport(m) && m.reportMode === 'rows'

// Is the DHIS2 target complete? A helper mapping (send === false) has none; a split needs a combo per bucket.
function targetReady(m) {
    if (m.send === false) return true
    if (!m.dataElement) return false
    if (!m.breakdown || !m.breakdown.by) return !!m.categoryOptionCombo
    const bd = m.breakdown
    const buckets = bd.buckets || []
    if (!buckets.length || !buckets.every((b) => b.categoryOptionCombo)) return false
    if (bd.by === 'field') return !!bd.field && buckets.every((b) => String(b.value ?? '') !== '')
    return buckets.every((b) => b.min !== '' && b.min !== null && b.min !== undefined && Number.isFinite(Number(b.min)))
}

// Mappings that cannot run on the current data source (ERPNext reports on ClickHouse).
export const sourceIssue = (m, creds) =>
    creds?.kind === 'clickhouse' && isReport(m) ? 'reads an ERPNext report, which is not available with ClickHouse' : ''

export function mappingReady(m) {
    if (isCalc(m)) return !!(m.numerator && m.denominator && targetReady(m))
    if (isRowsReport(m)) return !!(m.report && m.deColumn && m.valueColumn)
    if (isReport(m)) {
        return !!(m.report && m.dataElement && m.categoryOptionCombo && (m.aggregation === 'count' || m.valueColumn))
    }
    if (!m.doctype || !targetReady(m)) return false
    const agg = m.aggregation || 'count'
    if (agg === 'sum' && !m.sumField) return false
    if ((agg === 'new' || agg === 'repeat') && !m.dateField) return false
    if (agg === 'beddays' && !m.startField) return false
    if (m.childDoctype && !(m.childFilters || '').trim()) return false
    if (extendedIssue(m)) return false
    return true
}

export const mappingLabel = (m) => m.name || m.report || m.doctype || '(unnamed)'

export function isReady(ds) {
    const needsFacility = ds.mappings.some((m) => !(isRowsReport(m) && m.orgUnitColumn))
    return (
        ds.mappings.length > 0 &&
        ds.mappings.every(mappingReady) &&
        (!needsFacility || ds.facilities.some((f) => f.company && f.orgUnit))
    )
}

// Match report rows to DHIS2 data elements / category option combos / org units.
function resolveReportRows(tuples, m, meta, defaultOu) {
    if (!meta) throw new Error('Data set metadata is not loaded')
    const errors = []
    const sums = new Map()
    for (const t of tuples) {
        const fail = (msg) => errors.push({ orgUnit: defaultOu, error: `Report row ${t.n}: ${msg}` })
        if (t.value === null) {
            if (t.raw !== null && t.raw !== undefined && String(t.raw).trim() !== '') {
                fail(`"${t.raw}" is not a number`)
            }
            continue
        }
        const de = findBy(meta.dataElements, t.deKey, m.deBy || 'CODE')
        if (de.error) {
            fail(`data element: ${de.error} in this data set`)
            continue
        }
        let coc
        if (t.cocKey) {
            const r = findBy(de.item.cocs, t.cocKey, m.cocBy || 'NAME')
            if (r.error) {
                fail(`category option combo: ${r.error}`)
                continue
            }
            coc = r.item
        } else if (de.item.cocs.length === 1) {
            coc = de.item.cocs[0]
        } else {
            fail(`"${t.deKey}" has several category option combos, add a column that names it`)
            continue
        }
        let ou = defaultOu
        if (m.orgUnitColumn) {
            const r = findBy(meta.organisationUnits, t.ouKey, m.ouBy || 'CODE')
            if (r.error) {
                fail(`org unit: ${r.error} among this data set's org units`)
                continue
            }
            ou = r.item.id
        }
        const key = `${ou}|${de.item.id}|${coc.id}`
        const cur = sums.get(key)
        if (cur) cur.value += t.value
        else sums.set(key, { orgUnit: ou, dataElement: de.item.id, categoryOptionCombo: coc.id, value: t.value })
    }
    return [...errors, ...sums.values()]
}

// Compute one mapping for one facility and period. Returns partial rows:
// [{ orgUnit, value, dataElement?, categoryOptionCombo?, error? }]. A report in "rows" mode can
// return many (the report decides the data elements); everything else returns one.
// `cache` (optional Map) shares report results between mappings that use the same report and
// filters, so a report split into several mappings (e.g. by gender) runs once, not once per mapping.
export async function computeMapping({ baseUrl, creds, mapping, company, orgUnit, range, meta, cache }) {
    if (!isReport(mapping)) {
        return [{ orgUnit, value: await computeValue(baseUrl, creds, mapping, company, range) }]
    }
    if (!mapping.report) throw new Error('Choose the ERPNext report')
    const filters = parseReportFilters(mapping.reportFilters, tokenContext({ company, range }))
    const key = JSON.stringify([mapping.report, filters])
    let pending = cache && cache.get(key)
    if (!pending) {
        pending = runReport(baseUrl, creds, mapping.report, filters).then(normalizeReport)
        if (cache) cache.set(key, pending)
    }
    const rep = await pending
    if (!isRowsReport(mapping)) return [{ orgUnit, value: reportCell(rep.rows, mapping) }]
    return resolveReportRows(reportRows(rep.rows, mapping), mapping, meta, orgUnit)
}

// ERPNext servers on which a grouped (one query for all companies) request failed while a plain
// per-company request worked: they get one query per company from then on.
const groupedUnsupported = new Set()
// Servers whose grouped answer has been cross-checked against a plain count.
const groupedVerified = new Set()
export const resetGroupedSupport = () => {
    groupedUnsupported.clear()
    groupedVerified.clear()
}
const sameNumber = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))
const GROUP_MIN_COMPANIES = 3

// Values of one doctype mapping for many companies in one period.
// Returns Map(company -> { value } | { error }). Far fewer requests than one per company:
//  - no company field: the same number applies to everyone, so ask once;
//  - company field and several companies: one grouped query for all of them;
//  - otherwise (or if this ERPNext cannot group): one query per company.
async function doctypeValues({ baseUrl, creds, mapping, companies, range }) {
    const out = new Map()
    const one = async (c) => {
        try {
            out.set(c, { value: await computeValue(baseUrl, creds, mapping, c, range) })
        } catch (e) {
            out.set(c, { error: e.message })
        }
    }
    if (!mapping.companyField) {
        await one('')
        const r = out.get('')
        companies.forEach((c) => out.set(c, r))
        return out
    }
    if (companies.length >= GROUP_MIN_COMPANIES && !groupedUnsupported.has(baseUrl)) {
        try {
            const map = await groupedValues(baseUrl, creds, mapping, range)
            // A server that ignores `group_by` can answer with one row holding the TOTAL of all
            // companies. Before trusting grouped answers from a server, check its biggest company
            // against a plain count once; if they differ, grouping is not safe there.
            if (!groupedVerified.has(baseUrl)) {
                const probe = [...companies].sort((a, b) => (map.get(b) ?? 0) - (map.get(a) ?? 0))[0]
                const direct = await computeValue(baseUrl, creds, mapping, probe, range)
                if (!sameNumber(direct, map.get(probe) ?? 0)) {
                    throw new Error('Grouped totals do not match a plain count on this ERPNext')
                }
                groupedVerified.add(baseUrl)
            }
            bumpErpStat('grouped')
            companies.forEach((c) => out.set(c, { value: map.get(c) ?? 0 }))
            return out
        } catch (e) {
            // Is it the grouping, or the mapping itself (bad filter, no permission, ...)?
            // One plain query tells: if that fails too, every company gets that error.
            const [first, ...rest] = companies
            await one(first)
            if (out.get(first).error) {
                companies.forEach((c) => out.set(c, out.get(first)))
                return out
            }
            groupedUnsupported.add(baseUrl)
            bumpErpStat('groupedFallbacks')
            await Promise.all(rest.map(one))
            return out
        }
    }
    await Promise.all(companies.map(one))
    return out
}

// Compute every period x facility x mapping from ERPNext (a few requests at a time).
// Each row carries its period id; rows from a report in "rows" mode also carry the data element
// and category option combo the report named. onProgress({ phase: 'compute', done, total }).
export async function computeRows({
    baseUrl,
    creds,
    dsConfig,
    meta,
    ranges,
    range,
    concurrency = getLimits().erpConcurrency,
    onProgress,
}) {
    const periods = ranges || [range]
    const facilities = dsConfig.facilities.filter((x) => x.company && x.orgUnit)
    // A task is one ERPNext question. A doctype mapping is ONE task per period for all facilities
    // (grouped by company where possible); a report depends on the company, so it is one per facility.
    const tasks = []
    for (const p of periods) {
        for (const m0 of dsConfig.mappings) {
            if (isCalc(m0)) continue // calculated from the other mappings once they are done
            // a split by sex / age group that ERPNext can do itself becomes one query per bucket
            for (const m of expandBreakdown(m0, p)) {
                if (isRowsReport(m) && m.orgUnitColumn) tasks.push({ p, f: null, m, weight: 1 }) // report names org units
                else if (isReport(m)) for (const f of facilities) tasks.push({ p, f, m, weight: 1 })
                else if (facilities.length && needsRows(m)) tasks.push({ p, f: null, m, weight: facilities.length, records: true })
                else if (facilities.length) tasks.push({ p, f: null, m, weight: facilities.length, batch: true })
            }
        }
    }
    const totalWeight = tasks.reduce((a, t) => a + t.weight, 0)
    const results = new Array(tasks.length)
    const reportCache = new Map()
    let next = 0
    let done = 0
    const worker = async () => {
        for (;;) {
            const i = next++
            if (i >= tasks.length) return
            const { p, f, m, batch, records, weight } = tasks[i]
            if (records) {
                // the individual records are read and counted here (distinct patients, new cases, ...)
                const buckets = bucketsOf(m)
                const rowFor = (x, b, extra) => ({
                    period: p.id,
                    company: x.company,
                    mapping:
                        b === null
                            ? m
                            : { ...m, baseName: m.name, name: `${m.name || m.doctype} [${bucketLabel(buckets[b], m.breakdown.by)}]` },
                    orgUnit: x.orgUnit,
                    dataElement: undefined,
                    categoryOptionCombo: b === null ? undefined : buckets[b].categoryOptionCombo,
                    ...extra,
                })
                try {
                    const companies = [...new Set(facilities.map((x) => x.company))]
                    const values = await rowsValues({ baseUrl, creds, mapping: m, companies, range: p })
                    results[i] = facilities.flatMap((x) =>
                        (values.get(x.company) || []).map((v) => rowFor(x, v.bucket, { value: v.value, error: null }))
                    )
                } catch (e) {
                    results[i] = facilities.map((x) => rowFor(x, null, { value: null, error: e.message }))
                }
            } else if (batch) {
                const companies = [...new Set(facilities.map((x) => x.company))]
                const values = await doctypeValues({ baseUrl, creds, mapping: m, companies, range: p })
                results[i] = facilities.map((x) => {
                    const r = values.get(x.company)
                    return {
                        period: p.id,
                        company: x.company,
                        mapping: m,
                        orgUnit: x.orgUnit,
                        dataElement: undefined,
                        categoryOptionCombo: undefined,
                        value: r.error ? null : r.value,
                        error: r.error || null,
                    }
                })
            } else {
                const base = { period: p.id, company: f?.company || '', mapping: m }
                try {
                    const parts = await computeMapping({
                        baseUrl,
                        creds,
                        mapping: m,
                        company: f?.company || '',
                        orgUnit: f?.orgUnit || '',
                        range: p,
                        meta,
                        cache: reportCache,
                    })
                    results[i] = parts.map((x) => ({
                        ...base,
                        orgUnit: x.orgUnit,
                        dataElement: x.dataElement,
                        categoryOptionCombo: x.categoryOptionCombo,
                        value: x.error ? null : x.value,
                        error: x.error || null,
                    }))
                } catch (e) {
                    results[i] = [{ ...base, orgUnit: f?.orgUnit || '', value: null, error: e.message }]
                }
            }
            done += weight
            if (onProgress) onProgress({ phase: 'compute', done, total: totalWeight })
        }
    }
    await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), tasks.length) }, worker))
    const out = results.flat()
    // calculated mappings (ratio / percentage) from the numbers just computed
    for (const m of dsConfig.mappings.filter(isCalc)) {
        for (const p of periods) {
            for (const f of facilities) {
                const rows = out.filter((r) => r.period === p.id && r.company === f.company)
                const r = calcRatio(m, rows)
                out.push({
                    period: p.id,
                    company: f.company,
                    mapping: m,
                    orgUnit: f.orgUnit,
                    dataElement: undefined,
                    categoryOptionCombo: undefined,
                    value: r.error || r.skip ? null : r.value,
                    error: r.error || null,
                    ...(r.skip ? { skip: true, note: r.note } : {}),
                })
            }
        }
    }
    // helper mappings feed a ratio but are not sent to DHIS2
    for (const r of out) if (r.mapping.send === false) r.skip = true
    return out
}

// Turn computed rows of ONE period into a dataValueSets payload using the ID schemes.
export function buildPayload({ dsConfig, meta, rows, period }) {
    const scheme = { ...DEFAULT_SCHEME, ...(dsConfig.idScheme || {}) }
    const ous = new Map(meta.organisationUnits.map((o) => [o.id, o]))
    const des = new Map(meta.dataElements.map((d) => [d.id, d]))
    const errors = []
    const dataValues = []
    for (const r of rows) {
        if (r.error !== null || r.skip) continue
        const label = `${r.company || 'report'} / ${mappingLabel(r.mapping)}`
        const de = des.get(r.dataElement || r.mapping.dataElement)
        const coc = de?.cocs.find((c) => c.id === (r.categoryOptionCombo || r.mapping.categoryOptionCombo))
        const ou = ous.get(r.orgUnit) || { id: r.orgUnit }
        if (!de || !coc) {
            errors.push(`${label}: data element or category option combo is not in this data set`)
            continue
        }
        const ids = {
            orgUnit: identifier(ou, scheme.orgUnit),
            dataElement: identifier(de, scheme.dataElement),
            categoryOptionCombo: identifier(coc, scheme.categoryOptionCombo),
        }
        const missing = Object.entries(ids)
            .filter(([, v]) => !v)
            .map(([k]) => `${k} (${scheme[k].toLowerCase()})`)
        if (missing.length) {
            errors.push(`${label}: missing ${missing.join(', ')}`)
            continue
        }
        dataValues.push({
            dataElement: ids.dataElement,
            categoryOptionCombo: ids.categoryOptionCombo,
            orgUnit: ids.orgUnit,
            period,
            value: String(r.value),
        })
    }
    const params = {}
    if (scheme.orgUnit !== 'UID') params.orgUnitIdScheme = scheme.orgUnit
    if (scheme.dataElement !== 'UID') params.dataElementIdScheme = scheme.dataElement
    if (scheme.categoryOptionCombo !== 'UID')
        params.categoryOptionComboIdScheme = scheme.categoryOptionCombo
    return { payload: { dataSet: meta.id, period, dataValues }, params, errors }
}

// Normalise the different import-summary shapes of DHIS2 versions.
export function summarize(body) {
    const r = body?.response ?? body ?? {}
    const c = r.importCount || {}
    return {
        status: r.status || body?.status || '',
        counts: {
            imported: c.imported ?? 0,
            updated: c.updated ?? 0,
            ignored: c.ignored ?? 0,
            deleted: c.deleted ?? 0,
        },
        conflicts: (r.conflicts || [])
            .slice(0, 5)
            .map((x) => [x.object, x.value || x.message].filter(Boolean).join(': ')),
        message: body?.message || '',
    }
}

const sumTotals = (periods) => {
    const t = {
        periods: periods.length,
        periodsOk: periods.filter((p) => p.state !== 'failed').length,
        sent: 0,
        imported: 0,
        updated: 0,
        ignored: 0,
        deleted: 0,
        kept: 0,
        failed: 0,
    }
    for (const p of periods) {
        t.kept += p.kept || 0
        t.sent += p.sent
        t.imported += p.counts.imported
        t.updated += p.counts.updated
        t.ignored += p.counts.ignored
        t.deleted += p.counts.deleted
        t.failed += p.failed
    }
    return t
}

// ---- what to do with values that already exist in DHIS2 -------------------------------------
export const EXISTING_MODES = [
    {
        value: 'own',
        label: 'Update only values entered by this account; keep values entered by other users (recommended)',
    },
    { value: 'keep', label: 'Never change existing values; only add missing ones' },
    { value: 'update', label: 'Overwrite existing values' },
]
export const existingMode = (ds) => (EXISTING_MODES.some((m) => m.value === ds?.existing) ? ds.existing : 'own')

export const valueKey = (v) => `${v.dataElement}|${v.categoryOptionCombo}|${v.orgUnit}`
const OU_CHUNK = 80

// The values of a dataValueSets GET answer, with the org unit filled in when DHIS2 put it on the set.
export function parseExistingValues(body) {
    const top = body || {}
    return (top.dataValues || []).map((v) => ({
        dataElement: v.dataElement,
        categoryOptionCombo: v.categoryOptionCombo,
        orgUnit: v.orgUnit || top.orgUnit || '',
        storedBy: v.storedBy,
    }))
}

// Keys of the existing values that somebody else entered (or whose author is unknown): these are left alone.
export function foreignKeys(existing, user) {
    const me = String(user || '').toLowerCase()
    const out = new Set()
    for (const v of existing || []) {
        if (me && String(v.storedBy || '').toLowerCase() === me) continue
        out.add(valueKey(v))
    }
    return out
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))
const PUSH_RETRY_STATUS = new Set([429, 502, 503, 504])

// Send one dataValueSets request, retrying transient failures (dropped connection, 429/502/503/504).
async function pushWithRetry(push, payload, params, dryRun) {
    const { dhisRetries, dhisRetryBaseMs } = getLimits()
    for (let attempt = 0; ; attempt++) {
        let out
        try {
            out = await push(payload, params, dryRun)
        } catch (e) {
            out = { ok: false, retryable: true, body: { message: e.message } }
        }
        const retry = !out.ok && (out.retryable || PUSH_RETRY_STATUS.has(out.status))
        if (!retry || attempt >= dhisRetries) return out
        await sleepMs(dhisRetryBaseMs * 2 ** attempt)
    }
}

// Import the values of one period in batches (a big period can be tens of thousands of values).
// Batches are independent and re-sending is safe (CREATE_AND_UPDATE), so one failed batch does not
// lose the others. Returns totals over all batches.
async function pushBatches({ payload, params, dryRun, push }) {
    const { dhisBatchSize, dhisDelayMs } = getLimits()
    const values = payload.dataValues
    const agg = {
        batches: 0,
        failedBatches: 0,
        sent: 0,
        failedValues: 0,
        counts: { imported: 0, updated: 0, ignored: 0, deleted: 0 },
        conflicts: [],
        failure: '',
    }
    for (let i = 0; i < values.length; i += dhisBatchSize) {
        if (agg.batches && dhisDelayMs > 0) await sleepMs(dhisDelayMs)
        const chunk = values.slice(i, i + dhisBatchSize)
        agg.batches++
        const out = await pushWithRetry(push, { ...payload, dataValues: chunk }, params, dryRun)
        const s = summarize(out.body)
        if (out.ok && s.status !== 'ERROR') {
            agg.sent += chunk.length
            for (const k of Object.keys(agg.counts)) agg.counts[k] += s.counts[k]
            agg.conflicts.push(...s.conflicts)
        } else {
            agg.failedBatches++
            agg.failedValues += chunk.length
            agg.conflicts.push(...s.conflicts)
            if (!agg.failure) agg.failure = `${s.message} ${s.conflicts.join(' | ')}`.trim()
        }
    }
    agg.conflicts = agg.conflicts.slice(0, 5)
    return agg
}

// Send computed rows to DHIS2, one import per period so every period gets its own status
// (and each period in batches of `dhisBatchSize` values).
// push(payload, params, dryRun) must resolve to { ok, body } (and may throw on network errors).
// allowPartial: send the good values of a period even if some failed (manual use). When false,
// a period with any failed value is not sent at all (unattended use).
// Returns { state: 'success' | 'warning' | 'failed', ok, periods[], totals, message }.
export async function sendRows({
    dsConfig,
    meta,
    rows,
    ranges,
    dryRun,
    push,
    allowPartial = false,
    onProgress,
    existing = 'update', // 'own' | 'keep' | 'update', see EXISTING_MODES
    readExisting, // async ({ dataSet, period, orgUnits, params }) => [{ dataElement, categoryOptionCombo, orgUnit, storedBy }]
    user, // the account that sends (compared with the author of existing values)
}) {
    const periods = []
    for (let i = 0; i < ranges.length; i++) {
        const id = ranges[i].id
        if (onProgress) onProgress({ phase: 'send', done: i, total: ranges.length })
        const prow = rows.filter((r) => r.period === id)
        const failedRows = prow.filter((r) => r.error !== null)
        const res = {
            period: id,
            state: 'failed',
            sent: 0,
            failed: failedRows.length,
            counts: { imported: 0, updated: 0, ignored: 0, deleted: 0 },
            kept: 0,
            conflicts: [],
            message: '',
        }
        if (!prow.length) {
            periods.push({ ...res, message: 'No values to send (check facilities and mappings)' })
            continue
        }
        if (failedRows.length && (!allowPartial || failedRows.length === prow.length)) {
            const f = failedRows[0]
            periods.push({
                ...res,
                message: `${failedRows.length} of ${prow.length} value(s) failed in ERPNext, period not sent. First: ${f.company || 'report'} / ${mappingLabel(f.mapping)}: ${f.error}`,
            })
            continue
        }
        const { payload, params, errors } = buildPayload({ dsConfig, meta, rows: prow, period: id })
        res.failed += errors.length
        if (errors.length && !allowPartial) {
            periods.push({ ...res, message: `Mapping problem, period not sent. ${errors[0]}` })
            continue
        }
        if (!payload.dataValues.length) {
            periods.push({ ...res, message: errors[0] || 'No values to send' })
            continue
        }
        // existing values: never touch what other people entered (modes 'own' and 'keep')
        let sendParams = params
        let keptBefore = 0
        const mode = existing === 'own' && !(readExisting && user) ? 'keep' : existing
        if (mode === 'keep') sendParams = { ...params, importStrategy: 'CREATE' }
        if (mode === 'own') {
            try {
                const orgUnits = [...new Set(prow.filter((r) => r.error === null && !r.skip).map((r) => r.orgUnit))]
                const foreign = new Set()
                for (let k = 0; k < orgUnits.length; k += OU_CHUNK) {
                    const found = await readExisting({
                        dataSet: meta.id,
                        period: id,
                        orgUnits: orgUnits.slice(k, k + OU_CHUNK),
                        params,
                    })
                    foreignKeys(found, user).forEach((key) => foreign.add(key))
                }
                const all = payload.dataValues
                payload.dataValues = all.filter((v) => !foreign.has(valueKey(v)))
                keptBefore = all.length - payload.dataValues.length
            } catch (e) {
                periods.push({
                    ...res,
                    message: `Could not read the existing values from DHIS2 (${e.message}). Period not sent, so that nothing is overwritten.`,
                })
                continue
            }
            if (!payload.dataValues.length) {
                periods.push({
                    ...res,
                    state: 'success',
                    kept: keptBefore,
                    message: `${keptBefore} value(s) already exist and were entered by other users; nothing was changed`,
                })
                continue
            }
        }
        const agg = await pushBatches({ payload, params: sendParams, dryRun, push })
        if (agg.failedBatches === agg.batches) {
            periods.push({
                ...res,
                sent: 0,
                failed: res.failed + agg.failedValues,
                conflicts: agg.conflicts,
                message: `DHIS2 rejected the data. ${agg.failure}`.trim(),
            })
            continue
        }
        // in the protecting modes "ignored" just means the value already exists (or did not change)
        const protecting = mode === 'keep' || mode === 'own'
        const kept = keptBefore + (mode === 'keep' ? agg.counts.ignored : 0)
        const warn =
            agg.conflicts.length > 0 ||
            (!protecting && agg.counts.ignored > 0) ||
            res.failed > 0 ||
            agg.failedBatches > 0
        const keptNote = kept
            ? mode === 'keep'
                ? `${kept} existing value(s) left unchanged`
                : `${keptBefore} existing value(s) entered by other users kept`
            : ''
        periods.push({
            ...res,
            state: warn ? 'warning' : 'success',
            sent: agg.sent,
            failed: res.failed + agg.failedValues,
            counts: agg.counts,
            kept,
            conflicts: agg.conflicts,
            message: [
                warn && res.failed ? `${res.failed} value(s) skipped` : '',
                agg.failedBatches
                    ? `${agg.failedBatches} of ${agg.batches} batch(es) failed, ${agg.failedValues} value(s) not sent (${agg.failure || 'DHIS2 error'}); send this period again to retry`
                    : '',
                !protecting && agg.counts.ignored ? `${agg.counts.ignored} ignored by DHIS2` : '',
                keptNote,
                ...agg.conflicts,
            ]
                .filter(Boolean)
                .join('; '),
        })
    }
    if (onProgress) onProgress({ phase: 'send', done: ranges.length, total: ranges.length })
    return summarizeRun(periods, dryRun)
}

export function summarizeRun(periods, dryRun = false) {
    const totals = sumTotals(periods)
    const failedAll = periods.every((p) => p.state === 'failed')
    const clean = periods.every((p) => p.state === 'success')
    const state = failedAll ? 'failed' : clean ? 'success' : 'warning'
    const message =
        `${dryRun ? 'Dry run: ' : ''}${totals.periodsOk} of ${totals.periods} period(s) sent. ` +
        `Imported ${totals.imported}, updated ${totals.updated}, ignored ${totals.ignored}, failed ${totals.failed}.` +
        (totals.kept ? ` Existing values kept: ${totals.kept}.` : '')
    return { state, ok: state !== 'failed', periods, totals, message }
}

// Unattended run: compute every period from ERPNext, then send each period separately.
// A period with any failed value is not sent at all (nothing partial goes to DHIS2).
export async function runDataset({ baseUrl, creds, dsConfig, meta, ranges, dryRun, push, onProgress, readExisting, user }) {
    const rows = await computeRows({ baseUrl, creds, dsConfig, meta, ranges, onProgress })
    return sendRows({
        dsConfig,
        meta,
        rows,
        ranges,
        dryRun,
        push,
        allowPartial: false,
        onProgress,
        existing: existingMode(dsConfig),
        readExisting,
        user,
    })
}
