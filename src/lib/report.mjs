// ERPNext "Report" support: run a script/query/report-builder report and read values from it.

// ---- tokens --------------------------------------------------------------
export const TOKENS = ['{company}', '{from_date}', '{to_date}', '{period}', '{year}']

export const tokenContext = ({ company, range }) => ({
    company: company || '',
    from_date: range.start,
    to_date: range.end,
    period: range.id,
    year: String(range.start).slice(0, 4),
})

export function fillTokens(value, ctx) {
    if (typeof value === 'string') {
        return value.replace(/\{(\w+)\}/g, (m, k) => (k in ctx ? ctx[k] : m))
    }
    if (Array.isArray(value)) return value.map((v) => fillTokens(v, ctx))
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillTokens(v, ctx)]))
    }
    return value
}

export function parseReportFilters(text, ctx) {
    const t = (text || '').trim()
    if (!t) return {}
    let obj
    try {
        obj = JSON.parse(t)
    } catch (e) {
        throw new Error('Report filters are not valid JSON')
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw new Error('Report filters must be a JSON object')
    }
    return fillTokens(obj, ctx)
}

// ---- result normalising -----------------------------------------------------
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')

function parseColumn(c, i) {
    if (typeof c === 'string') {
        // legacy "Label:Type/Options:Width"
        const [label, type] = c.split(':')
        return { key: slug(label) || `col${i}`, label, type: type || '' }
    }
    const label = c.label || c.fieldname || `Column ${i + 1}`
    return { key: c.fieldname || slug(label) || `col${i}`, label, type: c.fieldtype || '' }
}

// message of frappe.desk.query_report.run -> { columns:[{key,label,type}], rows:[{key:value}] }
export function normalizeReport(msg) {
    if (!msg || typeof msg !== 'object') throw new Error('The report returned no data')
    const columns = (msg.columns || []).map(parseColumn)
    const rows = (msg.result || [])
        .filter((r) => r && typeof r === 'object')
        .map((r) =>
            Array.isArray(r) ? Object.fromEntries(columns.map((c, i) => [c.key, r[i]])) : r
        )
    return { columns, rows }
}

// ---- reading values --------------------------------------------------------
export const ROW_OPS = ['=', '!=', '>', '<', '>=', '<=', 'contains', 'not contains', 'in', 'not in', 'is set', 'is empty']

export function toNumber(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null
    if (v === null || v === undefined) return null
    const s = String(v).replace(/[,\s]/g, '')
    if (s === '') return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
}

const text = (v) => (v === null || v === undefined ? '' : String(v).trim())

export function rowMatches(row, filters = []) {
    return filters
        .filter((f) => f && f.field && f.op)
        .every((f) => {
            const a = row[f.field]
            const b = f.value
            const na = toNumber(a)
            const nb = toNumber(b)
            const both = na !== null && nb !== null
            const sa = text(a).toLowerCase()
            const sb = text(b).toLowerCase()
            switch (f.op) {
                case '=':
                    return both ? na === nb : sa === sb
                case '!=':
                    return both ? na !== nb : sa !== sb
                case '>':
                    return both && na > nb
                case '<':
                    return both && na < nb
                case '>=':
                    return both && na >= nb
                case '<=':
                    return both && na <= nb
                case 'contains':
                    return sa.includes(sb)
                case 'not contains':
                    return !sa.includes(sb)
                case 'in':
                    return sb.split(',').map((x) => x.trim()).includes(sa)
                case 'not in':
                    return !sb.split(',').map((x) => x.trim()).includes(sa)
                case 'is set':
                    return sa !== ''
                case 'is empty':
                    return sa === ''
                default:
                    return true
            }
        })
}

function needColumns(rows, cols) {
    if (!rows.length) return
    for (const c of cols.filter(Boolean)) {
        if (!(c in rows[0])) {
            throw new Error(`Column "${c}" not found in the report. Available: ${Object.keys(rows[0]).join(', ')}`)
        }
    }
}

// One number out of the report (mapping.reportMode !== 'rows').
export function reportCell(rows, m) {
    const agg = m.aggregation || 'sum'
    const f = rows.filter((r) => rowMatches(r, m.rowFilters))
    if (agg === 'count') return f.length
    if (!m.valueColumn) throw new Error('Choose the value column')
    needColumns(rows, [m.valueColumn, ...(m.rowFilters || []).map((x) => x.field)])
    const nums = f.map((r) => toNumber(r[m.valueColumn])).filter((n) => n !== null)
    if (agg === 'first') return f.length ? toNumber(f[0][m.valueColumn]) ?? 0 : 0
    if (!nums.length) return 0
    if (agg === 'max') return Math.max(...nums)
    if (agg === 'min') return Math.min(...nums)
    return nums.reduce((a, b) => a + b, 0)
}

// Many values out of the report: each row names its data element (and optionally category
// option combo and org unit). Returns unresolved tuples; see sync.mjs for matching to DHIS2.
export function reportRows(rows, m) {
    if (!m.deColumn) throw new Error('Choose the column that identifies the data element')
    if (!m.valueColumn) throw new Error('Choose the value column')
    needColumns(rows, [m.deColumn, m.valueColumn, m.cocColumn, m.orgUnitColumn, ...(m.rowFilters || []).map((x) => x.field)])
    const out = []
    rows.forEach((r, i) => {
        if (!rowMatches(r, m.rowFilters)) return
        const deKey = text(r[m.deColumn])
        if (!deKey) return
        out.push({
            n: i + 1,
            deKey,
            cocKey: m.cocColumn ? text(r[m.cocColumn]) : '',
            ouKey: m.orgUnitColumn ? text(r[m.orgUnitColumn]) : '',
            value: toNumber(r[m.valueColumn]),
            raw: r[m.valueColumn],
        })
    })
    return out
}
