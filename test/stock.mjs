// Stock ledger metrics against a fake ERPNext that evaluates filters, group_by and sum(); expected
// numbers come from plain loops over the same ledger.
import assert from 'node:assert/strict'
const L = new URL('../src/lib/', import.meta.url).href
const S = await import(L + 'sync.mjs')
const A = await import(L + 'advanced.mjs')
const ST = await import(L + 'stock.mjs')
const { configureLimits } = await import(L + 'limits.mjs')
configureLimits({ erpConcurrency: 4, erpRetryBaseMs: 0, erpPageSize: 8 })

const items = [
  { name: 'ACT-6x1', item_name: 'Artemether-Lumefantrine 20/120 6x1' },
  { name: 'ACT-6x2', item_name: 'Artémether Lumefantrine 6x2' },
  { name: 'PARA', item_name: 'Paracetamol 500mg' },
  { name: 'RDT', item_name: 'Malaria rapid test kit' },
]
// [company, item, date, qty, voucher_type]
const led = [
  ['A', 'ACT-6x1', '2026-05-10', 100, 'Purchase Receipt'],
  ['A', 'ACT-6x1', '2026-05-20', -40, 'Stock Entry'],
  ['A', 'ACT-6x1', '2026-06-03', -60, 'Stock Entry'],   // balance 0 from Jun 3
  ['A', 'ACT-6x1', '2026-06-10', 50, 'Purchase Receipt'], // back to 50 on Jun 10
  ['A', 'ACT-6x1', '2026-06-25', -50, 'Stock Entry'],   // 0 from Jun 25
  ['A', 'ACT-6x2', '2026-06-02', 30, 'Purchase Receipt'],
  ['A', 'PARA', '2026-06-02', 999, 'Purchase Receipt'],
  ['B', 'ACT-6x1', '2026-06-15', 20, 'Purchase Receipt'], // only stocked from Jun 15
  ['B', 'ACT-6x1', '2026-06-20', -5, 'Stock Entry'],
  ['A', 'ACT-6x1', '2026-06-12', 7, 'Stock Entry'],
]
const tables = {
  Item: items,
  'Stock Ledger Entry': led.map(([company, item_code, posting_date, actual_qty, voucher_type], i) => ({ name: 'S' + i, company, item_code, posting_date, actual_qty, voucher_type, is_cancelled: 0 })),
}
const test = (r, [f, op, v]) => {
  const x = r[f]
  switch (op) {
    case '=': return x == v
    case '<': return x < v
    case '<=': return x <= v
    case '>': return x > v
    case 'in': return v.includes(x)
    case 'between': return x >= v[0] && x <= v[1]
  }
  throw new Error('unsupported ' + op)
}
globalThis.fetch = async (url) => {
  const u = new URL(url)
  const q = Object.fromEntries([...u.searchParams].map(([k, v]) => { try { return [k, JSON.parse(v)] } catch { return [k, v] } }))
  if (process.env.NO_GROUP && q.group_by) return new Response(JSON.stringify({ exc: 'group_by refused' }), { status: 417 })
  const rows = (tables[q.doctype] || []).filter((r) => (q.filters || []).every((f) => test(r, f)))
  const fields = q.fields
  let out
  const agg = fields.find((f) => /^sum\(/.test(f))
  if (agg) {
    const col = agg.match(/`(\w+)`/)[1]
    const keys = fields.filter((f) => f !== agg)
    const g = new Map()
    for (const r of rows) { const k = keys.map((f) => r[f]).join('|'); if (!g.has(k)) g.set(k, { ...Object.fromEntries(keys.map((f) => [f, r[f]])), total: 0 }); g.get(k).total += r[col] }
    out = [...g.values()]
  } else out = rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])))
  const s = q.limit_start || 0
  return new Response(JSON.stringify({ message: out.slice(s, s + q.limit_page_length) }), { status: 200 })
}

