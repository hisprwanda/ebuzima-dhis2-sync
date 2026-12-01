import assert from 'node:assert/strict'
const L = new URL('../src/lib/', import.meta.url).href
const { parseCron, validateCron, cronMatches, nextRuns } = await import(L+'cron.mjs')
const { parseCsv, toCsv } = await import(L+'csv.mjs')
const { findBy, identifier } = await import(L+'match.mjs')
const P = await import(L+'periods.mjs')
const S = await import(L+'sync.mjs')
const { migrate } = await import(L+'store.mjs')

// cron
assert.equal(validateCron('0 2 1 * *'), null)
assert.ok(validateCron('0 2 1 *'))
assert.ok(validateCron('61 * * * *'))
assert.ok(validateCron('a * * * *'))
assert.ok(cronMatches('0 2 1 * *', new Date(2026,9,1,2,0)))
assert.ok(!cronMatches('0 2 1 * *', new Date(2026,9,2,2,0)))
assert.ok(cronMatches('*/15 * * * *', new Date(2026,9,1,2,45)))
assert.ok(cronMatches('0 3 * * 1', new Date(2026,9,26,3,0))) // Mon 26 Oct 2026
assert.ok(!cronMatches('0 3 * * 1', new Date(2026,9,27,3,0)))
assert.ok(cronMatches('0 3 * * 7', new Date(2026,9,25,3,0))) // Sunday as 7
const nr = nextRuns('0 2 1 1,4,7,10 *', new Date(2026,9,24,10,0), 3)
assert.deepEqual(nr.map(d=>d.toISOString().slice(0,7)), nr.map(d=>d.toISOString().slice(0,7)))
assert.deepEqual(nr.map(d=>[d.getFullYear(),d.getMonth()+1,d.getDate(),d.getHours()]), [[2027,1,1,2],[2027,4,1,2],[2027,7,1,2]])
const n2 = nextRuns('30 6 * * 1-5', new Date(2026,9,23,7,0), 2) // Fri 7:00 -> Mon, Tue
assert.deepEqual(n2.map(d=>[d.getDate(),d.getHours(),d.getMinutes()]), [[26,6,30],[27,6,30]])

// csv
const c = parseCsv('Company;Org Unit Code\n"Acme; Ltd";OU_1\n"Q ""x""";OU_2\n')
assert.deepEqual(c.headers, ['company','orgunitcode'])
assert.equal(c.rows[0].company, 'Acme; Ltd'); assert.equal(c.rows[1].company, 'Q "x"')
const rt = parseCsv(toCsv(['a','b'], [{a:'x,y',b:'[["s","=","C"]]'}]))
assert.equal(rt.rows[0].a, 'x,y'); assert.equal(rt.rows[0].b, '[["s","=","C"]]')

// match
const list=[{id:'A1',code:'c1',name:'One',displayName:'One'},{id:'B2',code:'c2',name:'Two',displayName:'Two'},{id:'C3',code:'c3',name:'Two',displayName:'Two'}]
assert.equal(findBy(list,' C1 ','CODE').item.id,'A1')
assert.ok(findBy(list,'Two','NAME').error.includes('2 items'))
assert.equal(findBy(list,'one','NAME').item.id,'A1')
assert.ok(findBy(list,'zz','UID').error)

// periods
assert.deepEqual(P.previousPeriod('Monthly', new Date(2026,0,15)), {year:2025,n:12})
assert.deepEqual(P.previousPeriod('Quarterly', new Date(2026,9,24)), {year:2026,n:3})
assert.deepEqual(P.previousPeriod('Yearly', new Date(2026,9,24)), {year:2025,n:1})
assert.equal(P.resolvePeriod('Monthly','previous',new Date(2026,9,24)).id,'202609')
assert.equal(P.resolvePeriod('Monthly','current',new Date(2026,9,24)).end,'2026-10-31')

// migrate
const m1 = migrate({baseUrl:'x',dataSetId:'DS1',mappings:[{a:1}],facilities:[]})
assert.equal(m1.datasets.length,1); assert.equal(m1.datasets[0].mappings.length,1); assert.equal(m1.datasets[0].schedule.cron,'0 2 1 * *')
assert.equal(migrate(null).datasets.length,0)

// buildPayload with schemes
const meta = S.normalizeDataSetMeta({id:'DS1',name:'DS',periodType:'Monthly',
  organisationUnits:[{id:'OU1',code:'OUC1',name:'Clinic'}],
  dataSetElements:[{dataElement:{id:'DE1',code:'DEC1',name:'OPD',displayName:'OPD',categoryCombo:{categoryOptionCombos:[{id:'CO1',code:'',name:'default'}]}}}]})
