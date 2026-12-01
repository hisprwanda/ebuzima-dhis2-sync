// Advanced aggregations against a fake ERPNext that really evaluates filters, grouping, paging,
// child tables and `or_filters`. Expected numbers are computed here by plain loops, independently.
import assert from 'node:assert/strict'
const L = new URL('../src/lib/', import.meta.url).href
const S = await import(L + 'sync.mjs')
const A = await import(L + 'advanced.mjs')
const { configureLimits } = await import(L + 'limits.mjs')
configureLimits({ erpConcurrency: 4, erpRetryBaseMs: 0, erpPageSize: 7 }) // tiny pages: exercise paging

// ---------------- data ----------------
let seed = 7
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n)
const companies = ['A', 'B', 'C', 'D']
const patients = []
for (let i = 1; i <= 60; i++) {
  const age = [0, 2, 4, 6, 12, 15, 20, 30, 49, 50, 64, 80][i % 12]
  patients.push({ name: 'P' + i, sex: i % 2 ? 'Female' : 'Male', dob: `${2026 - age - 1}-0${1 + (i % 9)}-15`, creation: i <= 40 ? '2026-10-12' : '2026-08-12' })
}
const encounters = []
let en = 0
for (const company of companies) {
  const n = company === 'D' ? 0 : 50
  for (let i = 0; i < n; i++) {
    const p = patients[rnd(60)]
    en++
    const oct = rnd(10) < 6
    encounters.push({ name: 'E' + String(en).padStart(4, '0'), company, patient: p.name, patient_sex: p.sex, encounter_date: oct ? `2026-10-${String(1 + rnd(28)).padStart(2, '0')}` : `2026-0${7 + rnd(3)}-1${rnd(9)}` })
  }
}
const diag = []
for (const e of encounters) { const r = rnd(5); if (r === 0) diag.push({ parent: e.name, diagnosis: 'Malaria' }); if (r === 1) diag.push({ parent: e.name, diagnosis: 'Malaria' }, { parent: e.name, diagnosis: 'Fever' }); if (r === 2) diag.push({ parent: e.name, diagnosis: 'Cough' }) }
const labs = []
let ln = 0
for (const company of companies) for (let i = 0; i < (company === 'C' ? 0 : 24); i++) { ln++; labs.push({ name: 'L' + ln, company, patient: patients[rnd(60)].name, result_date: `2026-10-${String(1 + rnd(28)).padStart(2, '0')}`, result: rnd(3) === 0 ? 'Positive' : 'Negative' }) }
const stays = [
  ['A', '2026-09-28 10:00:00', '2026-10-03'],   // spans start
  ['A', '2026-10-10 08:00:00', '2026-10-10'],   // same day
  ['A', '2026-10-20 08:00:00', null],           // still admitted -> until Oct 31
  ['A', '2026-09-01 08:00:00', '2026-09-20'],   // outside
  ['B', '2026-10-30 08:00:00', '2026-11-04'],   // spans end
  ['B', '2026-10-05 12:00:00', '2026-10-08'],
].map(([company, admitted_datetime, discharge_date], i) => ({ name: 'IR' + i, company, patient: 'P' + (i + 1), admitted_datetime, discharge_date }))
const tables = { Patient: patients, 'Patient Encounter': encounters, 'Patient Encounter Diagnosis': diag, 'Lab Test': labs, 'Inpatient Record': stays }

