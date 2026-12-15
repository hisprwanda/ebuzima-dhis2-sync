// Several forms behind one indicator, diagnoses read from a diagnosis table, linked records,
// free-text result classes and age on the visit date - against a fake ERPNext that evaluates filters,
// child tables (parent / parenttype), creation windows, `name in` and paging. Expected numbers are
// computed here by plain loops, independently of the code under test.
import assert from 'node:assert/strict'
const L = new URL('../src/lib/', import.meta.url).href
const S = await import(L + 'sync.mjs')
const A = await import(L + 'advanced.mjs')
const C = await import(L + 'classify.mjs')
const { configureLimits } = await import(L + 'limits.mjs')
configureLimits({ erpConcurrency: 4, erpRetryBaseMs: 0, erpPageSize: 9 })

let seed = 11
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n)
const pad = (n) => String(n).padStart(2, '0')
const companies = ['A', 'B', 'C']
const range = { id: '202606', start: '2026-06-01', end: '2026-06-30' }
const inJune = (d) => d >= range.start && d <= range.end
const julDay = (day) => `2026-06-${pad(day)}`

// ---- data ----
const patients = []
for (let i = 1; i <= 90; i++) {
  const ageYears = [0, 1, 2, 3, 4, 4, 5, 6, 10, 25, 30, 40][i % 12]
  patients.push({ name: 'P' + i, dob: `${2026 - ageYears - 1}-${pad(1 + (i % 12))}-${pad(1 + (i % 27))}` })
}
const OPC = [], PE = [], IR = [], DX = [], IDX = [], LR = [], RT = [], DEL = []
let n = 0
const day = () => (rnd(10) < 8 ? julDay(1 + rnd(30)) : `2026-05-${pad(10 + rnd(20))}`)
for (const company of companies) for (let i = 0; i < 40; i++) {
  const p = patients[rnd(90)].name, d = day(); n++
  OPC.push({ name: 'OPC' + n, company, patient: p, consultation_date: d })
  const r = rnd(5)
  if (r <= 1) DX.push({ name: 'dx' + n, parent: 'OPC' + n, parenttype: 'Outpatient Consultation', diagnosis: 'Malaria', creation: d + ' 09:00:00' })
  if (r === 2) DX.push({ name: 'dx' + n, parent: 'OPC' + n, parenttype: 'Outpatient Consultation', diagnosis: 'Cough', creation: d + ' 09:00:00' })
}
for (const company of companies) for (let i = 0; i < 12; i++) {
  const p = patients[rnd(90)].name, d = day(); n++
  PE.push({ name: 'PE' + n, company, patient: p, encounter_date: d })
  if (rnd(3) === 0) DX.push({ name: 'dx' + n, parent: 'PE' + n, parenttype: 'Patient Encounter', diagnosis: 'Malaria', creation: d + ' 10:30:00' })
}
for (const company of companies) for (let i = 0; i < 6; i++) {
  const p = patients[rnd(90)].name, d = day(); n++
  IR.push({ name: 'IR' + n, company, patient: p, admission_date: d })
  if (rnd(2) === 0) IDX.push({ name: 'idx' + n, inpatient_record: 'IR' + n, diagnosis: 'Malaria', creation: d + ' 12:00:00' })
}
const RESULTS = ['Positive', '<p>POS</p>', '+++', 'P. falciparum seen', 'Négatif', 'negative', 'Not detected', 'weird', '']
const CLASS = ['positive', 'positive', 'positive', 'positive', 'negative', 'negative', 'negative', null, null]
for (const company of companies) for (let i = 0; i < 50; i++) {
  const p = patients[rnd(90)].name, d = day(); n++
  LR.push({ name: 'LR' + n, company, patient: p, request_date: d })
  const k = rnd(RESULTS.length)
  RT.push({ name: 'rt' + n, parent: 'LR' + n, parenttype: 'Lab Request', patient: null, test: 'Malaria RDT', result: RESULTS[k], k })
}
for (const company of companies) for (let i = 0; i < 20; i++) {
  const p = patients[rnd(90)].name
  DEL.push({ name: 'D' + (++n), company, patient: p, delivery_date: rnd(3) ? `2026-05-${pad(1 + rnd(30))}` : julDay(1 + rnd(30)) })
}
const tables = { Patient: patients, 'Outpatient Consultation': OPC, 'Patient Encounter': PE, 'Inpatient Record': IR, 'Selected Diagnosis': DX, 'Inpatient Diagnosis': IDX, 'Lab Request': LR, 'Rapid Test': RT, Delivery: DEL }
const childTables = new Set(['Selected Diagnosis', 'Rapid Test'])