const ds = {idScheme:{orgUnit:'CODE',dataElement:'CODE',categoryOptionCombo:'NAME'}}
const rows=[{company:'C',orgUnit:'OU1',mapping:{dataElement:'DE1',categoryOptionCombo:'CO1',name:'x'},value:5,error:null}]
const b = S.buildPayload({dsConfig:ds,meta,rows,period:'202609'})
assert.deepEqual(b.payload.dataValues[0],{dataElement:'DEC1',categoryOptionCombo:'default',orgUnit:'OUC1',period:'202609',value:'5'})
assert.deepEqual(b.params,{orgUnitIdScheme:'CODE',dataElementIdScheme:'CODE',categoryOptionComboIdScheme:'NAME'})
const b2 = S.buildPayload({dsConfig:{idScheme:{orgUnit:'UID',dataElement:'UID',categoryOptionCombo:'CODE'}},meta,rows,period:'202609'})
assert.equal(b2.errors.length,1); assert.ok(b2.errors[0].includes('categoryOptionCombo'))
const sm = S.summarize({httpStatus:'OK',response:{status:'SUCCESS',importCount:{imported:1,updated:2,ignored:0,deleted:0},conflicts:[{object:'x',value:'bad'}]}})
assert.equal(sm.counts.updated,2); assert.equal(sm.conflicts[0],'x: bad')

// ---- daily periods & ranges ----
assert.ok(P.SUPPORTED_TYPES.includes('Daily'))
const dr = P.dateRangeToPeriods('2026-02-27','2026-03-02')
assert.deepEqual(dr.map(x=>x.id),['20260227','20260228','20260301','20260302'])
assert.equal(dr[1].start, dr[1].end)
assert.throws(()=>P.dateRangeToPeriods('2026-03-02','2026-02-27'))
assert.throws(()=>P.dateRangeToPeriods('2026-01-01','2027-01-05'))
assert.throws(()=>P.dateRangeToPeriods('', '2026-01-01'))
assert.throws(()=>P.dateRangeToPeriods('2026-13-01','2026-13-02'))
assert.equal(P.dateRangeToPeriods('2026-01-01','2026-12-31').length, 365)
const now = new Date(2026,9,24,11,0)
assert.deepEqual(P.resolvePeriods('Daily','previous',now,1).map(x=>x.id),['20261023'])
assert.deepEqual(P.resolvePeriods('Daily','previous',now,3).map(x=>x.id),['20261021','20261022','20261023'])
assert.deepEqual(P.resolvePeriods('Daily','current',now,2).map(x=>x.id),['20261023','20261024'])
assert.deepEqual(P.resolvePeriods('Daily','previous',new Date(2026,2,1,5,0),2).map(x=>x.id),['20260227','20260228'])
// relative periods now apply to every period type
assert.deepEqual(P.resolvePeriods('Monthly','previous',now,3).map(x=>x.id),['202607','202608','202609'])
assert.deepEqual(P.resolvePeriods('Monthly','previous',new Date(2026,1,10),3).map(x=>x.id),['202511','202512','202601'])
assert.deepEqual(P.resolvePeriods('Monthly','current',now,2).map(x=>x.id),['202609','202610'])
assert.deepEqual(P.resolvePeriods('Quarterly','previous',now,2).map(x=>x.id),['2026Q2','2026Q3'].slice(0,2).map((_,i)=>['2026Q2','2026Q3'][i]))
assert.deepEqual(P.resolvePeriods('Yearly','previous',now,2).map(x=>x.id),['2024','2025'])
assert.equal(P.resolvePeriods('Monthly','ytd',now).length,10)           // Jan..Oct
assert.equal(P.resolvePeriods('Monthly','ytd',now)[0].id,'202601')
assert.deepEqual(P.resolvePeriods('Quarterly','ytd',now).map(x=>x.id),['2026Q1','2026Q2','2026Q3','2026Q4'])
assert.deepEqual(P.resolvePeriods('Yearly','ytd',now).map(x=>x.id),['2026'])
assert.equal(P.resolvePeriods('Monthly','lastYear',now).length,12)
assert.equal(P.resolvePeriods('Monthly','lastYear',now)[11].id,'202512')
assert.equal(P.resolvePeriods('Daily','ytd',new Date(2026,0,3)).length,3)
assert.equal(P.resolvePeriods('Daily','lastYear',now).length,365)
assert.equal(P.resolvePeriods('Monthly','previous',now,9999).length,60)   // capped
assert.equal(P.resolvePeriods('Monthly','previous',now,'x').length,1)
assert.equal(P.relativeOptions('Daily').length,4); assert.ok(P.relativeCountLabel('Monthly').includes('month'))

// ---- sendRows: per-period status, failed day isolated ----
const { sendRows, summarizeRun } = S
const H = await import(L+'history.mjs')
const mk = (period,value,error=null)=>({period,company:'C',orgUnit:'OU1',mapping:{dataElement:'DE1',categoryOptionCombo:'CO1',name:'x'},value,error})
const ranges = P.dateRangeToPeriods('2026-10-01','2026-10-04')
const rows2 = [mk('20261001',5), mk('20261002',null,'boom'), mk('20261003',7), mk('20261004',9)]
const pushed=[]
const push = async (payload)=>{ pushed.push(payload.period)
  if(payload.period==='20261004') return {ok:false, body:{httpStatus:'Conflict',status:'ERROR',message:'bad data',response:{status:'ERROR',conflicts:[{object:'DE1',value:'not in data set'}]}}}
  if(payload.period==='20261003') return {ok:true, body:{response:{status:'WARNING',importCount:{imported:0,updated:0,ignored:1,deleted:0},conflicts:[{object:'x',value:'locked'}]}}}
  return {ok:true, body:{response:{status:'SUCCESS',importCount:{imported:1,updated:0,ignored:0,deleted:0}}}} }