const creds = { apiKey: 'k', apiSecret: 's' }
const range = { id: '202606', start: '2026-06-01', end: '2026-06-30' }
const base = { source: 'doctype', name: 'x', doctype: 'Stock Ledger Entry', companyField: 'company', dateField: 'posting_date', aggregation: 'stock', filters: '[["is_cancelled","=",0]]', dataElement: 'DE', categoryOptionCombo: 'C0' }
const stock = (o) => ({ itemPattern: 'artemether.lumefantrine', ...o })
const val = async (metric, extra = {}) => {
  const m = { ...base, stock: stock({ metric, ...extra.stock }), ...extra.m }
  const r = await A.rowsValues({ baseUrl: 'https://erp.test', creds, mapping: m, companies: ['A', 'B', 'C'], range })
  return Object.fromEntries([...r].map(([c, v]) => [c, v[0].value]))
}
let checks = 0
const same = (a, b, l) => { assert.deepEqual(a, b, l); checks++ }

const isAct = (i) => i.startsWith('ACT')
const sumWhere = (f) => { const o = { A: 0, B: 0, C: 0 }; for (const [c, i, d, q, v] of led) if (isAct(i) && f(d, q, v)) o[c] += q; return o }
same(await val('opening'), sumWhere((d) => d < range.start), 'opening balance (accents and pack sizes matched by pattern)')
same(await val('closing'), sumWhere((d) => d <= range.end), 'closing balance')
const rec = sumWhere((d, q) => d >= range.start && d <= range.end && q > 0)
same(await val('received'), rec, 'received')
const iss = sumWhere((d, q) => d >= range.start && d <= range.end && q < 0)
same(await val('issued'), { A: -iss.A, B: -iss.B, C: 0 }, 'issued (shown as a positive number)')
same(await val('received', { stock: { voucherTypes: ['Stock Entry'] } }), sumWhere((d, q, v) => d >= range.start && d <= range.end && q > 0 && v === 'Stock Entry'), 'received limited to voucher types')

// stock-out days by walking the daily balance, computed independently
function outDays(company, level) {
  const its = [...new Set(led.filter((l) => l[0] === company && isAct(l[1])).map((l) => l[1]))]
  const series = level === 'item' ? its.map((i) => [i]) : [its]
  let total = 0
  for (const s of series) {
    const ever = led.some((l) => l[0] === company && s.includes(l[1]) && l[2] <= range.end)
    if (!ever) continue
    for (let d = 1; d <= 30; d++) {
      const day = `2026-06-${String(d).padStart(2, '0')}`
      const bal = led.filter((l) => l[0] === company && s.includes(l[1]) && l[2] <= day).reduce((a, l) => a + l[3], 0)
      if (bal <= 0) total++
    }
  }
  return total
}
same(await val('stockoutdays'), { A: outDays('A', 'class'), B: outDays('B', 'class'), C: 0 }, 'stock-out days, items together')
same(await val('stockoutdays', { stock: { level: 'item' } }), { A: outDays('A', 'item'), B: outDays('B', 'item'), C: 0 }, 'stock-out days, item by item')
assert.ok(outDays('B', 'class') >= 14); checks++ // B had nothing before Jun 15

// through the app's compute path
const rows = await S.computeRows({ baseUrl: 'https://erp.test', creds, dsConfig: { mappings: [{ ...base, stock: stock({ metric: 'closing' }) }], facilities: [{ company: 'A', orgUnit: 'OUA' }, { company: 'B', orgUnit: 'OUB' }] }, meta: { id: 'DS', dataElements: [{ id: 'DE', cocs: [{ id: 'C0' }] }], organisationUnits: [{ id: 'OUA' }, { id: 'OUB' }] }, range })
same(rows.map((r) => r.value), [sumWhere((d) => d <= range.end).A, sumWhere((d) => d <= range.end).B], 'stock mapping flows through computeRows')

assert.match(ST.stockIssue({ ...base, stock: { metric: 'closing', itemPattern: '(' } }), /not valid/); checks++
assert.match(ST.stockIssue({ ...base, stock: {} }), /Choose what/); checks++
assert.ok(!S.mappingReady({ ...base, stock: { metric: 'closing' } })); checks++
assert.ok(S.mappingReady({ ...base, stock: stock({ metric: 'closing' }) })); checks++
console.log(`ALL STOCK TESTS PASSED (${checks} checks)`)
