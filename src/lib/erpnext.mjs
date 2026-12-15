// Works in the browser and in Node 18+ (global fetch).
import { getLimits } from './limits.mjs'
import { isClickHouse, chCall, chTest } from './clickhouse.mjs'

const authHeaders = (creds) => ({
    Authorization: `token ${creds.apiKey}:${creds.apiSecret}`,
    Accept: 'application/json',
})

// ---- request layer: throttling, timeouts, retries -------------------------------------
// Every ERPNext call goes through here so a big run cannot overload the server: at most
// `erpConcurrency` requests at a time, optionally spaced `erpDelayMs` apart, and transient
// failures (429, 502, 503, 504, timeouts, dropped connections) are retried with backoff.
const stats = { requests: 0, retries: 0, grouped: 0, groupedFallbacks: 0 }
export const getErpStats = () => ({ ...stats })
export const resetErpStats = () => {
    stats.requests = stats.retries = stats.grouped = stats.groupedFallbacks = 0
}
export const bumpErpStat = (k) => {
    stats[k] += 1
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let active = 0
let nextStart = 0
const waiting = []

function pump() {
    while (waiting.length && active < getLimits().erpConcurrency) {
        active++
        waiting.shift()()
    }
}

async function withSlot(fn) {
    await new Promise((resolve) => {
        waiting.push(resolve)
        pump()
    })
    try {
        const gap = getLimits().erpDelayMs
        if (gap > 0) {
            const startAt = Math.max(Date.now(), nextStart)
            nextStart = startAt + gap
            if (startAt > Date.now()) await sleep(startAt - Date.now())
        }
        return await fn()
    } finally {
        active--
        pump()
    }
}

const RETRY_STATUS = new Set([429, 502, 503, 504])

async function fetchOnce(url, creds) {
    stats.requests++
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), getLimits().erpTimeoutMs)
    try {
        const res = await fetch(url, { headers: authHeaders(creds), signal: ctrl.signal })
        if (!res.ok) {
            const text = await res.text()
            const err = new Error(`ERPNext ${res.status}: ${text.slice(0, 200)}`)
            err.status = res.status
            err.retryAfterMs = Number(res.headers?.get?.('retry-after')) * 1000 || 0
            throw err
        }
        return await res.json()
    } catch (e) {
        if (e.name === 'AbortError') {
            const err = new Error('ERPNext request timed out')
            err.timeout = true
            throw err
        }
        throw e
    } finally {
        clearTimeout(timer)
    }
}

const isRetryable = (e) => RETRY_STATUS.has(e.status) || e.timeout || (e.status === undefined && e instanceof TypeError)

async function callRaw(baseUrl, creds, method, params = {}) {
    if (isClickHouse(creds)) return callClickHouse(baseUrl, creds, method, params)
    const origin = typeof window !== 'undefined' ? window.location.origin : undefined
    const url = new URL(
        `${baseUrl.replace(/\/$/, '')}/api/method/${method}`,
        origin
    )
    Object.entries(params).forEach(([k, v]) =>
        url.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v))
    )
    for (let attempt = 0; ; attempt++) {
        try {
            return await withSlot(() => fetchOnce(url.toString(), creds))
        } catch (e) {
            const { erpRetries, erpRetryBaseMs } = getLimits()
            if (attempt >= erpRetries || !isRetryable(e)) {
                if (e.timeout || (e.status === undefined && e instanceof TypeError)) {
                    e.message = `Could not reach ERPNext (${e.message})`
                }
                throw e
            }
            stats.retries++
            const backoff = Math.min(30000, erpRetryBaseMs * 2 ** attempt) + Math.random() * 250
            await sleep(Math.max(e.retryAfterMs || 0, backoff))
        }
    }
}

// Same throttling and retrying as ERPNext calls; the answer comes back in the ERPNext shape
async function callClickHouse(baseUrl, creds, method, params) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await withSlot(() => {
                stats.requests++
                return chCall(baseUrl, creds, method, { ...params, __timeoutMs: getLimits().erpTimeoutMs })
            })
        } catch (e) {
            const { erpRetries, erpRetryBaseMs } = getLimits()
            const transient = e.timeout || e.status === 503 || e.status === 504 || e.status === 502 || (e.status === undefined && e instanceof TypeError)
            if (attempt >= erpRetries || !transient) {
                if (e.timeout || (e.status === undefined && e instanceof TypeError)) {
                    e.message = `Could not reach ClickHouse (${e.message}). Check the URL, that the server allows this site (CORS) and that it uses HTTPS.`
                }
                throw e
            }
            stats.retries++
            await sleep(Math.min(30000, erpRetryBaseMs * 2 ** attempt) + Math.random() * 250)
        }
    }
}