const run = await sendRows({dsConfig:{},meta,rows:rows2,ranges,dryRun:false,push})
assert.deepEqual(pushed,['20261001','20261003','20261004']) // 20261002 not sent (failed value, unattended mode)
assert.deepEqual(run.periods.map(p=>p.state),['success','failed','warning','failed'])
assert.equal(run.state,'warning'); assert.equal(run.totals.imported,1); assert.equal(run.totals.ignored,1)
assert.equal(run.totals.failed, 1 + 1); assert.equal(run.totals.periodsOk,2)
assert.ok(run.periods[1].message.includes('boom')); assert.ok(run.periods[3].message.includes('rejected'))
// allowPartial: period with one failed value out of two still sends the good one
const rows3=[mk('20261001',5), {...mk('20261001',null,'boom')}]
pushed.length=0
const run3 = await sendRows({dsConfig:{},meta,rows:rows3,ranges:[{id:'20261001'}],dryRun:true,push,allowPartial:true})
assert.deepEqual(pushed,['20261001']); assert.equal(run3.periods[0].state,'warning'); assert.equal(run3.periods[0].failed,1)
const run3b = await sendRows({dsConfig:{},meta,rows:rows3,ranges:[{id:'20261001'}],dryRun:true,push,allowPartial:false})
assert.equal(run3b.state,'failed')
// network error from push is captured per period
const run4 = await sendRows({dsConfig:{},meta,rows:[mk('20261001',1)],ranges:[{id:'20261001'}],dryRun:false,push:async()=>{throw new Error('ECONNRESET')}})
assert.equal(run4.state,'failed'); assert.ok(run4.periods[0].message.includes('ECONNRESET'))
assert.equal((await sendRows({dsConfig:{},meta,rows:[],ranges:[{id:'20261001'}],push})).state,'failed')
// all success
const run5 = await sendRows({dsConfig:{},meta,rows:[mk('20261001',1)],ranges:[{id:'20261001'}],dryRun:false,push})
assert.equal(run5.state,'success')

// ---- history ----
const e = H.makeEntry({source:'manual',dataSetId:'DS1',dataSetName:'DS',ranges,dryRun:false,run})
assert.equal(e.from,'2026-10-01'); assert.equal(e.to,'2026-10-04')
assert.equal(e.state,'warning'); assert.equal(e.issues.length,3); assert.equal(e.totals.imported,1)
let hist=[]; for(let i=0;i<60;i++) hist=H.addEntry(hist,{...e,id:String(i)})
assert.equal(hist.length,50); assert.equal(hist[0].id,'59')
const fe = H.makeEntry({source:'scheduled',dataSetId:'DS1',message:'cannot read data set'})
assert.equal(fe.state,'failed'); assert.equal(fe.message,'cannot read data set'); assert.equal(fe.totals.imported,0)

// ---- report helpers ----
const R = await import(L+'report.mjs')
const F = await import(L+'filters.mjs')
const ctx = R.tokenContext({company:'Hosp A', range:{id:'202609',start:'2026-09-01',end:'2026-09-30'}})
assert.deepEqual(R.parseReportFilters('{"company":"{company}","from_date":"{from_date}","to_date":"{to_date}","x":["{year}"]}',ctx),{company:'Hosp A',from_date:'2026-09-01',to_date:'2026-09-30',x:['2026']})
assert.deepEqual(R.parseReportFilters('',ctx),{}); assert.throws(()=>R.parseReportFilters('[1]',ctx)); assert.throws(()=>R.parseReportFilters('{x',ctx))
assert.equal(R.parseReportFilters('{"a":"{unknown}"}',ctx).a,'{unknown}')
// dict rows + list rows + legacy string columns
const repA = R.normalizeReport({columns:[{fieldname:'gender',label:'Gender'},{fieldname:'cnt',label:'Count',fieldtype:'Int'}],result:[{gender:'Female',cnt:5},{gender:'Male',cnt:'7'},{gender:'Total',cnt:12},null,'x']})
assert.equal(repA.rows.length,3); assert.deepEqual(repA.columns.map(c=>c.key),['gender','cnt'])
const repB = R.normalizeReport({columns:['Gender:Data:100','Count:Int:80'],result:[['Female',5],['Male',7]]})
assert.deepEqual(repB.columns.map(c=>c.key),['gender','count']); assert.equal(repB.rows[1].count,7)
const noTotal=[{field:'gender',op:'!=',value:'Total'}]
assert.equal(R.reportCell(repA.rows,{valueColumn:'cnt',aggregation:'sum',rowFilters:noTotal}),12)
assert.equal(R.reportCell(repA.rows,{valueColumn:'cnt',aggregation:'sum',rowFilters:[{field:'gender',op:'=',value:'female'}]}),5)
assert.equal(R.reportCell(repA.rows,{aggregation:'count',rowFilters:noTotal}),2)
assert.equal(R.reportCell(repA.rows,{valueColumn:'cnt',aggregation:'max'}),12)
assert.equal(R.reportCell(repA.rows,{valueColumn:'cnt',aggregation:'first'}),5)
assert.equal(R.reportCell(repA.rows,{valueColumn:'cnt',aggregation:'sum',rowFilters:[{field:'gender',op:'=',value:'nobody'}]}),0)
assert.equal(R.reportCell(repA.rows,{valueColumn:'cnt',aggregation:'sum',rowFilters:[{field:'cnt',op:'>=',value:'7'},{field:'gender',op:'in',value:'Male, Female'}]}),7)
assert.throws(()=>R.reportCell(repA.rows,{valueColumn:'nope',aggregation:'sum'}),/not found/)
assert.throws(()=>R.reportCell(repA.rows,{aggregation:'sum'}),/value column/)
assert.equal(R.toNumber('1,250.5'),1250.5); assert.equal(R.toNumber(''),null); assert.equal(R.toNumber('abc'),null)
// filters builder
assert.deepEqual(F.parseFilters('[["docstatus","=",1],["status","in",["A","B"]]]').rows.map(r=>[r.field,r.op,r.value,r.num]),[['docstatus','=','1',true],['status','in','A, B',false]])
assert.ok(F.parseFilters('[["a","=",1,2]]').raw); assert.ok(F.parseFilters('not json').raw); assert.deepEqual(F.parseFilters('').rows,[])
const ser=F.serializeFilters([{field:'docstatus',op:'=',value:'1',num:true},{field:'status',op:'in',value:'A, B'},{field:'sex',op:'=',value:'Female'},{field:'',op:'=',value:'x'},{field:'age',op:'>',value:'5'},{field:'code',op:'like',value:'12'}],{age:'Int'})
assert.equal(ser,'[["docstatus","=",1],["status","in",["A","B"]],["sex","=","Female"],["age",">",5],["code","like","12"]]')
assert.equal(F.serializeFilters([{field:'',op:'=',value:''}]),'')

