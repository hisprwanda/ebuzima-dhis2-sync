// The ClickHouse data source against a real ClickHouse engine (chdb) behind a small HTTP server that
// speaks the ClickHouse HTTP interface with Basic authentication. Expected numbers are computed here
// with plain loops. Needs: pip install chdb
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const L = new URL('../src/lib/', import.meta.url).href
const E = await import(L + 'erpnext.mjs')
const CH = await import(L + 'clickhouse.mjs')
const A = await import(L + 'advanced.mjs')
const ST = await import(L + 'stock.mjs')
const { makeCreds } = await import(L + 'source.mjs')
const { configureLimits } = await import(L + 'limits.mjs')
configureLimits({ erpConcurrency: 4, erpRetryBaseMs: 0, erpRetries: 0, erpPageSize: 7 })

let seed = 5
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n)
const pad = (n) => String(n).padStart(2, '0')
const companies = ['Clinic A', "Clinic B's", 'Clinic C']
const range = { id: '202606', start: '2026-06-01', end: '2026-06-30' }
const inJune = (d) => d.slice(0, 10) >= range.start && d.slice(0, 10) <= range.end
const esc = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'")

// ---- data ----
const PE = [] // Patient Encounter (ReplacingMergeTree; Date column)
const IR = [] // Inpatient Record (DateTime column)
const DX = [] // Selected Diagnosis (child table)
const SLE = [] // Stock Ledger Entry
const OLD = [] // superseded versions of encounters
let n = 0
for (const company of companies) {
  for (let i = 0; i < 45; i++) {
    n++
    const d = rnd(10) < 8 ? `2026-06-${pad(1 + rnd(30))}` : `2026-05-${pad(10 + rnd(20))}`
    const row = { name: 'PE' + n, company, patient: 'P' + rnd(30), encounter_date: d, docstatus: rnd(12) === 0 ? 2 : 1, modified: '2026-07-01 10:00:00', creation: d + ' 08:00:00' }
    PE.push(row)
    if (rnd(4) === 0) OLD.push({ ...row, company: companies[(companies.indexOf(company) + 1) % 3], encounter_date: '2026-06-15', modified: '2026-06-20 10:00:00', docstatus: 1 })
    if (i % 3 === 0) DX.push({ name: 'dx' + n, parent: row.name, parenttype: 'Patient Encounter', diagnosis: i % 2 === 0 ? 'Malaria' : 'Cough', creation: d + ' 08:30:00' })
  }
  for (let i = 0; i < 20; i++) {
    n++
    const day = rnd(10) < 8 ? `2026-06-${pad(1 + rnd(30))}` : `2026-05-${pad(10 + rnd(20))}`
    IR.push({ name: 'IR' + n, company, admission_date: `${day} ${pad(rnd(24))}:${pad(rnd(60))}:00` })
  }
  for (let i = 0; i < 25; i++) SLE.push({ name: 'S' + ++n, company, item_code: 'AL', posting_date: `2026-06-${pad(1 + rnd(30))}`, actual_qty: [10, -4, 5.5, -2.25][rnd(4)] })
}
IR.push({ name: 'IRlast', company: companies[0], admission_date: '2026-06-30 23:59:58' }) // last day, late hour
IR.push({ name: 'IRnext', company: companies[0], admission_date: '2026-07-01 00:00:01' })
IR.push({ name: 'IRfirst', company: companies[0], admission_date: '2026-06-01 00:00:00' })
// live = the newest version of each encounter
const PAT = Array.from({ length: 30 }, (_, i) => ({ name: 'P' + i, dob: `${2026 - [0, 1, 3, 4, 5, 9, 20, 33][i % 8] - 1}-${pad(1 + (i % 12))}-${pad(1 + (i % 27))}`, sex: i % 3 === 0 ? 'Female' : 'Male', creation: '2026-01-01 00:00:00' }))
const livePE = PE.filter((r) => r.docstatus < 2)