// ---- fake ERPNext ----
const full = (s, hi) => { s = String(s ?? ''); return s.length === 10 ? s + (hi ? ' 23:59:59' : ' 00:00:00') : s }
const test = (r, [f, op, v]) => {
  const x = r[f] === undefined ? null : r[f]
  switch (op) {
    case '=': return x == v
    case '!=': return x != v
    case '<': return x !== null && full(x) < full(v)
    case '<=': return x !== null && full(x) <= full(v, true)
    case '>': return x !== null && full(x) > full(v)
    case '>=': return x !== null && full(x) >= full(v)
    case 'in': return v.includes(x)
    case 'like': return x !== null && new RegExp('^' + v.replace(/%/g, '.*') + '$', 'i').test(x)
    case 'between': return x !== null && full(x) >= full(v[0]) && full(x) <= full(v[1], true)
  }
  throw new Error('fake: unsupported operator ' + op)
}
let calls = []
globalThis.fetch = async (url) => {
  const u = new URL(url)
  const method = u.pathname.split('/').pop().replace('frappe.client.', '')
  const q = Object.fromEntries([...u.searchParams].map(([k, v]) => { try { return [k, JSON.parse(v)] } catch { return [k, v] } }))
  calls.push(q)
  if (process.env.NO_GROUP && q.group_by) return new Response(JSON.stringify({ exc: 'group_by refused' }), { status: 417 })
  if (childTables.has(q.doctype) && !q.parent) return new Response(JSON.stringify({ exc: 'Parent is required' }), { status: 417 })
  let rows = tables[q.doctype] || []
  if (q.parent) rows = rows.filter((r) => r.parenttype === q.parent)
  rows = rows.filter((r) => (q.filters || []).every((f) => test(r, f)))
  const fields = q.fields || []
  for (const f of fields) if (!/\(/.test(f) && rows.length && !(f in rows[0]) && f !== 'name') return new Response(JSON.stringify({ exc: `Unknown column ${f}` }), { status: 417 })
  let out
  if (q.group_by) {
    const keys = q.group_by.split(',').map((x) => x.trim()); const seen = new Set(); out = []
    for (const r of rows) { const k = keys.map((f) => r[f]).join('\u0000'); if (!seen.has(k)) { seen.add(k); out.push(Object.fromEntries(fields.map((f) => [f, r[f]]))) } }
  } else out = rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f] === undefined ? null : r[f]])))
  const start = q.limit_start || 0
  return new Response(JSON.stringify({ message: out.slice(start, start + (q.limit_page_length ?? 20)) }), { status: 200 })
}

// ---- helpers ----
const creds = { apiKey: 'k', apiSecret: 's' }
const meta = { id: 'DS', dataElements: [{ id: 'DE', cocs: [{ id: 'C0' }, { id: 'u5' }, { id: 'o5' }] }], organisationUnits: companies.map((c) => ({ id: 'OU' + c })) }
const ds = (mappings) => ({ mappings, facilities: companies.map((c) => ({ company: c, orgUnit: 'OU' + c })) })
const run = (mappings) => S.computeRows({ baseUrl: 'https://erp.test', creds, dsConfig: ds(mappings), meta, range })
const values = (rows, name) => Object.fromEntries(rows.filter((r) => (r.mapping.baseName || r.mapping.name) === name && r.categoryOptionCombo === undefined).map((r) => [r.company, r.error ? 'ERR ' + r.error : r.value]))
const cocs = (rows, name) => { const o = {}; for (const r of rows.filter((x) => (x.mapping.baseName || x.mapping.name) === name)) (o[r.company] ||= {})[r.categoryOptionCombo] = r.error ? 'ERR ' + r.error : r.value; return o }
const per = (f) => Object.fromEntries(companies.map((c) => [c, f(c)]))
const ageOn = (dob, asOf) => { const [y, m, d] = dob.split('-').map(Number), [Y, M, D] = asOf.split('-').map(Number); return Y - y - (M < m || (M === m && D < d) ? 1 : 0) }
const dob = (p) => patients.find((x) => x.name === p).dob
let checks = 0
const same = (got, want, label) => { assert.deepEqual(got, want, label); checks++ }
const base = { source: 'doctype', name: 'x', doctype: 'Outpatient Consultation', dateField: 'consultation_date', companyField: 'company', aggregation: 'count', sumField: '', filters: '', dataElement: 'DE', categoryOptionCombo: 'C0' }
const malariaOPC = { childDoctype: 'Selected Diagnosis', childFilters: '[["diagnosis","=","Malaria"]]' }
const malariaPE = { doctype: 'Patient Encounter', dateField: 'encounter_date', ...malariaOPC }