// ---- computeRows with ERPNext reports (fake ERPNext via global fetch) ----
const calls=[]
globalThis.fetch = async (url) => {
  const u=new URL(url); const m=u.pathname.split('/').pop(); const q=Object.fromEntries(u.searchParams)
  calls.push([m,q]); const ok=(message)=>({ok:true,json:async()=>({message}),text:async()=>''})
  if(m==='frappe.desk.query_report.run'){
    const f=JSON.parse(q.filters)
    if(q.report_name==='Indicators'){ // rows mode, one org unit per row
      return ok({columns:[{fieldname:'ind',label:'Indicator'},{fieldname:'sex',label:'Sex'},{fieldname:'site',label:'Site'},{fieldname:'n',label:'N'}],
        result:[{ind:'OPD',sex:'Female',site:'OUC1',n:5},{ind:'OPD',sex:'Female',site:'OUC1',n:2},{ind:'OPD',sex:'Male',site:'OUC1',n:4},{ind:'LAB',sex:'',site:'OUC1',n:9},
                {ind:'NOPE',sex:'',site:'OUC1',n:1},{ind:'OPD',sex:'Male',site:'ZZZ',n:1},{ind:'OPD',sex:'Male',site:'OUC1',n:'x'},{ind:'',sex:'',site:'',n:0}]})
    }
    return ok({columns:[{fieldname:'gender'},{fieldname:'n'}],result:[{gender:'Female',n: f.company==='Hosp A'?10:20}]})
  }
  throw new Error('unexpected '+m)
}
const meta2 = S.normalizeDataSetMeta({id:'DS9',name:'D',periodType:'Monthly',organisationUnits:[{id:'OU1',code:'OUC1',name:'Clinic',displayName:'Clinic'}],
  dataSetElements:[{dataElement:{id:'DE1',code:'OPD',name:'OPD',displayName:'OPD',categoryCombo:{categoryOptionCombos:[{id:'CF',name:'Female'},{id:'CM',name:'Male'}]}}},
                   {dataElement:{id:'DE2',code:'LAB',name:'Lab',displayName:'Lab',categoryCombo:{categoryOptionCombos:[{id:'CD',name:'default'}]}}}]})
const dsR = {idScheme:{orgUnit:'UID',dataElement:'UID',categoryOptionCombo:'UID'},
  facilities:[{company:'Hosp A',orgUnit:'OU1'},{company:'Hosp B',orgUnit:'OU1'}],
  mappings:[
   {source:'report',name:'Female visits',report:'Visits',reportFilters:'{"company":"{company}"}',reportMode:'cell',valueColumn:'n',aggregation:'sum',rowFilters:[{field:'gender',op:'=',value:'Female'}],dataElement:'DE1',categoryOptionCombo:'CF'},
   {source:'report',name:'All indicators',report:'Indicators',reportFilters:'{"from":"{from_date}"}',reportMode:'rows',deColumn:'ind',deBy:'CODE',cocColumn:'sex',cocBy:'NAME',orgUnitColumn:'site',ouBy:'CODE',valueColumn:'n'}]}