async function callMethod(baseUrl, creds, method, params = {}) {
    const json = await callRaw(baseUrl, creds, method, params)
    return json.message
}

export async function testConnection(baseUrl, creds) {
    if (isClickHouse(creds)) return chTest(baseUrl, creds)
    return callMethod(baseUrl, creds, 'frappe.auth.get_logged_user', {})
}

// -> { frappe, erpnext, healthcare } with a version string (or '') each, from either answer shape:
//  - frappe.utils.change_log.get_versions: { appname: { title, version, branch, ... } }
//  - the "Installed Applications" document: { installed_applications: [{ app_name, app_version }] }
export function parseVersions(message) {
    const out = { frappe: '', erpnext: '', healthcare: '' }
    const set = (name, version, branch) => {
        const key = String(name || '').toLowerCase()
        if (key in out && version) out[key] = String(version) + (branch ? ` (${branch})` : '')
    }
    if (Array.isArray(message?.installed_applications)) {
        for (const a of message.installed_applications) set(a.app_name, a.app_version, a.git_branch)
    } else if (message && typeof message === 'object') {
        for (const [name, a] of Object.entries(message)) set(name, a?.version, a?.branch)
    }
    return out
}

// Best effort: a site that hides this from the API user still counts as connected.
export async function getVersions(baseUrl, creds) {
    if (isClickHouse(creds)) return { frappe: '', erpnext: '', healthcare: '', clickhouse: (await chTest(baseUrl, creds)).version }
    try {
        const v = parseVersions(await callMethod(baseUrl, creds, 'frappe.utils.change_log.get_versions', {}))
        if (v.erpnext || v.frappe || v.healthcare) return v
    } catch (e) {
        // try the next source
    }
    try {
        const doc = await callMethod(baseUrl, creds, 'frappe.client.get', {
            doctype: 'Installed Applications',
            name: 'Installed Applications',
        })
        return parseVersions(doc)
    } catch (e) {
        return null
    }
}

export function buildFilters(mapping, company, range) {
    let extra = []
    if (mapping.filters && mapping.filters.trim()) {
        extra = JSON.parse(mapping.filters)
        if (!Array.isArray(extra)) throw new Error('Filters must be a JSON array')
    }
    const filters = [...extra]
    if (mapping.dateField) {
        filters.push([mapping.dateField, 'between', [range.start, range.end]])
    }
    if (mapping.companyField && company) {
        filters.push([mapping.companyField, '=', company])
    }
    return filters
}

// A plain list query (frappe.client.get_list) through the throttled request layer.
export const getList = (baseUrl, creds, params) => callMethod(baseUrl, creds, 'frappe.client.get_list', params)

export async function computeValue(baseUrl, creds, mapping, company, range) {
    const filters = buildFilters(mapping, company, range)
    if (mapping.aggregation === 'sum') {
        if (!mapping.sumField) throw new Error('Sum field is required')
        const rows = await callMethod(baseUrl, creds, 'frappe.client.get_list', {
            doctype: mapping.doctype,
            fields: [`sum(\`${mapping.sumField}\`) as total`],
            filters,
            limit_page_length: 1,
        })
        return Number(rows?.[0]?.total || 0)
    }
    const count = await callMethod(baseUrl, creds, 'frappe.client.get_count', {
        doctype: mapping.doctype,
        filters,
    })
    return Number(count || 0)
}

// One query for every company at once: { company -> count | sum } for a doctype mapping.
// Needs a company field. Throws if this ERPNext version does not support grouping, so the
// caller can fall back to one query per company.
export async function groupedValues(baseUrl, creds, mapping, range) {
    if (!mapping.companyField) throw new Error('A company field is needed to group by company')
    const sum = mapping.aggregation === 'sum'
    if (sum && !mapping.sumField) throw new Error('Sum field is required')
    const rows = await callMethod(baseUrl, creds, 'frappe.client.get_list', {
        doctype: mapping.doctype,
        fields: [mapping.companyField, sum ? `sum(\`${mapping.sumField}\`) as total` : 'count(name) as total'],
        filters: buildFilters(mapping, '', range),
        group_by: mapping.companyField,
        limit_page_length: 100000,
    })
    if (!Array.isArray(rows)) throw new Error('Grouped query returned an unexpected result')
    const out = new Map()
    for (const r of rows) {
        if (!r || typeof r !== 'object' || !(mapping.companyField in r) || !('total' in r)) {
            throw new Error('Grouped query returned an unexpected result')
        }
        if (r[mapping.companyField] !== null && r[mapping.companyField] !== undefined) {
            out.set(String(r[mapping.companyField]), Number(r.total || 0))
        }
    }
    return out
}

