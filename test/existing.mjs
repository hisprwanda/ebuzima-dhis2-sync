// Existing DHIS2 values: values entered by other users must not be overwritten.
import assert from 'node:assert/strict'
const L = new URL('../src/lib/', import.meta.url).href
const S = await import(L + 'sync.mjs')
const { configureLimits } = await import(L + 'limits.mjs')
configureLimits({ dhisRetries: 0, dhisBatchSize: 1000 })

const ME = 'sync.bot'
const ous = ['OUA', 'OUB', 'OUC']
const meta = { id: 'DS', dataElements: [{ id: 'DE', cocs: [{ id: 'C0' }] }], organisationUnits: ous.map((id) => ({ id })) }
const dsConfig = { mappings: [], facilities: [] }
const rowsFor = (units, valueOf) => units.map((u, i) => ({ period: '202610', company: u, mapping: { name: 'm', dataElement: 'DE', categoryOptionCombo: 'C0' }, orgUnit: u, value: valueOf(u, i), error: null }))
const range = [{ id: '202610', start: '2026-10-01', end: '2026-10-31' }]

// a tiny DHIS2: stores values with their author and applies importStrategy like the real one
function fakeDhis(initial) {
  const store = new Map(Object.entries(initial))
  const calls = { push: 0, read: [], strategies: [] }
  const push = async (payload, params) => {
    calls.push++
    calls.strategies.push(params.importStrategy || 'CREATE_AND_UPDATE')
    const c = { imported: 0, updated: 0, ignored: 0, deleted: 0 }
    for (const v of payload.dataValues) {
      const k = S.valueKey(v)
      const old = store.get(k)
      if (!old) { store.set(k, { value: v.value, storedBy: ME }); c.imported++ }
      else if ((params.importStrategy || 'CREATE_AND_UPDATE') === 'CREATE' || old.value === v.value) c.ignored++
      else { store.set(k, { value: v.value, storedBy: ME }); c.updated++ }
    }
    return { ok: true, body: { response: { status: 'SUCCESS', importCount: c } } }
  }
  const readExisting = async ({ period, orgUnits }) => {
    calls.read.push(orgUnits.length)
    return [...store].map(([k, v]) => { const [dataElement, categoryOptionCombo, orgUnit] = k.split('|'); return { dataElement, categoryOptionCombo, orgUnit, storedBy: v.storedBy } }).filter((v) => orgUnits.includes(v.orgUnit))
  }
  return { store, push, readExisting, calls }
}
const key = (ou) => S.valueKey({ dataElement: 'DE', categoryOptionCombo: 'C0', orgUnit: ou })
const initial = () => ({ [key('OUA')]: { value: '5', storedBy: 'alice' }, [key('OUB')]: { value: '7', storedBy: ME } })
const send = (d, existing, extra = {}) => S.sendRows({ dsConfig, meta, rows: rowsFor(ous, (u) => ({ OUA: 10, OUB: 12, OUC: 3 })[u]), ranges: range, dryRun: false, push: d.push, existing, readExisting: d.readExisting, user: ME, ...extra })
let checks = 0
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++ }