const rr = await S.computeRows({baseUrl:'http://erp',creds:{apiKey:'k',apiSecret:'s'},dsConfig:dsR,meta:meta2,ranges:[{id:'202609',start:'2026-09-01',end:'2026-09-30'}]})
const cell = rr.filter(r=>r.mapping.name==='Female visits')
assert.deepEqual(cell.map(r=>[r.company,r.value]),[['Hosp A',10],['Hosp B',20]])          // run per facility
assert.equal(calls.filter(c=>c[1].report_name==='Indicators').length,1)                       // org-unit report runs once
const many = rr.filter(r=>r.mapping.name==='All indicators')
const okRows = many.filter(r=>!r.error)
assert.deepEqual(okRows.map(r=>[r.orgUnit,r.dataElement,r.categoryOptionCombo,r.value]),[['OU1','DE1','CF',7],['OU1','DE1','CM',4],['OU1','DE2','CD',9]]) // dupes summed, single-coc DE auto
const errs = many.filter(r=>r.error).map(r=>r.error)
assert.equal(errs.length,3); assert.ok(errs.some(e=>e.includes('"NOPE"')||e.includes('NOPE'))); assert.ok(errs.some(e=>e.includes('ZZZ'))); assert.ok(errs.some(e=>e.includes('"x" is not a number')))
const bp = S.buildPayload({dsConfig:dsR,meta:meta2,rows:rr.filter(r=>!r.error),period:'202609'})
assert.equal(bp.errors.length,0); assert.equal(bp.payload.dataValues.length,5); assert.ok(bp.payload.dataValues.some(v=>v.dataElement==='DE2'&&v.value==='9'))
// readiness
assert.ok(S.isReady(dsR)); assert.ok(S.isReady({...dsR,facilities:[],mappings:[dsR.mappings[1]]}))   // org-unit report needs no facility
assert.ok(!S.isReady({...dsR,facilities:[]}))
assert.ok(!S.isReady({...dsR,mappings:[{...dsR.mappings[1],deColumn:''}]}))
assert.ok(S.mappingReady({doctype:'Patient',dataElement:'a',categoryOptionCombo:'b',aggregation:'count'}))
assert.ok(!S.mappingReady({doctype:'Patient',dataElement:'a',categoryOptionCombo:'b',aggregation:'sum'}))
// report failure becomes a failed row, not a crash
globalThis.fetch = async () => ({ok:false,status:403,text:async()=>'Permission denied'})
const rf = await S.computeRows({baseUrl:'http://erp',creds:{apiKey:'k',apiSecret:'s'},dsConfig:dsR,meta:meta2,ranges:[{id:'202609',start:'2026-09-01',end:'2026-09-30'}]})
assert.ok(rf.every(r=>r.error&&r.error.includes('403')))