// ---------------- fake ERPNext ----------------
const val = (v) => (v === undefined ? null : v)
const test = (r, [f, op, v]) => {
  const x = val(r[f])
  const d = (s) => String(s ?? '').slice(0, 10)
  switch (op) {
    case '=': return x == v
    case '!=': return x != v
    case '<': return x !== null && String(x) < String(v)
    case '<=': return x !== null && String(x) <= String(v)
    case '>': return x !== null && String(x) > String(v)
    case '>=': return x !== null && String(x) >= String(v)
    case 'in': return v.includes(x)
    case 'between': return x !== null && d(x) >= v[0] && d(x) <= v[1]
    case 'is': return v === 'set' ? x !== null && x !== '' : x === null || x === ''
    case 'is not set': return x === null || x === ''
  }
  throw new Error('fake: unsupported operator ' + op)
}
const norm = (f) => (f[1] === 'is' && f[2] === 'not set' ? [f[0], 'is not set', null] : f)
let calls = 0
globalThis.fetch = async (url) => {
  calls++
  const u = new URL(url)
  const method = u.pathname.split('/').pop().replace('frappe.client.', '')
  const q = Object.fromEntries([...u.searchParams].map(([k, v]) => { try { return [k, JSON.parse(v)] } catch { return [k, v] } }))
  const rows = (tables[q.doctype] || []).filter((r) => (q.filters || []).every((f) => test(r, norm(f))) && (!q.or_filters || q.or_filters.some((f) => test(r, norm(f)))))
  if (q.doctype === 'Patient Encounter Diagnosis' && q.parent !== 'Patient Encounter') return new Response(JSON.stringify({ exc: 'Parent is required' }), { status: 417 })
  let message
  if (method === 'get_count') message = rows.length
  else {
    const fields = q.fields || []
    const aggs = fields.filter((f) => /\(/.test(f))
    let out
    if (aggs.length) {
      const plain = fields.filter((f) => !/\(/.test(f))
      const groups = new Map()
      for (const r of rows) { const k = plain.map((f) => r[f]).join('\u0000'); if (!groups.has(k)) groups.set(k, { row: Object.fromEntries(plain.map((f) => [f, r[f]])), n: 0, sum: 0 }); const g = groups.get(k); g.n++; g.sum += Number(r.amount || 0) }
      out = [...groups.values()].map((g) => ({ ...g.row, total: /^sum/.test(aggs[0]) ? g.sum : g.n }))
      if (!plain.length && !out.length) out = [{ total: 0 }]
    } else if (q.group_by) {
      const keys = q.group_by.split(',').map((x) => x.trim())
      const seen = new Set(); out = []
      for (const r of rows) { const k = keys.map((f) => r[f]).join('\u0000'); if (!seen.has(k)) { seen.add(k); out.push(Object.fromEntries(fields.map((f) => [f, r[f]]))) } }
    } else out = rows.map((r) => Object.fromEntries(fields.map((f) => [f, val(r[f])])))
    const start = q.limit_start || 0
    message = out.slice(start, start + (q.limit_page_length ?? 20))
  }
  return new Response(JSON.stringify({ message }), { status: 200 })
}

// ---------------- helpers ----------------
const range = { id: '202610', start: '2026-10-01', end: '2026-10-31' }
const inOct = (d) => d >= range.start && d <= range.end
const creds = { apiKey: 'k', apiSecret: 's' }
const base = { source: 'doctype', name: 'm', doctype: 'Patient Encounter', dateField: 'encounter_date', companyField: 'company', aggregation: 'count', sumField: '', filters: '', dataElement: 'DE', categoryOptionCombo: 'C0' }
const meta = { id: 'DS', dataElements: [{ id: 'DE', cocs: [{ id: 'C0' }, { id: 'F' }, { id: 'M' }, { id: 'a1' }, { id: 'a2' }, { id: 'a3' }] }], organisationUnits: companies.map((c) => ({ id: 'OU' + c })) }
const ds = (mappings) => ({ mappings, facilities: companies.map((c) => ({ company: c, orgUnit: 'OU' + c })) })
const run = (mappings) => S.computeRows({ baseUrl: 'https://erp.test', creds, dsConfig: ds(mappings), meta, range })
const by = (rows, name) => Object.fromEntries(rows.filter((r) => (r.mapping.baseName || r.mapping.name) === name && r.categoryOptionCombo === undefined).map((r) => [r.company, r.error ? 'ERR ' + r.error : r.value]))
const byCoc = (rows, name) => { const o = {}; for (const r of rows.filter((x) => (x.mapping.baseName || x.mapping.name) === name)) (o[r.company] ||= {})[r.categoryOptionCombo ?? r.mapping.categoryOptionCombo] = r.error ? 'ERR ' + r.error : r.value; return o }
const ageOn = (dob, asOf) => { const [y, m, d] = dob.split('-').map(Number), [Y, M, D] = asOf.split('-').map(Number); return Y - y - (M < m || (M === m && D < d) ? 1 : 0) }
const eIn = (c) => encounters.filter((e) => e.company === c && inOct(e.encounter_date))
const before = (c, p) => encounters.some((e) => e.company === c && e.patient === p && e.encounter_date < range.start)
let checks = 0
const same = (got, want, label) => { assert.deepEqual(got, want, label); checks++ }
const perCompany = (f) => Object.fromEntries(companies.map((c) => [c, f(c)]))

// ---------------- helpers: dates ----------------
same(A.ageOn('2020-10-31', '2026-10-31'), 6, 'age on birthday')
same(A.ageOn('2020-11-01', '2026-10-31'), 5, 'age before birthday')
same(A.ageOn('', '2026-10-31'), null, 'no dob')
same(A.bedDays('2026-09-28 10:00:00', '2026-10-03', range), 2, 'bed days from before the period')
same(A.bedDays('2026-10-10 08:00:00', '2026-10-10', range), 1, 'same-day stay counts one')
same(A.bedDays('2026-10-20 08:00:00', null, range), 12, 'still admitted until period end (Oct 20 to Oct 31)')
same(A.bedDays('2026-10-30 08:00:00', '2026-11-04', range), 2, 'stay running past the period')
same(A.bedDays('2026-09-01 08:00:00', '2026-09-20', range), 0, 'stay outside the period')

// ---------------- row engine ----------------
const r1 = await run([
  { ...base, name: 'count' },
  { ...base, name: 'distinct', aggregation: 'distinct' },
  { ...base, name: 'new', aggregation: 'new' },
  { ...base, name: 'repeat', aggregation: 'repeat' },
  { ...base, name: 'atleast2', aggregation: 'atleast', minCount: 2 },
])
same(by(r1, 'count'), perCompany((c) => eIn(c).length), 'count')
same(by(r1, 'distinct'), perCompany((c) => new Set(eIn(c).map((e) => e.patient)).size), 'distinct patients')
same(by(r1, 'new'), perCompany((c) => [...new Set(eIn(c).map((e) => e.patient))].filter((p) => !before(c, p)).length), 'new cases (first ever)')
same(by(r1, 'repeat'), perCompany((c) => eIn(c).length - [...new Set(eIn(c).map((e) => e.patient))].filter((p) => !before(c, p)).length), 'repeat visits')
same(by(r1, 'atleast2'), perCompany((c) => { const n = {}; eIn(c).forEach((e) => (n[e.patient] = (n[e.patient] || 0) + 1)); return Object.values(n).filter((x) => x >= 2).length }), 'patients with 2+ records')
assert.ok(by(r1, 'new').A > 0 && by(r1, 'repeat').A > 0 && by(r1, 'atleast2').A > 0, 'the data really exercises these cases'); checks++

// filters still apply, and other engines too
const r2 = await run([{ ...base, name: 'fem', aggregation: 'distinct', filters: '[["patient_sex","=","Female"]]' }])
same(by(r2, 'fem'), perCompany((c) => new Set(eIn(c).filter((e) => e.patient_sex === 'Female').map((e) => e.patient)).size), 'distinct with a filter')

// ---------------- splits ----------------
const sexBuckets = [{ value: 'Female', categoryOptionCombo: 'F' }, { value: 'Male', categoryOptionCombo: 'M' }]
const r3 = await run([{ ...base, name: 'sex', breakdown: { by: 'field', source: 'self', field: 'patient_sex', buckets: sexBuckets } }])
same(byCoc(r3, 'sex'), perCompany((c) => ({ F: eIn(c).filter((e) => e.patient_sex === 'Female').length, M: eIn(c).filter((e) => e.patient_sex === 'Male').length })), 'split by sex, done by ERPNext')
const ageBuckets = [{ min: 0, max: 4, categoryOptionCombo: 'a1' }, { min: 5, max: 49, categoryOptionCombo: 'a2' }, { min: 50, max: '', categoryOptionCombo: 'a3' }]
const ageOf = (pn) => ageOn(patients.find((p) => p.name === pn).dob, range.end)
const bandOf = (a) => (a <= 4 ? 'a1' : a <= 49 ? 'a2' : 'a3')
const r4 = await run([{ ...base, name: 'age', breakdown: { by: 'age', source: 'patient', patientField: 'patient', dobField: 'dob', buckets: ageBuckets } }])
same(byCoc(r4, 'age'), perCompany((c) => { const o = { a1: 0, a2: 0, a3: 0 }; eIn(c).forEach((e) => o[bandOf(ageOf(e.patient))]++); return o }), 'split by age group from the patient date of birth')
const r5 = await run([{ ...base, name: 'reg', doctype: 'Patient', dateField: 'creation', companyField: '', breakdown: { by: 'age', source: 'self', dobField: 'dob', buckets: ageBuckets } }])
const regs = patients.filter((p) => inOct(p.creation))
same(byCoc(r5, 'reg').A, (() => { const o = { a1: 0, a2: 0, a3: 0 }; regs.forEach((p) => o[bandOf(ageOn(p.dob, range.end))]++); return o })(), 'age groups from a date of birth on the same doctype (ERPNext side)')
const r6 = await run([{ ...base, name: 'psex', aggregation: 'distinct', breakdown: { by: 'field', source: 'patient', patientField: 'patient', field: 'sex', buckets: sexBuckets } }])
same(byCoc(r6, 'psex'), perCompany((c) => { const f = new Set(), m = new Set(); eIn(c).forEach((e) => (patients.find((p) => p.name === e.patient).sex === 'Female' ? f : m).add(e.patient)); return { F: f.size, M: m.size } }), 'distinct patients by the sex on the patient record')

// ---------------- child table (diagnosis) ----------------
const hasDiag = (e, d) => diag.some((x) => x.parent === e.name && x.diagnosis === d)
const r7 = await run([
  { ...base, name: 'malaria', childDoctype: 'Patient Encounter Diagnosis', childFilters: '[["diagnosis","=","Malaria"]]' },
  { ...base, name: 'malariaPatients', aggregation: 'distinct', childDoctype: 'Patient Encounter Diagnosis', childFilters: '[["diagnosis","=","Malaria"]]' },
])
same(by(r7, 'malaria'), perCompany((c) => eIn(c).filter((e) => hasDiag(e, 'Malaria')).length), 'count of encounters with a diagnosis')
same(by(r7, 'malariaPatients'), perCompany((c) => new Set(eIn(c).filter((e) => hasDiag(e, 'Malaria')).map((e) => e.patient)).size), 'distinct patients with a diagnosis')
assert.ok(by(r7, 'malaria').A > 0); checks++

// "new" with a child condition: only earlier records that ALSO have the diagnosis count as history
const r7b = await run([{ ...base, name: 'newMalaria', aggregation: 'new', childDoctype: 'Patient Encounter Diagnosis', childFilters: '[["diagnosis","=","Malaria"]]' }])
same(by(r7b, 'newMalaria'), perCompany((c) => [...new Set(eIn(c).filter((e) => hasDiag(e, 'Malaria')).map((e) => e.patient))].filter((p) => !encounters.some((x) => x.company === c && x.patient === p && x.encounter_date < range.start && hasDiag(x, 'Malaria'))).length), 'first diagnosis ever (earlier encounters without the diagnosis do not count)')
assert.notDeepEqual(by(r7b, 'newMalaria'), by(await run([{ ...base, name: 'plainNew', aggregation: 'new' }]), 'plainNew')); checks++

// ---------------- bed-days ----------------
const r8 = await run([{ ...base, name: 'bd', doctype: 'Inpatient Record', aggregation: 'beddays', startField: 'admitted_datetime', endField: 'discharge_date', dateField: '' }])
same(by(r8, 'bd'), { A: 2 + 1 + 12, B: 2 + 3, C: 0, D: 0 }, 'bed-days')

// ---------------- ratio, helper mappings ----------------
const labBase = { ...base, doctype: 'Lab Test', dateField: 'result_date' }
const r9 = await run([
  { ...labBase, name: 'tests', send: false },
  { ...labBase, name: 'positive', send: false, filters: '[["result","=","Positive"]]' },
  { source: 'calc', name: 'positivity', numerator: 'positive', denominator: 'tests', multiplier: 100, decimals: 1, dataElement: 'DE', categoryOptionCombo: 'C0' },
])
const labsIn = (c, f = () => true) => labs.filter((l) => l.company === c && inOct(l.result_date) && f(l))
const pos = r9.filter((r) => r.mapping.name === 'positivity')
same(Object.fromEntries(pos.map((r) => [r.company, r.skip ? 'skip' : r.value])), perCompany((c) => (labsIn(c).length ? Math.round((labsIn(c, (l) => l.result === 'Positive').length / labsIn(c).length) * 1000) / 10 : 'skip')), 'percentage, with a skipped zero denominator')
assert.ok(r9.filter((r) => r.mapping.name === 'tests').every((r) => r.skip), 'helper rows are marked as not sent'); checks++
const pay = S.buildPayload({ dsConfig: ds([]), meta, rows: r9, period: '202610' })
same(pay.payload.dataValues.length, 3, 'only the ratio is sent (3 facilities with tests); helpers and the skipped zero are not')
const bad = await run([{ source: 'calc', name: 'x', numerator: 'nope', denominator: 'tests', dataElement: 'DE', categoryOptionCombo: 'C0' }])
assert.match(bad.find((r) => r.mapping.name === 'x').error, /“nope” was not found/); checks++

// ---------------- payload of a split ----------------
const pay2 = S.buildPayload({ dsConfig: ds([]), meta, rows: r3, period: '202610' })
same(pay2.payload.dataValues.filter((v) => v.orgUnit === 'OUA').map((v) => v.categoryOptionCombo).sort(), ['F', 'M'], 'each split value goes to its own category option combo')

// ---------------- readiness rules ----------------
const ready = (m) => S.mappingReady(m)
same(ready({ ...base }), true, 'plain mapping ready')
same(ready({ ...base, categoryOptionCombo: '', breakdown: { by: 'field', field: 'patient_sex', buckets: sexBuckets } }), true, 'split mapping ready without a single combo')
same(ready({ ...base, breakdown: { by: 'field', field: 'patient_sex', buckets: [{ value: 'Male', categoryOptionCombo: '' }] } }), false, 'split bucket without combo')
same(ready({ ...base, aggregation: 'new', dateField: '' }), false, 'new cases need a date field')
same(ready({ ...base, aggregation: 'beddays' }), false, 'bed-days need the admission field')
same(ready({ ...base, childDoctype: 'X', childFilters: '' }), false, 'child table needs filters')
same(ready({ source: 'calc', numerator: 'a', denominator: 'b', send: false }), true, 'helper ratio needs no target')
same(ready({ source: 'calc', numerator: 'a', denominator: '', dataElement: 'DE', categoryOptionCombo: 'C0' }), false, 'ratio needs both parts')
same(ready({ ...base, send: false, dataElement: '', categoryOptionCombo: '' }), true, 'helper mapping needs no target')

// ---------------- safety stops ----------------
const extra = Array.from({ length: 1100 }, (_, i) => ({ name: 'X' + i, company: 'D', patient: 'P1', patient_sex: 'Female', encounter_date: '2026-10-05' }))
encounters.push(...extra)
configureLimits({ erpPageSize: 400, erpMaxRows: 1000, erpRetryBaseMs: 0 })
const r10 = await run([{ ...base, name: 'big', aggregation: 'distinct' }])
assert.match(by(r10, 'big').A, /More than 1000 records/); checks++
encounters.length -= extra.length
configureLimits({ erpPageSize: 7, erpRetryBaseMs: 0 })
const r11 = await run([{ ...base, name: 'badf', aggregation: 'distinct', filters: '{"a":1}' }])
assert.match(by(r11, 'badf').A, /JSON array/); checks++

console.log(`ALL ADVANCED AGGREGATION TESTS PASSED (${checks} checks)`)
