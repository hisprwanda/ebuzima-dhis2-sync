// Stock from the stock ledger: opening and closing balance, receipts, issues and stock-out days of a
// group of items ("artemether-lumefantrine 6x1", chosen by a pattern over the item code and name) per
// facility. ERPNext does the summing (grouped queries); only the daily balance is walked here.
//
//   m.stock = {
//     metric:       'opening' | 'closing' | 'received' | 'issued' | 'stockoutdays'
//     itemPattern:  regular expression over "item code + item name" (case and accents ignored)
//     voucherTypes: [] only for received / issued: e.g. ['Purchase Receipt','Stock Entry']
//     level:        'class' (default) the items together; 'item' stock-out days of every item added up
//   }
//   m.doctype (default Stock Ledger Entry), m.companyField, m.dateField (posting_date), m.filters
//   (e.g. [["is_cancelled","=",0],["warehouse","like","%Pharmacy%"]]); m.qtyField / m.itemField
//
// Stock-out days: days of the period on which the balance at the end of the day is zero or below, counted
// only for a facility that has had stock of the class at some time up to the end of the period.
import { getList } from './erpnext.mjs'
import { getLimits } from './limits.mjs'
import { normalizeText } from './classify.mjs'

export const STOCK_METRICS = [
    { value: 'closing', label: 'Closing balance (end of the period)' },
    { value: 'opening', label: 'Opening balance (start of the period)' },
    { value: 'received', label: 'Received in the period' },
    { value: 'issued', label: 'Issued in the period' },
    { value: 'stockoutdays', label: 'Stock-out days' },
]

const DAY = 86400000
const dayMs = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10))
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)
const chunk = (arr, n) => {
    const out = []
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
    return out
}

export function stockIssue(m) {
    const s = m.stock || {}
    if (!STOCK_METRICS.some((x) => x.value === s.metric)) return 'Choose what to measure (balance, receipts, ...)'
    if (!(s.itemPattern || '').trim()) return 'Describe the items (a pattern over item code and name)'
    try {
        new RegExp(s.itemPattern, 'i')
    } catch (e) {
        return `The item pattern is not valid: ${e.message}`
    }
    return ''
}

async function pages(baseUrl, creds, params, counter) {
    const { erpPageSize, erpMaxRows } = getLimits()
    const rows = []
    for (let start = 0; ; start += erpPageSize) {
        const page = await getList(baseUrl, creds, { ...params, limit_start: start, limit_page_length: erpPageSize })
        if (!Array.isArray(page)) throw new Error('ERPNext returned an unexpected answer for a stock query')
        rows.push(...page)
        counter.n += page.length
        if (counter.n > erpMaxRows) throw new Error(`More than ${erpMaxRows} stock rows are needed. Narrow the items or the period.`)
        if (page.length < erpPageSize) break
    }
    return rows
}

const itemCache = new Map()
export const clearStockCache = () => itemCache.clear()

async function matchingItems(baseUrl, creds, m, counter) {
    const s = m.stock
    const doctype = m.itemDoctype || 'Item'
    const key = `${baseUrl}|${doctype}`
    let all = itemCache.get(key)
    if (!all || Date.now() - all.at > 300000) {
        const rows = await pages(baseUrl, creds, { doctype, fields: ['name', 'item_name'], order_by: 'name asc' }, counter)
        all = { at: Date.now(), rows }
        itemCache.set(key, all)
    }
    const re = new RegExp(s.itemPattern, 'i')
    return all.rows.filter((r) => re.test(normalizeText(`${r.name} ${r.item_name || ''}`))).map((r) => r.name)
}