// ---- load control: retries, throttling, grouped queries, DHIS2 batching ----
{
  const { configureLimits } = await import(L+'limits.mjs')
  const E = await import(L+'erpnext.mjs')
  configureLimits({ erpRetryBaseMs: 0, dhisRetryBaseMs: 0, erpConcurrency: 3 })
  const range = { id: '202609', start: '2026-09-01', end: '2026-09-30' }
  const creds = { apiKey: 'k', apiSecret: 's' }
  const companies = Array.from({ length: 600 }, (_, i) => `Co ${i}`)
  const truth = new Map(companies.map((c, i) => [c, i % 7]))
  const grand = [...truth.values()].reduce((a, b) => a + b, 0)
  const log = []
  let inflight = 0, maxInflight = 0, flaky = 0, mode = 'ok', status403 = false
  globalThis.fetch = async (url) => {
    const u = new URL(url); const m = u.pathname.split('/').pop().split('.').pop(); const q = Object.fromEntries(u.searchParams)
    log.push([m, q]); inflight++; maxInflight = Math.max(maxInflight, inflight)
    await new Promise((r) => setTimeout(r, 1)); inflight--
    const ok = (message) => ({ ok: true, status: 200, json: async () => ({ message }), text: async () => '' })
    const fail = (status, text = 'x') => ({ ok: false, status, headers: { get: () => '0' }, text: async () => text })
    if (status403) return fail(403, 'Permission denied')
    if (flaky > 0) { flaky--; return fail(429, 'slow down') }
    const f = JSON.parse(q.filters || '[]'); const co = f.find((x) => x[0] === 'company')?.[2]
    if (m === 'get_count') return ok(co ? truth.get(co) : grand)
    if (m === 'get_list') {
      if (q.group_by) {
        if (mode === 'nogroup') return fail(417, 'unexpected keyword argument group_by')
        if (mode === 'ignoregroup') return ok([{ company: 'Co 6', total: grand }])
        return ok([...truth].filter(([, v]) => v > 0).map(([c, v]) => ({ company: c, total: v })))
      }
      return ok([{ total: co ? truth.get(co) : 0 }])
    }
    return ok(null)
  }
  const mapping = { doctype: 'Patient Encounter', dateField: 'encounter_date', companyField: 'company', aggregation: 'count', filters: '', dataElement: 'DE1', categoryOptionCombo: 'CO1' }
  const facilities = companies.map((c, i) => ({ company: c, orgUnit: 'OU' + i }))
  const run = (baseUrl, mappings = [mapping]) => S.computeRows({ baseUrl, creds, dsConfig: { facilities, mappings }, meta: {}, ranges: [range] })
  const valuesOk = (rows) => rows.length === 600 && rows.every((r) => !r.error && r.value === truth.get(r.company))
  const reset = (url) => { S.resetGroupedSupport(); E.resetErpStats(); log.length = 0; maxInflight = 0 }

  // 600 facilities -> 1 grouped request (+1 one-time cross-check), not 600
  reset(); let rows = await run('http://a')
  assert.ok(valuesOk(rows)); assert.equal(log.length, 2)
  assert.equal(log.filter((l) => l[1].group_by).length, 1); assert.equal(E.getErpStats().grouped, 1)
  // second mapping on the same server: already verified, so exactly one more request
  log.length = 0; rows = await run('http://a'); assert.ok(valuesOk(rows)); assert.equal(log.length, 1)

  // a server that ignores group_by (one row with the grand total) is caught by the cross-check
  mode = 'ignoregroup'; reset(); rows = await run('http://b')
  assert.ok(valuesOk(rows)); assert.equal(E.getErpStats().groupedFallbacks, 1); assert.ok(maxInflight <= 3 && maxInflight >= 2)
  // a server that rejects group_by: falls back, remembers it, no further grouped attempts
  mode = 'nogroup'; reset(); rows = await run('http://c'); assert.ok(valuesOk(rows))
  log.length = 0; rows = await run('http://c'); assert.ok(valuesOk(rows)); assert.equal(log.filter((l) => l[1].group_by).length, 0)
  mode = 'ok'

  // no company field: the same number for everyone, asked once
  reset(); rows = await run('http://d', [{ ...mapping, companyField: '' }])
  assert.equal(log.length, 1); assert.ok(rows.every((r) => r.value === grand))

  // a mapping problem (403) is reported on every facility without hammering the server
  status403 = true; reset(); rows = await run('http://e')
  assert.equal(rows.length, 600); assert.ok(rows.every((r) => r.error && r.error.includes('403'))); assert.ok(log.length <= 3, `log ${log.length}`)
  status403 = false

  // retries: 429 twice, then success
  reset(); flaky = 2
  assert.equal(await E.computeValue('http://f', creds, mapping, 'Co 3', range), 3); assert.equal(E.getErpStats().retries, 2)
  // retries are bounded
  configureLimits({ erpRetryBaseMs: 0, erpRetries: 2 }); reset(); flaky = 100
  await assert.rejects(() => E.computeValue('http://f', creds, mapping, 'Co 3', range), /429/); assert.equal(log.length, 3); flaky = 0
  configureLimits({ erpRetryBaseMs: 0, dhisRetryBaseMs: 0, erpConcurrency: 3 })

  // ---- DHIS2 imports in batches, with retries ----
  configureLimits({ dhisBatchSize: 1000, dhisRetryBaseMs: 0, dhisRetries: 2 })
  const meta5 = S.normalizeDataSetMeta({ id: 'DS1', name: 'DS', periodType: 'Monthly', organisationUnits: [],
    dataSetElements: [{ dataElement: { id: 'DE1', code: 'D1', name: 'A', displayName: 'A', categoryCombo: { categoryOptionCombos: [{ id: 'CO1', name: 'default' }] } } }] })
  const rows5 = Array.from({ length: 2500 }, (_, i) => ({ period: '202609', company: 'C', orgUnit: 'OU' + i, mapping: { name: 'x', dataElement: 'DE1', categoryOptionCombo: 'CO1' }, value: 1, error: null }))
  const okBody = (n) => ({ response: { status: 'SUCCESS', importCount: { imported: n, updated: 0, ignored: 0, deleted: 0 } } })
  const sizes = []
  let pushNo = 0
  const flakyPush = async (payload) => { sizes.push(payload.dataValues.length); pushNo++
    if (pushNo === 2) return { ok: false, status: 503, body: { message: 'busy' } }   // 2nd attempt overall = batch 2, retried
    return { ok: true, body: okBody(payload.dataValues.length) } }
  let r5 = await S.sendRows({ dsConfig: {}, meta: meta5, rows: rows5, ranges: [{ id: '202609' }], dryRun: false, push: flakyPush })
  assert.deepEqual(sizes, [1000, 1000, 1000, 500]); assert.equal(r5.state, 'success'); assert.equal(r5.periods[0].sent, 2500); assert.equal(r5.totals.imported, 2500)
  // a batch that keeps failing: the rest still goes in, period is a warning that says what to redo
  sizes.length = 0; pushNo = 0
  const deadMiddle = async (payload) => { sizes.push(payload.dataValues.length); pushNo++
    if (pushNo >= 2 && pushNo <= 4) return { ok: false, status: 503, body: { message: 'busy' } }
    return { ok: true, body: okBody(payload.dataValues.length) } }
  r5 = await S.sendRows({ dsConfig: {}, meta: meta5, rows: rows5, ranges: [{ id: '202609' }], dryRun: false, push: deadMiddle })
  assert.equal(r5.periods[0].state, 'warning'); assert.equal(r5.periods[0].sent, 1500); assert.equal(r5.periods[0].failed, 1000)
  assert.ok(r5.periods[0].message.includes('1 of 3 batch')); assert.deepEqual(sizes, [1000, 1000, 1000, 1000, 500])   // batch 1, batch 2 tried 3 times, batch 3
  // thrown network errors are retried too
  pushNo = 0
  const throwing = async (payload) => { pushNo++; if (pushNo === 1) throw new Error('ECONNRESET'); return { ok: true, body: okBody(payload.dataValues.length) } }
  r5 = await S.sendRows({ dsConfig: {}, meta: meta5, rows: rows5.slice(0, 10), ranges: [{ id: '202609' }], dryRun: false, push: throwing })
  assert.equal(r5.state, 'success'); assert.equal(pushNo, 2)
  // a real rejection (409 conflict) is NOT retried
  pushNo = 0
  const conflict = async () => { pushNo++; return { ok: false, status: 409, body: { status: 'ERROR', response: { status: 'ERROR', conflicts: [{ object: 'x', value: 'locked' }] } } } }
  r5 = await S.sendRows({ dsConfig: {}, meta: meta5, rows: rows5.slice(0, 10), ranges: [{ id: '202609' }], dryRun: false, push: conflict })
  assert.equal(r5.state, 'failed'); assert.equal(pushNo, 1)
  configureLimits({})
}