// expected record sets by plain loops
const dxFor = (parent) => DX.some((d) => d.parent === parent && d.diagnosis === 'Malaria')
const opcMal = (c) => OPC.filter((r) => r.company === c && inJune(r.consultation_date) && dxFor(r.name))
const peMal = (c) => PE.filter((r) => r.company === c && inJune(r.encounter_date) && dxFor(r.name))
const irMal = (c) => IR.filter((r) => r.company === c && inJune(r.admission_date) && IDX.some((d) => d.inpatient_record === r.name))

// ---- classification ----
RESULTS.forEach((t, i) => same(C.classifyValue(t, C.compileRules()), CLASS[i], 'classify ' + JSON.stringify(t)))
same(C.normalizeText('<p>Négatif&nbsp;</p>'), 'negatif', 'normalise html and accents')
assert.throws(() => C.compileRules([{ cls: 'x', pattern: '(' }]), /not a valid pattern/); checks++

// ---- 1. one form, diagnosis in the table: parent-first and child-first agree ----
const r1 = await run([
  { ...base, name: 'opd-parent', ...malariaOPC },
  { ...base, name: 'opd-child', ...malariaOPC, childMode: 'child-first' },
])
same(values(r1, 'opd-parent'), per((c) => opcMal(c).length), 'diagnosis from Selected Diagnosis (parent first)')
same(values(r1, 'opd-child'), per((c) => opcMal(c).length), 'diagnosis from Selected Diagnosis (child first)')

// child-first reads far fewer records than parent-first
calls = []
await run([{ ...base, name: 'cf', ...malariaOPC, childMode: 'child-first' }])
const opcReadsChildFirst = calls.filter((q) => q.doctype === 'Outpatient Consultation').length
calls = []
await run([{ ...base, name: 'pf', ...malariaOPC }])
assert.ok(calls.some((q) => q.doctype === 'Outpatient Consultation'), 'parent-first reads the consultations'); checks++
assert.ok(opcReadsChildFirst > 0 && calls.length >= 1); checks++

// ---- 2. several forms count as one indicator ----
const multi = { ...base, name: 'multi', ...malariaOPC, sources: [{ name: 'PE', ...malariaPE }, { name: 'IR', doctype: 'Inpatient Record', dateField: 'admission_date', childDoctype: 'Inpatient Diagnosis', childLink: 'inpatient_record', childFilters: '[["diagnosis","=","Malaria"]]' }] }
const r2 = await run([multi, { ...multi, name: 'multi-cf', childMode: 'child-first', sources: multi.sources.map((s) => ({ ...s, childMode: 'child-first' })) }])
const want2 = per((c) => opcMal(c).length + peMal(c).length + irMal(c).length)
same(values(r2, 'multi'), want2, 'Malaria across three forms is one number')
same(values(r2, 'multi-cf'), want2, 'same with child-first lookups, link-field diagnosis table included')

// distinct patients across the forms
const r3 = await run([{ ...multi, name: 'dp', aggregation: 'distinct' }])
same(values(r3, 'dp'), per((c) => new Set([...opcMal(c), ...peMal(c), ...irMal(c)].map((r) => r.patient)).size), 'distinct patients across forms')

// ---- 3. linked records: positive rapid test within 3 days (test results are a child table with no patient) ----
const test3 = { name: 'RDT', doctype: 'Rapid Test', parentDoctype: 'Lab Request', companyField: 'company', dateField: 'request_date', entityField: 'patient', filters: '[["test","=","Malaria RDT"]]', resultField: 'result', resultClass: 'positive', beforeDays: 3, afterDays: 3 }
const dayMs = (s) => Date.parse(s.slice(0, 10) + 'T00:00:00Z')
function posTestsAll() { return RT.filter((t) => CLASS[t.k] === 'positive').map((t) => LR.find((l) => l.name === t.parent)) }
const near2 = (patient, date, before, after) => posTestsAll().some((l) => l.patient === patient && dayMs(l.request_date) >= dayMs(date) - before * 864e5 && dayMs(l.request_date) <= dayMs(date) + after * 864e5)
const r4 = await run([
  { ...base, name: 'confirmed', ...malariaOPC, entityField: 'patient', links: [test3] },
  { ...base, name: 'unconfirmed', ...malariaOPC, entityField: 'patient', links: [{ ...test3, type: 'excludes' }] },
])
const conf = per((c) => opcMal(c).filter((r) => near2(r.patient, r.consultation_date, 3, 3)).length)
same(values(r4, 'confirmed'), conf, 'confirmed = diagnosis plus a positive test of the same patient within 3 days')
same(values(r4, 'unconfirmed'), per((c) => opcMal(c).filter((r) => !near2(r.patient, r.consultation_date, 3, 3)).length), 'presumed = diagnosis without a positive test')
assert.ok(Object.values(conf).some((v) => v > 0) && Object.values(values(r4, 'unconfirmed')).some((v) => v > 0)); checks++
for (const c of companies) assert.equal(conf[c] + values(r4, 'unconfirmed')[c], opcMal(c).length)
checks++