// Map(company -> [{ bucket: null, value }])
export async function stockValues({ baseUrl, creds, mapping: m, companies, range, diag }) {
    const issue = stockIssue(m)
    if (issue) throw new Error(issue)
    const s = m.stock
    const doctype = m.doctype || 'Stock Ledger Entry'
    const qty = m.qtyField || 'actual_qty'
    const itemField = m.itemField || 'item_code'
    const dateField = m.dateField || 'posting_date'
    const companyField = m.companyField || 'company'
    let extra = []
    if ((m.filters || '').trim()) {
        try {
            extra = JSON.parse(m.filters)
        } catch (e) {
            throw new Error('Filters are not valid JSON')
        }
        if (!Array.isArray(extra)) throw new Error('Filters must be a JSON array')
    }
    const counter = { n: 0 }
    const items = await matchingItems(baseUrl, creds, m, counter)
    if (diag) diag.items = items
    const out = new Map(companies.map((c) => [c, [{ bucket: null, value: 0 }]]))
    if (!items.length) return out

    const sumField = `sum(\`${qty}\`) as total`
    const group = async (filters0, byDay) => {
        // rows { company, item, day, total }
        const res = []
        for (const cs of chunk(companies, 40)) {
            for (const is of chunk(items, 200)) {
                const fields = [companyField, itemField, ...(byDay ? [dateField] : []), sumField]
                const groupBy = [companyField, itemField, ...(byDay ? [dateField] : [])].join(', ')
                const filters = [...extra, ...filters0, [companyField, 'in', cs], [itemField, 'in', is]]
                let rows
                try {
                    rows = await pages(baseUrl, creds, {
                        doctype,
                        fields,
                        filters,
                        group_by: groupBy,
                        order_by: groupBy.replace(/, /g, ' asc, ') + ' asc',
                    }, counter)
                } catch (e) {
                    // an older ERPNext that refuses grouped sums: read the ledger rows and add them up here
                    if (e.status !== 417 && e.status !== 400 && e.status !== 500) throw e
                    const raw = await pages(baseUrl, creds, {
                        doctype,
                        fields: [companyField, itemField, ...(byDay ? [dateField] : []), qty],
                        filters,
                        order_by: 'name asc',
                    }, counter)
                    const sums = new Map()
                    for (const r of raw) {
                        const k = [r[companyField], r[itemField], byDay ? String(r[dateField]).slice(0, 10) : ''].join('\u0000')
                        sums.set(k, { ...r, total: (sums.get(k)?.total || 0) + (Number(r[qty]) || 0) })
                    }
                    rows = [...sums.values()]
                }
                for (const r of rows) res.push({ company: r[companyField], item: r[itemField], day: byDay ? String(r[dateField]).slice(0, 10) : null, total: Number(r.total) || 0 })
            }
        }
        return res
    }
    const sumBy = (rows, key) => {
        const o = new Map()
        for (const r of rows) o.set(key(r), (o.get(key(r)) || 0) + r.total)
        return o
    }
    const vt = Array.isArray(s.voucherTypes) && s.voucherTypes.length ? [['voucher_type', 'in', s.voucherTypes]] : []
    const set = (c, v) => out.set(c, [{ bucket: null, value: Math.round(v * 1000) / 1000 }])

    if (s.metric === 'received' || s.metric === 'issued') {
        const rows = await group([[dateField, 'between', [range.start, range.end]], [qty, s.metric === 'received' ? '>' : '<', 0], ...vt], false)
        const t = sumBy(rows, (r) => r.company)
        for (const c of companies) set(c, Math.abs(t.get(c) || 0))
        return out
    }
    if (s.metric === 'opening') {
        const t = sumBy(await group([[dateField, '<', range.start]], false), (r) => r.company)
        for (const c of companies) set(c, t.get(c) || 0)
        return out
    }
    if (s.metric === 'closing') {
        const t = sumBy(await group([[dateField, '<=', range.end]], false), (r) => r.company)
        for (const c of companies) set(c, t.get(c) || 0)
        return out
    }
    // stock-out days: walk the daily balance of every facility (class level) or item (item level)
    const before = await group([[dateField, '<', range.start]], false)
    const during = await group([[dateField, 'between', [range.start, range.end]]], true)
    const everStocked = new Set(before.map((r) => r.company + '\u0000' + r.item))
    during.forEach((r) => everStocked.add(r.company + '\u0000' + r.item))
    const first = dayMs(range.start)
    const last = dayMs(range.end)
    const perItem = s.level === 'item'
    const track = new Map() // series key -> { balance, moves: Map(day -> qty), stocked }
    const series = (r) => (perItem ? `${r.company}\u0000${r.item}` : r.company)
    const get = (k) => {
        if (!track.has(k)) track.set(k, { balance: 0, moves: new Map(), stocked: false })
        return track.get(k)
    }
    for (const r of before) get(series(r)).balance += r.total
    for (const r of during) {
        const t = get(series(r))
        t.moves.set(r.day, (t.moves.get(r.day) || 0) + r.total)
    }
    for (const k of everStocked) get(perItem ? k : k.split('\u0000')[0]).stocked = true
    const days = new Map(companies.map((c) => [c, 0]))
    for (const [k, t] of track) {
        if (!t.stocked) continue
        const company = k.split('\u0000')[0]
        if (!days.has(company)) continue
        let bal = t.balance
        let n = 0
        for (let d = first; d <= last; d += DAY) {
            bal += t.moves.get(isoDay(d)) || 0
            if (bal <= 0) n++
        }
        days.set(company, days.get(company) + n)
    }
    for (const c of companies) set(c, days.get(c))
    return out
}