// ---- split storage (core + one entry per data set) ----
{
  const St = await import(L+'store.mjs')
  const mk = (id, n) => ({ ...St.newDataset(id), mappings: Array.from({ length: n }, (_, i) => ({ name: 'm' + i, doctype: 'Patient', dataElement: 'de' + i, categoryOptionCombo: 'c' + i, filters: '[["sex","=","Male"]]' })) })
  const full = St.migrate({ version: 3, baseUrl: 'https://e', datasets: [mk('AAAAAAAAAAA', 5), mk('BBBBBBBBBBB', 3)] })
  full.datasets[0].schedule.enabled = true
  const { core, parts } = St.splitConfig(full)
  assert.equal(core.version, 3); assert.equal(core.datasets.length, 2)
  assert.ok(!('mappings' in core.datasets[0])); assert.deepEqual(Object.keys(parts), ['ds-AAAAAAAAAAA', 'ds-BBBBBBBBBBB'])
  assert.ok(!('schedule' in parts['ds-AAAAAAAAAAA']))
  assert.ok(St.isSplitConfig(core) && !St.isSplitConfig({ version: 2, datasets: [] }))
  const back = St.assembleConfig(core, parts)
  assert.deepEqual(back.missing, []); assert.deepEqual(back.config, full)
  const lost = St.assembleConfig(core, { 'ds-AAAAAAAAAAA': parts['ds-AAAAAAAAAAA'] })
  assert.deepEqual(lost.missing, ['BBBBBBBBBBB']); assert.equal(lost.config.datasets[1].mappings.length, 0); assert.equal(lost.config.datasets[1].schedule.enabled, false)
  // first save writes everything; afterwards only what changed; removed data sets are deleted
  const saved = new Map()
  let plan = St.planSave({ config: full, saved, existingKeys: new Set() })
  assert.equal(plan.writes.length, 2); assert.ok(plan.writes.every((w) => !w.exists))
  plan.writes.forEach((w) => saved.set(w.key, w.json))
  full.datasets[1].mappings.push({ name: 'x' })
  plan = St.planSave({ config: full, saved, existingKeys: new Set(['ds-AAAAAAAAAAA', 'ds-BBBBBBBBBBB', 'ds-OLDOLDOLDOL']) })
  assert.deepEqual(plan.writes.map((w) => w.key), ['ds-BBBBBBBBBBB']); assert.ok(plan.writes[0].exists)
  assert.deepEqual(plan.deletes, ['ds-OLDOLDOLDOL'])
  // a schedule-only change touches only the small core entry
  full.datasets[0].schedule.cron = '0 5 * * *'
  plan.writes.forEach((w) => saved.set(w.key, w.json))
  assert.equal(St.planSave({ config: full, saved, existingKeys: new Set(['ds-AAAAAAAAAAA', 'ds-BBBBBBBBBBB']) }).writes.length, 0)
  // old single-entry configs still load
  assert.equal(St.migrate({ version: 2, datasets: [mk('AAAAAAAAAAA', 2)] }).datasets[0].mappings.length, 2)
  // mutation shapes: create has no id, update/delete do
  assert.equal(St.storeMutation('ds-X', false, {}).id, undefined); assert.equal(St.storeMutation('ds-X', true, {}).id, 'ds-X'); assert.equal(St.deleteMutation('ds-X').type, 'delete')
  const big = St.migrate({ version: 3, datasets: Array.from({ length: 30 }, (_, i) => mk(String(i).padStart(11, 'D'), 500)) })
  const sp = St.splitConfig(big)
  assert.ok(JSON.stringify(sp.core).length < 5000); assert.equal(Object.keys(sp.parts).length, 30)
}
{
  const E = await import(L+'erpnext.mjs')
  const { configureLimits } = await import(L+'limits.mjs')
  assert.deepEqual(E.parseVersions({ frappe: { version: '15.40.0', branch: 'version-15' }, erpnext: { version: '15.38.1' }, healthcare: { version: '15.1.2' }, other: { version: '1' } }), { frappe: '15.40.0 (version-15)', erpnext: '15.38.1', healthcare: '15.1.2' })
  assert.deepEqual(E.parseVersions({ installed_applications: [{ app_name: 'erpnext', app_version: '14.5.0' }, { app_name: 'frappe', app_version: '14.9' }] }), { frappe: '14.9', erpnext: '14.5.0', healthcare: '' })
  assert.deepEqual(E.parseVersions(null), { frappe: '', erpnext: '', healthcare: '' })
  // falls back to the Installed Applications document, and returns null when nothing can be read
  const real = globalThis.fetch
  globalThis.fetch = async (url) => String(url).includes('get_versions') ? new Response('{}', { status: 403 }) : new Response(JSON.stringify({ message: { installed_applications: [{ app_name: 'erpnext', app_version: '15.1.0' }, { app_name: 'healthcare', app_version: '15.0.3' }] } }), { status: 200 })
  configureLimits({ erpRetries: 0 })
  assert.equal((await E.getVersions('https://e.test', {})).healthcare, '15.0.3')
  globalThis.fetch = async () => new Response('no', { status: 403 })
  assert.equal(await E.getVersions('https://e.test', {}), null)
  globalThis.fetch = real; configureLimits({})
}
{
  const G = await import(L+'groups.mjs')
  const units = [{ id: 'u1', displayName: 'Kigali HC', path: '/r/k/u1' }, { id: 'u2', displayName: 'Huye Hospital', path: '/r/h/u2' }, { id: 'u3', displayName: 'Musanze HC', path: '/r/m/u3' }]
  const groups = [{ id: 'g1', displayName: 'Health centre', organisationUnits: [{ id: 'u1' }, { id: 'u3' }, { id: 'outside' }] }, { id: 'g2', displayName: 'Hospital', organisationUnits: [{ id: 'u2' }] }]
  assert.deepEqual(G.unitsInGroups(groups, ['g1'], units).map((u) => u.id), ['u1', 'u3'])
  assert.deepEqual(G.unitsInGroups(groups, ['g1', 'g2'], units).map((u) => u.id), ['u1', 'u2', 'u3'])
  assert.deepEqual(G.unitsInGroups(groups, [], units), [])
  assert.equal(G.matchCompany('Kigali HC', ['kigali  hc', 'Other']), 'kigali  hc')
  assert.equal(G.matchCompany('Kigali HC', ['Kigali HC', 'kigali hc']), '')
  assert.equal(G.matchCompany('', ['x']), '')
  const rows = G.rowsForUnits(units, [{ company: 'Huye Hospital', orgUnit: 'u2' }], ['Kigali HC', 'Huye Hospital'], true)
  assert.deepEqual(rows.map((r) => [r.orgUnit, r.company]), [['u1', 'Kigali HC'], ['u3', '']])
  assert.equal(rows[0].path, '/r/k/u1')
  assert.deepEqual(G.rowsForUnits(units, [], ['Kigali HC'], false).map((r) => r.company), ['', '', ''])
  assert.deepEqual(G.rowsForUnits(units, [{ company: 'Kigali HC', orgUnit: 'zz' }], ['Kigali HC'], true).map((r) => r.company), ['', '', ''], 'a company is only mapped once')
  // mapping one unit at a time from the list
  let f = []
  f = G.setUnitCompany(f, units[0], 'Kigali HC'); assert.deepEqual(f.map((x) => [x.orgUnit, x.company]), [['u0'.replace('u0', 'u1'), 'Kigali HC']])
  f = G.setUnitCompany(f, units[0], 'Other'); assert.equal(f.length, 1); assert.equal(f[0].company, 'Other')
  f = G.setUnitCompany(f, units[0], ''); assert.equal(f.length, 1); assert.equal(f[0].company, '')
  assert.deepEqual(G.setUnitCompany([], units[1], ''), [], 'clearing a unit without a row adds nothing')
  const am = G.autoMatchUnits([{ company: 'Chosen', orgUnit: 'u1' }, { company: '', orgUnit: 'u2' }], units, ['Kigali HC', 'Huye Hospital', 'Chosen'])
  assert.deepEqual(am.map((x) => [x.orgUnit, x.company]), [['u1', 'Chosen'], ['u2', 'Huye Hospital']], 'never overwrites; fills empty rows from names')
  assert.deepEqual([{ company: 'A', orgUnit: 'u' }, { company: '', orgUnit: 'u' }, { company: 'A', orgUnit: '' }, {}].map(G.facilityComplete), [true, false, false, false])
  assert.deepEqual(G.pathsWithAncestors(['/r/k/u1', '/r/h/u2']).sort(), ['/r', '/r/h', '/r/h/u2', '/r/k', '/r/k/u1'])
}
console.log('ALL UNIT TESTS PASSED')
