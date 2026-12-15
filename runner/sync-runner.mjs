#!/usr/bin/env node
// Scheduled sender for eBuzima (ERPNext Health) -> DHIS2, by HISP Rwanda.
// Reads settings and per-dataset cron schedules saved by the DHIS2 app
// (data store namespace "erpnext-sync") and sends the data.
//
// Usage:  node sync-runner.mjs <mode> [options]
//   --tick               run datasets whose cron matches the current minute
//                        (put this in a system crontab, every minute)
//   --daemon             keep running and tick every minute
//   --run-now            run enabled datasets immediately, ignoring cron
//   --list               show schedules and next runs
//   --dataset <uid>      limit to one dataset (with --run-now also runs a disabled one)
//   --from <YYYY-MM-DD> --to <YYYY-MM-DD>
//                        send a date range (Daily data sets only; use with --run-now --dataset)
//   --dry-run            force a dry run (nothing is saved in DHIS2)
//
// Environment:
//   DHIS2_URL            e.g. https://dhis2.example.org  (required)
//   DHIS2_TOKEN          personal access token, or DHIS2_USER + DHIS2_PASSWORD
//   ERP_API_KEY, ERP_API_SECRET   ERPNext credentials (required)
//   ERP_URL              overrides the ERPNext URL saved in the app (use when the
//                        app was configured with a relative proxy path)
import { cronMatches, nextRuns, validateCron } from '../src/lib/cron.mjs'
import { getErpStats, resetErpStats } from '../src/lib/erpnext.mjs'
import { makeCreds, isCH } from '../src/lib/source.mjs'
import { addEntry, makeEntry } from '../src/lib/history.mjs'
import { configureLimits } from '../src/lib/limits.mjs'
import { dateRangeToPeriods, resolvePeriods, SUPPORTED_TYPES } from '../src/lib/periods.mjs'
import { migrate, NAMESPACE, KEY, HISTORY_KEY, isSplitConfig, dsKey, assembleConfig } from '../src/lib/store.mjs'
import { DATASET_FIELDS, normalizeDataSetMeta, parseExistingValues, runDataset } from '../src/lib/sync.mjs'

const args = process.argv.slice(2)
const has = (f) => args.includes(f)
const val = (f) => {
    const i = args.indexOf(f)
    return i >= 0 ? args[i + 1] : undefined
}

const log = (...m) => console.log(new Date().toISOString(), ...m)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const DHIS2_URL = (process.env.DHIS2_URL || '').replace(/\/$/, '')
const stored = {
    apiKey: process.env.ERP_API_KEY,
    apiSecret: process.env.ERP_API_SECRET,
    chUser: process.env.CH_USER,
    chPassword: process.env.CH_PASSWORD,
}

function dhisHeaders() {
    const h = { Accept: 'application/json', 'Content-Type': 'application/json' }
    if (process.env.DHIS2_TOKEN) h.Authorization = `ApiToken ${process.env.DHIS2_TOKEN}`
    else if (process.env.DHIS2_USER) {
        const b = Buffer.from(`${process.env.DHIS2_USER}:${process.env.DHIS2_PASSWORD || ''}`)
        h.Authorization = `Basic ${b.toString('base64')}`
    }
    return h
}