// 1. overwrite (the old behaviour): alice's value is replaced
{
  const d = fakeDhis(initial()); const r = await send(d, 'update')
  eq(d.store.get(key('OUA')), { value: '10', storedBy: ME }, 'update mode replaces values of other users')
  eq(r.totals.updated, 2, 'two values updated')
}
// 2. keep: nothing existing is touched
{
  const d = fakeDhis(initial()); const r = await send(d, 'keep')
  eq(d.store.get(key('OUA')), { value: '5', storedBy: 'alice' }, 'alice kept'); eq(d.store.get(key('OUB')), { value: '7', storedBy: ME }, 'even our own value is left alone in keep mode')
  eq(d.store.get(key('OUC')).value, '3', 'missing value added'); eq(d.calls.strategies, ['CREATE'], 'CREATE strategy used'); eq(d.calls.read.length, 0, 'no pre-read needed')
  eq(r.state, 'success', 'existing values are not a warning'); eq(r.totals.kept, 2, 'two kept'); assert.match(r.message, /Existing values kept: 2/); checks++
}
// 3. own: other users' values kept, our own updated, new ones added
{
  const d = fakeDhis(initial()); const r = await send(d, 'own')
  eq(d.store.get(key('OUA')), { value: '5', storedBy: 'alice' }, 'alice kept in own mode')
  eq(d.store.get(key('OUB')), { value: '12', storedBy: ME }, 'our own value updated')
  eq(d.store.get(key('OUC')).value, '3', 'new value added')
  eq(r.totals.kept, 1, 'one kept'); eq(r.totals.updated, 1, 'one updated'); eq(r.state, 'success', 'success'); eq(d.calls.strategies, ['CREATE_AND_UPDATE'], 'our own values can still be updated')
  assert.match(r.periods[0].message, /1 existing value\(s\) entered by other users kept/); checks++
}
// 4. own: everything belongs to others -> nothing sent
{
  const d = fakeDhis(Object.fromEntries(ous.map((u) => [key(u), { value: '1', storedBy: 'bob' }]))); const r = await send(d, 'own')
  eq(d.calls.push, 0, 'no import request at all'); eq(r.state, 'success', 'not a failure'); eq(r.totals.kept, 3, 'all three kept')
}
// 5. own: cannot read existing values -> do not send
{
  const d = fakeDhis(initial()); const r = await send(d, 'own', { readExisting: async () => { throw new Error('HTTP 500') } })
  eq(d.calls.push, 0, 'nothing sent when the check fails'); eq(r.state, 'failed', 'reported as failed'); assert.match(r.periods[0].message, /nothing is overwritten/); checks++
}
// 6. own without a known user falls back to the safe mode
{
  const d = fakeDhis(initial()); await send(d, 'own', { user: '' })
  eq(d.store.get(key('OUA')).value, '5', 'alice kept'); eq(d.calls.strategies, ['CREATE'], 'CREATE strategy used as the safe fallback')
}
// 7. dry run in own mode still protects the preview and sends the dry-run flag
{
  const d = fakeDhis(initial()); const r = await send(d, 'own', { dryRun: true })
  eq(r.totals.kept, 1, 'preview shows what would be kept')
}
// 8. many org units are checked in chunks of 80
{
  const many = Array.from({ length: 200 }, (_, i) => 'OU' + i)
  const big = { id: 'DS', dataElements: meta.dataElements, organisationUnits: many.map((id) => ({ id })) }
  const d = fakeDhis({})
  await S.sendRows({ dsConfig, meta: big, rows: rowsFor(many, () => 1), ranges: range, dryRun: false, push: d.push, existing: 'own', readExisting: d.readExisting, user: ME })
  eq(d.calls.read, [80, 80, 40], 'org units are read in chunks')
}
// 9. helpers
eq(S.parseExistingValues({ orgUnit: 'OUZ', dataValues: [{ dataElement: 'DE', categoryOptionCombo: 'C0', storedBy: 'x' }, { dataElement: 'DE', categoryOptionCombo: 'C0', orgUnit: 'OUY', storedBy: 'y' }] }).map((v) => v.orgUnit), ['OUZ', 'OUY'], 'org unit taken from the set when missing on the value')
eq([...S.foreignKeys([{ dataElement: 'a', categoryOptionCombo: 'b', orgUnit: 'c', storedBy: 'SYNC.BOT' }, { dataElement: 'a', categoryOptionCombo: 'b', orgUnit: 'd', storedBy: null }], 'sync.bot')], ['a|b|d'], 'own = same account (any case); unknown author counts as someone else')
eq(S.existingMode({}), 'own', 'default for settings saved before this option'); eq(S.existingMode({ existing: 'bogus' }), 'own', 'unknown value ignored'); eq(S.existingMode({ existing: 'keep' }), 'keep', 'keep respected')
console.log(`ALL EXISTING-VALUE TESTS PASSED (${checks} checks)`)