export async function listCompanies(baseUrl, creds) {
    const rows = await callMethod(baseUrl, creds, 'frappe.client.get_list', {
        doctype: 'Company',
        fields: ['name'],
        limit_page_length: 200,
    })
    return rows.map((r) => r.name)
}

// ---- browsing ERPNext (doctypes, fields, reports) -----------------------------------

export const DATE_TYPES = ['Date', 'Datetime']
export const NUMERIC_TYPES = ['Int', 'Float', 'Currency', 'Percent', 'Long Int']
export const isCompanyLink = (f) => f.fieldtype === 'Link' && f.options === 'Company'

// Doctypes you can run counts on (no child tables or single doctypes), optionally only the
// Healthcare module. Needs read access to DocType for the API user.
// tables: 'no' (default) = forms only, 'only' = child tables only, 'any' = both
export async function searchDoctypes(baseUrl, creds, { txt = '', healthcareOnly = false, tables = 'no' } = {}) {
    const filters = [['issingle', '=', 0]]
    if (tables !== 'any') filters.push(['istable', '=', tables === 'only' ? 1 : 0])
    if (txt) filters.push(['name', 'like', `%${txt}%`])
    if (healthcareOnly) filters.push(['module', '=', 'Healthcare'])
    const rows = await callMethod(baseUrl, creds, 'frappe.client.get_list', {
        doctype: 'DocType',
        fields: ['name', 'module'],
        filters,
        order_by: 'name asc',
        limit_page_length: 60,
    })
    return rows.map((r) => ({ value: r.name, label: r.name, description: r.module }))
}

const NON_DATA = new Set(['Section Break', 'Column Break', 'Tab Break', 'HTML', 'Button', 'Image', 'Heading', 'Fold'])
const STANDARD_FIELDS = [
    { fieldname: 'name', label: 'ID', fieldtype: 'Data', options: '' },
    { fieldname: 'creation', label: 'Created on', fieldtype: 'Datetime', options: '' },
    { fieldname: 'modified', label: 'Last modified', fieldtype: 'Datetime', options: '' },
    { fieldname: 'owner', label: 'Created by', fieldtype: 'Data', options: '' },
    { fieldname: 'docstatus', label: 'Document status', fieldtype: 'Int', options: '' },
]

// Fields of a doctype: [{ fieldname, label, fieldtype, options }]
export async function getDoctypeFields(baseUrl, creds, doctype) {
    const json = await callRaw(baseUrl, creds, 'frappe.desk.form.load.getdoctype', {
        doctype,
        with_parent: 0,
    })
    const doc = (json.docs || []).find((d) => d.name === doctype) || json.docs?.[0]
    if (!doc) throw new Error(`Doctype "${doctype}" was not found`)
    const own = (doc.fields || [])
        .filter((f) => f.fieldname && !NON_DATA.has(f.fieldtype))
        .map((f) => ({
            fieldname: f.fieldname,
            label: f.label || f.fieldname,
            fieldtype: f.fieldtype,
            options: f.options || '',
        }))
    return [...own, ...STANDARD_FIELDS.filter((s) => !own.some((f) => f.fieldname === s.fieldname))]
}

// Reports (Script, Query and Report Builder) the API user can see.
export async function searchReports(baseUrl, creds, { txt = '' } = {}) {
    const filters = [['disabled', '=', 0]]
    if (txt) filters.push(['name', 'like', `%${txt}%`])
    const rows = await callMethod(baseUrl, creds, 'frappe.client.get_list', {
        doctype: 'Report',
        fields: ['name', 'report_type', 'ref_doctype', 'module'],
        filters,
        order_by: 'name asc',
        limit_page_length: 60,
    })
    return rows.map((r) => ({
        value: r.name,
        label: r.name,
        description: [r.report_type, r.module || r.ref_doctype].filter(Boolean).join(' · '),
    }))
}

// Run a report. Returns the raw { columns, result, ... } message.
export function runReport(baseUrl, creds, reportName, filters = {}) {
    return callMethod(baseUrl, creds, 'frappe.desk.query_report.run', {
        report_name: reportName,
        filters,
    })
}

// A few matching records to eyeball what a doctype query counts.
export function sampleRecords(baseUrl, creds, mapping, company, range, limit = 10) {
    const fields = ['name', mapping.dateField, mapping.companyField, mapping.aggregation === 'sum' ? mapping.sumField : '']
    return callMethod(baseUrl, creds, 'frappe.client.get_list', {
        doctype: mapping.doctype,
        fields: [...new Set(fields.filter(Boolean))],
        filters: buildFilters(mapping, company, range),
        limit_page_length: limit,
    })
}