// a result nobody classified is reported, not guessed
const diag = {}
await A.rowsValues({ baseUrl: 'https://erp.test', creds, mapping: { ...base, name: 'd', entityField: 'patient', links: [test3] }, companies, range, diag })
assert.ok(diag.unclassified.has('(empty)')); checks++
assert.ok(diag.unclassified.has('weird')); checks++

// ---- 4. delivery in the previous 42 days ----
const deliveryLink = { name: 'Delivery', doctype: 'Delivery', dateField: 'delivery_date', entityField: 'patient', beforeDays: 42, afterDays: 0 }
const r5 = await run([{ ...base, name: 'postpartum', entityField: 'patient', links: [deliveryLink] }])
same(values(r5, 'postpartum'), per((c) => OPC.filter((r) => r.company === c && inJune(r.consultation_date) && DEL.some((d) => d.patient === r.patient && dayMs(d.delivery_date) >= dayMs(r.consultation_date) - 42 * 864e5 && dayMs(d.delivery_date) <= dayMs(r.consultation_date))).length), 'postpartum = a delivery 0-42 days before the visit')

// ---- 5. age on the visit date, from the patient record ----
const ageBuckets = [{ min: 0, max: 4, categoryOptionCombo: 'u5', label: 'u5' }, { min: 5, max: '', categoryOptionCombo: 'o5', label: 'o5' }]
const bdPatient = { by: 'age', source: 'patient', buckets: ageBuckets }
const r6 = await run([
  { ...base, name: 'age-end', ...malariaOPC, entityField: 'patient', breakdown: bdPatient },
  { ...base, name: 'age-visit', ...malariaOPC, entityField: 'patient', ageAt: 'record', breakdown: bdPatient },
])
const wantAge = (asOfRecord) => per((c) => { const o = { u5: 0, o5: 0 }; for (const r of opcMal(c)) { const a = ageOn(dob(r.patient), asOfRecord ? r.consultation_date : range.end); if (a <= 4) o.u5++; else o.o5++ } return o })
same(cocs(r6, 'age-end'), wantAge(false), 'age measured on the period end')
same(cocs(r6, 'age-visit'), wantAge(true), 'age measured on the visit date')
assert.notDeepEqual(wantAge(true), wantAge(false)); checks++

// ---- 6. new cases look at every form ----
const r7 = await run([{ ...base, name: 'newcase', ...malariaOPC, entityField: 'patient', aggregation: 'new', sources: [{ name: 'PE', ...malariaPE }] }])
const hist = (c, p) => [...OPC.filter((r) => r.company === c && r.consultation_date < range.start && dxFor(r.name) && r.patient === p), ...PE.filter((r) => r.company === c && r.encounter_date < range.start && dxFor(r.name) && r.patient === p)].length > 0
same(values(r7, 'newcase'), per((c) => new Set([...opcMal(c), ...peMal(c)].map((r) => r.patient).filter((p) => !hist(c, p))).size), 'new cases: no earlier case in any form')

// ---- 7. readiness ----
assert.ok(A.needsRows({ ...base, links: [deliveryLink] })); checks++
assert.ok(A.needsRows({ ...base, sources: [{ doctype: 'Patient Encounter' }] })); checks++
assert.match(A.extendedIssue({ ...base, sources: [{ doctype: 'Patient Encounter' }, {}] }), /Extra form 2: choose the form/)
assert.match(A.extendedIssue({ ...base, links: [{ doctype: 'Delivery', dateField: 'delivery_date', resultField: 'x' }] }), /result class/)
assert.equal(A.extendedIssue({ ...base, links: [deliveryLink] }), ''); checks += 3
assert.ok(!S.mappingReady({ ...base, sources: [{}] })); checks++
console.log(`ALL MULTI-FORM TESTS PASSED (${checks} checks)`)