async function dhis(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${DHIS2_URL}/api/${path}`, {
        method,
        headers: dhisHeaders(),
        body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    let json = null
    try {
        json = text ? JSON.parse(text) : null
    } catch (e) {
        json = { message: text.slice(0, 200) }
    }
    return { ok: res.ok, status: res.status, body: json }
}

async function getStore(key) {
    const r = await dhis(`dataStore/${NAMESPACE}/${key}`)
    if (r.status === 404) return null
    if (!r.ok) throw new Error(`DHIS2 data store ${key}: HTTP ${r.status} ${r.body?.message || ''}`)
    return r.body
}

async function setStore(key, value) {
    let r = await dhis(`dataStore/${NAMESPACE}/${key}`, { method: 'PUT', body: value })
    if (r.status === 404) r = await dhis(`dataStore/${NAMESPACE}/${key}`, { method: 'POST', body: value })
    if (!r.ok) log(`warning: could not write status (${r.status})`)
}

async function recordHistory(entry) {
    try {
        const cur = await getStore(HISTORY_KEY)
        await setStore(HISTORY_KEY, { entries: addEntry(cur?.entries || [], entry) })
    } catch (e) {
        log(`warning: could not record history: ${e.message}`)
    }
}

const push = async (payload, params, dryRun) => {
    const qs = new URLSearchParams({
        importStrategy: 'CREATE_AND_UPDATE',
        dryRun: dryRun ? 'true' : 'false',
        ...params,
    })
    const r = await dhis(`dataValueSets?${qs}`, { method: 'POST', body: payload })
    return { ok: r.ok, status: r.status, body: r.body }
}

// Values already in DHIS2 and who entered them, so values typed by other users are never overwritten.
const readExisting = async ({ dataSet, period, orgUnits, params }) => {
    const qs = new URLSearchParams({ dataSet, period, children: 'false', ...params })
    for (const ou of orgUnits) qs.append('orgUnit', ou)
    const r = await dhis(`dataValueSets?${qs}`)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return parseExistingValues(r.body)
}

let myUsername
async function whoAmI() {
    if (myUsername === undefined) {
        const r = await dhis('me?fields=username')
        myUsername = r.ok ? r.body?.username || '' : ''
    }
    return myUsername
}

async function runOne(config, ds, customRange) {
    const startedAt = new Date().toISOString()
    let name = ds.dataSetId
    let ranges = []
    const dryRun = has('--dry-run') || !!ds.schedule?.dryRun
    let entry
    try {
        const r = await dhis(`dataSets/${ds.dataSetId}?fields=${encodeURIComponent(DATASET_FIELDS)}`)
        if (!r.ok) throw new Error(`Could not read data set (HTTP ${r.status})`)
        const meta = normalizeDataSetMeta(r.body)
        name = meta.displayName
        if (!SUPPORTED_TYPES.includes(meta.periodType)) {
            throw new Error(`Unsupported period type ${meta.periodType}`)
        }
        if (customRange && meta.periodType !== 'Daily') {
            throw new Error('--from/--to can only be used with Daily data sets')
        }
        ranges = customRange
            ? dateRangeToPeriods(customRange.from, customRange.to)
            : resolvePeriods(meta.periodType, ds.schedule?.period || 'previous', new Date(), ds.schedule?.days)
        log(
            `[${name}] ${ranges.length} period(s) ${ranges[0].id}${ranges.length > 1 ? `..${ranges[ranges.length - 1].id}` : ''}${dryRun ? ' (dry run)' : ''}`
        )
        resetErpStats()
        const run = await runDataset({
            baseUrl: (isCH(config) ? process.env.CH_URL : process.env.ERP_URL) || config.baseUrl,
            creds: makeCreds(config, stored),
            dsConfig: ds,
            meta,
            ranges,
            dryRun,
            push,
            readExisting,
            user: await whoAmI(),
        })
        const st = getErpStats()
        log(
            `[${name}] ERPNext requests: ${st.requests} (retried ${st.retries}, grouped queries ${st.grouped}, ungrouped fallbacks ${st.groupedFallbacks})`
        )
        for (const p of run.periods.filter((x) => x.state !== 'success')) {
            log(`[${name}] ${p.period} ${p.state.toUpperCase()}: ${p.message}`)
        }
        entry = makeEntry({
            source: 'scheduled',
            dataSetId: ds.dataSetId,
            dataSetName: name,
            ranges,
            dryRun,
            startedAt,
            run,
        })
    } catch (e) {
        entry = makeEntry({
            source: 'scheduled',
            dataSetId: ds.dataSetId,
            dataSetName: name,
            ranges,
            dryRun,
            startedAt,
            message: e.message,
        })
    }
    log(`[${name}] ${entry.state.toUpperCase()}: ${entry.message}`)
    await recordHistory(entry)
    return entry.state !== 'failed'
}

async function loadConfig() {
    const raw = await getStore(KEY)
    if (!raw) throw new Error('No saved settings found in the DHIS2 data store. Save them in the app first.')
    // Current layout: the core entry holds the schedules; each data set's mappings are fetched only
    // when it is actually run (see hydrate). Older installations keep everything in this one entry.
    const config = isSplitConfig(raw) ? { ...migrate(raw), split: true } : migrate(raw)
    configureLimits(config.limits) // parallel requests, pauses, retries and batch size set in the app
    return config
}

async function hydrate(config, d) {
    if (!config.split) return d
    const part = await getStore(dsKey(d.dataSetId))
    if (!part) throw new Error(`mappings of data set ${d.dataSetId} not found in the data store (${dsKey(d.dataSetId)})`)
    return assembleConfig({ ...config, datasets: [{ dataSetId: d.dataSetId, schedule: d.schedule }] }, { [dsKey(d.dataSetId)]: part })
        .config.datasets[0]
}

async function tick({ force }) {
    const config = await loadConfig()
    const only = val('--dataset')
    const now = new Date()
    const due = config.datasets.filter((d) => {
        if (only) return d.dataSetId === only && (force || d.schedule?.enabled)
        if (!d.schedule?.enabled) return false
        if (validateCron(d.schedule.cron)) {
            log(`[${d.dataSetId}] invalid cron "${d.schedule.cron}", skipped`)
            return false
        }
        return force || cronMatches(d.schedule.cron, now)
    })
    const from = val('--from')
    const to = val('--to')
    if ((from || to) && !(from && to && force && only)) {
        throw new Error('--from and --to must be used together with --run-now --dataset <UID>')
    }
    let allOk = true
    for (const d of due) {
        let full
        try {
            full = await hydrate(config, d)
        } catch (e) {
            log(`[${d.dataSetId}] FAILED: ${e.message}`)
            allOk = false
            continue
        }
        allOk = (await runOne(config, full, from ? { from, to } : null)) && allOk
    }
    if (!due.length && !force) log('nothing due this minute')
    return allOk
}

async function list() {
    const config = await loadConfig()
    for (const d of config.datasets) {
        const s = d.schedule || {}
        const next = !validateCron(s.cron) ? nextRuns(s.cron, new Date(), 1)[0] : null
        console.log(
            `${d.dataSetId}  ${s.enabled ? 'enabled ' : 'disabled'}  "${s.cron}"  period=${s.period}  next=${next ? next.toISOString() : 'n/a'}`
        )
    }
}

function usage() {
    console.log(
        'Usage: node sync-runner.mjs (--tick | --daemon | --run-now | --list) [--dataset UID] [--dry-run] [--from YYYY-MM-DD --to YYYY-MM-DD]\n' +
            'Env: DHIS2_URL, DHIS2_TOKEN (or DHIS2_USER/DHIS2_PASSWORD), ERP_API_KEY, ERP_API_SECRET, [ERP_URL]'
    )
}

async function main() {
    const mode = ['--tick', '--daemon', '--run-now', '--list'].find(has)
    if (!mode || has('--help')) return usage()
    const missing = ['DHIS2_URL']
        .concat(mode === '--list' ? [] : ['ERP_API_KEY', 'ERP_API_SECRET'])
        .filter((k) => !process.env[k])
    if (missing.length) {
        console.error(`Missing environment variable(s): ${missing.join(', ')}`)
        process.exit(2)
    }
    if (mode === '--list') return list()
    if (mode === '--daemon') {
        log('daemon started; checking schedules every minute')
        let last = -1
        for (;;) {
            const minute = Math.floor(Date.now() / 60000)
            if (minute !== last) {
                last = minute
                try {
                    await tick({ force: false })
                } catch (e) {
                    log(`error: ${e.message}`)
                }
            }
            await sleep(5000)
        }
    }
    const ok = await tick({ force: mode === '--run-now' })
    process.exit(ok ? 0 : 1)
}

main().catch((e) => {
    console.error(`error: ${e.message}`)
    process.exit(1)
})