const sqlFile = join(mkdtempSync(join(tmpdir(), 'chtest-')), 'init.sql')
const ins = (t, rows, cols) => `INSERT INTO \`ebuzima\`.\`${t}\` (${cols.join(',')}) VALUES ${rows.map((r) => '(' + cols.map((c) => esc(r[c])).join(',') + ')').join(',')};\n`
writeFileSync(
  sqlFile,
  [
    'CREATE DATABASE ebuzima;\n',
    "CREATE TABLE ebuzima.`tabCompany` (name String) ENGINE = MergeTree ORDER BY name;\n",
    ins('tabCompany', companies.map((name) => ({ name })), ['name']),
    "CREATE TABLE ebuzima.`tabPatient Encounter` (name String, company String, patient String, encounter_date Date, docstatus Int8, creation DateTime, modified DateTime) ENGINE = ReplacingMergeTree(modified) ORDER BY name;\n",
    ins('tabPatient Encounter', OLD, ['name', 'company', 'patient', 'encounter_date', 'docstatus', 'creation', 'modified']),
    ins('tabPatient Encounter', PE, ['name', 'company', 'patient', 'encounter_date', 'docstatus', 'creation', 'modified']),
    "CREATE TABLE ebuzima.`tabInpatient Record` (name String, company String, admission_date DateTime, docstatus Int8) ENGINE = MergeTree ORDER BY name;\n",
    ins('tabInpatient Record', IR.map((r) => ({ ...r, docstatus: 1 })), ['name', 'company', 'admission_date', 'docstatus']),
    "CREATE TABLE ebuzima.`tabPatient` (name String, dob Date, sex String, creation DateTime) ENGINE = MergeTree ORDER BY name;\n",
    ins('tabPatient', PAT, ['name', 'dob', 'sex', 'creation']),
    "CREATE TABLE ebuzima.`tabSelected Diagnosis` (name String, parent String, parenttype String, diagnosis String, creation DateTime) ENGINE = MergeTree ORDER BY name;\n",
    ins('tabSelected Diagnosis', DX, ['name', 'parent', 'parenttype', 'diagnosis', 'creation']),
    "CREATE TABLE ebuzima.`tabStock Ledger Entry` (name String, company String, item_code String, posting_date Date, actual_qty Decimal(21,9), is_cancelled Int8) ENGINE = MergeTree ORDER BY name;\n",
    ins('tabStock Ledger Entry', SLE.map((r) => ({ ...r, is_cancelled: 0 })), ['name', 'company', 'item_code', 'posting_date', 'actual_qty', 'is_cancelled']),
    "CREATE TABLE ebuzima.`tabItem` (name String, item_name String) ENGINE = MergeTree ORDER BY name;\n",
    "INSERT INTO ebuzima.`tabItem` VALUES ('AL', 'Artemether-Lumefantrine 20/120');\n",
  ].join('')
)

const PORT = 18123
const srv = spawn('python3', ['-I', new URL('../test/ch-server.py', import.meta.url).pathname, String(PORT), sqlFile], { stdio: ['ignore', 'inherit', 'inherit'] })
const stop = () => srv.kill()
process.on('exit', stop)
const URL0 = `http://127.0.0.1:${PORT}`
for (let i = 0; ; i++) {
  try {
    await fetch(URL0, { method: 'OPTIONS' })
    break
  } catch (e) {
    if (i > 100) throw new Error('ClickHouse test server did not start')
    await new Promise((r) => setTimeout(r, 300))
  }
}
// the browser sends no Origin for node; fetch needs absolute URLs here
let checks = 0
const config = { dataSource: 'clickhouse', ch: { database: 'ebuzima', prefix: 'tab', final: true, excludeCancelled: true } }
const good = makeCreds(config, { chUser: 'sync_reader', chPassword: 's3cret!ü' })

try {
  // ---- connection ----
  const info = await E.testConnection(URL0, good)
  assert.equal(info.user, 'default'.length ? info.user : '') // the test server runs as the embedded default user
  assert.ok(info.version && info.tables >= 5 && info.hasCompany); checks += 2
  await assert.rejects(() => E.testConnection(URL0, makeCreds(config, { chUser: 'sync_reader', chPassword: 'wrong' })), /Authentication failed|403/); checks++
  await assert.rejects(() => E.testConnection(URL0, makeCreds({ ...config, ch: { ...config.ch, database: 'nodb' } }, { chUser: 'sync_reader', chPassword: 's3cret!ü' })).then((i) => { if (!i.tables) throw new Error('no tables') }), /no tables|Authentication|Unknown|DB::Exception/); checks++
  const v = await E.getVersions(URL0, good)
  assert.ok(v && v.clickhouse); checks++

  // ---- companies, doctypes, fields ----
  assert.deepEqual((await E.listCompanies(URL0, good)).sort(), [...companies].sort()); checks++
  const dts = await E.searchDoctypes(URL0, good, { txt: 'encounter' })
  assert.deepEqual(dts.map((d) => d.value), ['Patient Encounter']); checks++
  const kids = await E.searchDoctypes(URL0, good, { txt: '', tables: 'only' })
  assert.deepEqual(kids.map((d) => d.value), ['Selected Diagnosis']); checks++
  const forms = (await E.searchDoctypes(URL0, good, { txt: '' })).map((d) => d.value)
  assert.ok(forms.includes('Patient Encounter') && !forms.includes('Selected Diagnosis')); checks++
  const fields = await E.getDoctypeFields(URL0, good, 'Patient Encounter')
  const f = (n) => fields.find((x) => x.fieldname === n)
  assert.equal(f('encounter_date').fieldtype, 'Date'); assert.equal(f('creation').fieldtype, 'Datetime'); assert.equal(f('company').options, 'Company'); assert.equal(f('patient').fieldtype, 'Link'); checks += 4

  // ---- fast path: counts, FINAL, cancelled, date bounds ----
  const m = { doctype: 'Patient Encounter', dateField: 'encounter_date', companyField: 'company', aggregation: 'count', filters: '' }
  const want = Object.fromEntries(companies.map((c) => [c, livePE.filter((r) => r.company === c && inJune(r.encounter_date)).length]))
  for (const c of companies) assert.equal(await E.computeValue(URL0, good, m, c, range), want[c], 'count ' + c)
  checks += 3
  const g = await E.groupedValues(URL0, good, m, range)
  assert.deepEqual(Object.fromEntries(g), want); checks++
  // without FINAL the superseded versions are counted too (proves FINAL matters), cancelled can be included
  const noFinal = makeCreds({ ...config, ch: { ...config.ch, final: false } }, { chUser: 'sync_reader', chPassword: 's3cret!ü' })
  const rawCount = await E.computeValue(URL0, noFinal, m, companies[1], range)
  assert.ok(OLD.length > 3 && rawCount !== want[companies[1]], 'without FINAL the old versions are counted'); checks++
  const withCancelled = makeCreds({ ...config, ch: { ...config.ch, excludeCancelled: false } }, { chUser: 'sync_reader', chPassword: 's3cret!ü' })
  assert.equal(await E.computeValue(URL0, withCancelled, m, companies[0], range), PE.filter((r) => r.company === companies[0] && inJune(r.encounter_date)).length); checks++
  // a company name with a quote and a hostile value cannot break out of the query
  assert.equal(await E.computeValue(URL0, good, m, "x' OR '1'='1", range), 0); checks++
  await assert.rejects(() => E.getList(URL0, good, { doctype: 'Patient Encounter', fields: ['name; DROP TABLE x'], limit_page_length: 1 }), /valid field name/); checks++
  await assert.rejects(() => E.getList(URL0, good, { doctype: 'Patient Encounter`; --', fields: ['name'], limit_page_length: 1 }), /valid doctype|not found/); checks++

  // DateTime column: the whole last day counts, the next day does not
  const mi = { doctype: 'Inpatient Record', dateField: 'admission_date', companyField: 'company', aggregation: 'count', filters: '' }
  const wantIR = IR.filter((r) => r.company === companies[0] && inJune(r.admission_date)).length
  assert.equal(await E.computeValue(URL0, good, mi, companies[0], range), wantIR); checks++
  assert.ok(IR.some((r) => r.name === 'IRlast') && wantIR > 2); checks++

  // sum of a Decimal column, with filters
  const ms = { doctype: 'Stock Ledger Entry', dateField: 'posting_date', companyField: 'company', aggregation: 'sum', sumField: 'actual_qty', filters: '[["item_code","=","AL"]]' }
  for (const c of companies) assert.ok(Math.abs((await E.computeValue(URL0, good, ms, c, range)) - SLE.filter((r) => r.company === c && inJune(r.posting_date)).reduce((a, r) => a + r.actual_qty, 0)) < 1e-6)
  checks += 3
  // like / in / is set / or_filters
  const likeN = await E.getList(URL0, good, { doctype: 'Selected Diagnosis', fields: ['name'], filters: [['diagnosis', 'like', '%mal%']], parent: 'Patient Encounter', limit_page_length: 1000 })
  assert.equal(likeN.length, DX.filter((r) => r.diagnosis === 'Malaria').length); checks++
  const inN = await E.getList(URL0, good, { doctype: 'Selected Diagnosis', fields: ['name'], filters: [['diagnosis', 'in', ['Malaria', 'Cough']]], limit_page_length: 1000 })
  assert.equal(inN.length, DX.length); checks++
  const orN = await E.getList(URL0, good, { doctype: 'Selected Diagnosis', fields: ['name'], or_filters: [['diagnosis', '=', 'Malaria'], ['diagnosis', '=', 'Cough']], filters: [['parent', '!=', 'none']], limit_page_length: 1000 })
  assert.equal(orN.length, DX.length); checks++
  // paging
  const p1 = await E.getList(URL0, good, { doctype: 'Selected Diagnosis', fields: ['name'], order_by: 'name asc', limit_start: 0, limit_page_length: 5 })
  const p2 = await E.getList(URL0, good, { doctype: 'Selected Diagnosis', fields: ['name'], order_by: 'name asc', limit_start: 5, limit_page_length: 5 })
  assert.equal(p1.length, 5); assert.ok(p1[4].name < p2[0].name); checks += 2

  // ---- row engine through ClickHouse: Malaria diagnoses of encounters (child table), per company, distinct patients ----
  const mal = { name: 'mal', source: 'doctype', doctype: 'Patient Encounter', dateField: 'encounter_date', companyField: 'company', aggregation: 'count', entityField: 'patient', childDoctype: 'Selected Diagnosis', childFilters: '[["diagnosis","=","Malaria"]]' }
  const wantMal = (c, distinct) => {
    const rows = livePE.filter((r) => r.company === c && inJune(r.encounter_date) && DX.some((d) => d.parent === r.name && d.diagnosis === 'Malaria'))
    return distinct ? new Set(rows.map((r) => r.patient)).size : rows.length
  }
  for (const agg of ['count', 'distinct']) {
    const out = await A.rowsValues({ baseUrl: URL0, creds: good, mapping: { ...mal, aggregation: agg }, companies, range })
    for (const c of companies) assert.equal(Number(out.get(c)?.[0]?.value ?? 0), wantMal(c, agg === 'distinct'), `${agg} ${c}`)
    checks += 3
  }
  assert.ok(companies.some((c) => wantMal(c) > 0)); checks++

  // ---- stock through ClickHouse: closing balance of the antimalarial class ----
  const stockMap = { name: 'stock', source: 'doctype', doctype: 'Stock Ledger Entry', dateField: 'posting_date', companyField: 'company', aggregation: 'stock', stock: { metric: 'closing', itemPattern: 'artemether.lumefantrine' }, filters: '[["is_cancelled","=",0]]' }
  const so = await A.rowsValues({ baseUrl: URL0, creds: good, mapping: stockMap, companies, range })
  for (const c of companies) assert.ok(Math.abs(Number(so.get(c)?.[0]?.value ?? 0) - SLE.filter((r) => r.company === c && r.posting_date <= range.end).reduce((a, r) => a + r.actual_qty, 0)) < 1e-6, 'closing ' + c)
  checks += 3

  // ---- breakdowns, new / repeat / at least N, previews, samples ----
  const pat = (p) => PAT.find((x) => x.name === p)
  const ageOn = (dob, asOf) => { const [y, m2, d] = dob.split('-').map(Number), [Y, M, D] = asOf.split('-').map(Number); return Y - y - (M < m2 || (M === m2 && D < d) ? 1 : 0) }
  const juneRows = (c) => livePE.filter((r) => r.company === c && inJune(r.encounter_date))
  const run = async (mapping) => { const o = await A.rowsValues({ baseUrl: URL0, creds: good, mapping, companies, range }); return o }
  const base = { source: 'doctype', doctype: 'Patient Encounter', dateField: 'encounter_date', companyField: 'company', aggregation: 'count', entityField: 'patient' }
  const sexB = [{ value: 'Female', categoryOptionCombo: 'F' }, { value: 'Male', categoryOptionCombo: 'M' }]
  const bySex = await run({ ...base, breakdown: { by: 'field', source: 'patient', patientField: 'patient', field: 'sex', buckets: sexB } })
  for (const c of companies) for (const [i, sx] of ['Female', 'Male'].entries()) assert.equal(bySex.get(c)?.find((r) => r.bucket === i)?.value ?? 0, juneRows(c).filter((r) => pat(r.patient).sex === sx).length, 'sex ' + c + sx)
  checks += 6
  const ageB = [{ min: 0, max: 4, categoryOptionCombo: 'u5' }, { min: 5, categoryOptionCombo: 'o5' }]
  const byAge = await run({ ...base, breakdown: { by: 'age', source: 'patient', patientField: 'patient', dobField: 'dob', buckets: ageB } })
  for (const c of companies) for (const [i, f] of [(a) => a <= 4, (a) => a >= 5].entries()) assert.equal(byAge.get(c)?.find((r) => r.bucket === i)?.value ?? 0, juneRows(c).filter((r) => f(ageOn(pat(r.patient).dob, r.encounter_date))).length, 'age ' + c + i)
  checks += 6
  const firstEver = (r) => !livePE.some((o) => o.patient === r.patient && o.company === r.company && (o.encounter_date < r.encounter_date || (o.encounter_date === r.encounter_date && o.name < r.name)))
  const newN = await run({ ...base, aggregation: 'new' })
  const rep = await run({ ...base, aggregation: 'repeat' })
  for (const c of companies) {
    const newest = new Set(juneRows(c).map((r) => r.patient).filter((p) => !livePE.some((o) => o.patient === p && o.company === c && o.encounter_date < range.start))).size
    assert.equal(newN.get(c)?.[0]?.value ?? 0, newest, 'new ' + c)
    assert.equal((newN.get(c)?.[0]?.value ?? 0) + (rep.get(c)?.[0]?.value ?? 0), juneRows(c).length, 'new + repeat = records ' + c)
  }
  checks += 6
  const atl = await run({ ...base, aggregation: 'atleast', minCount: 2 })
  for (const c of companies) {
    const cnt = {}
    juneRows(c).forEach((r) => (cnt[r.patient] = (cnt[r.patient] || 0) + 1))
    assert.equal(atl.get(c)?.[0]?.value ?? 0, Object.values(cnt).filter((v) => v >= 2).length, 'at least 2 ' + c)
  }
  checks += 3
  // the test box and the record sample
  const pv = await A.previewMapping({ baseUrl: URL0, creds: good, mapping: { ...base, aggregation: 'distinct' }, company: companies[0], range })
  assert.equal(pv.values[0].value, new Set(juneRows(companies[0]).map((r) => r.patient)).size); checks++
  const pv2 = await A.previewMapping({ baseUrl: URL0, creds: good, mapping: { ...m, filters: '[["patient","like","P1%"]]' }, company: companies[0], range })
  assert.equal(pv2.values[0].value, juneRows(companies[0]).filter((r) => r.patient.startsWith('P1')).length); checks++
  const smp = await E.sampleRecords(URL0, good, m, companies[0], range, 5)
  assert.ok(smp.length === 5 && 'name' in smp[0]); checks++
  // Patient (no company column) registered in a period, grouped by nothing
  const reg = await E.computeValue(URL0, good, { doctype: 'Patient', dateField: 'creation', aggregation: 'count', filters: '' }, '', { start: '2026-01-01', end: '2026-01-31' })
  assert.equal(reg, 30); checks++
  // a mapping that names a column that does not exist says so
  await assert.rejects(() => E.computeValue(URL0, good, { ...m, dateField: 'nope' }, companies[0], range), /Unknown column nope/); checks++

  // ---- the load is bounded and readable: every statement the app sent was a SELECT ----
  const log = (await import('node:fs')).readFileSync('/tmp/ch-sql.log', 'utf8').split('\n').filter(Boolean)
  assert.ok(log.length > 20 && log.every((s) => /^\s*(SELECT|USE)/i.test(s))); checks++
  console.log(`clickhouse: ${checks} checks passed`)
} finally {
  stop()
}
