import { useDataEngine, useDataQuery } from '@dhis2/app-runtime'
import {
    Button,
    Checkbox,
    CircularLoader,
    InputField,
    NoticeBox,
    SingleSelectField,
    SingleSelectOption,
} from '@dhis2/ui'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { makeEntry } from '../lib/history.mjs'
import {
    addDays,
    dateRangeToPeriods,
    localIso,
    periodCount,
    periodLabel,
    periodRange,
    previousPeriod,
    relativeCountLabel,
    relativeOptions,
    resolvePeriods,
    SUPPORTED_TYPES,
} from '../lib/periods.mjs'
import { pushMutation } from '../lib/store.mjs'
import { computeRows, existingMode, isReady, parseExistingValues, sendRows } from '../lib/sync.mjs'
import ExistingValues from './ExistingValues.jsx'
import StateBadge from './StateBadge.jsx'

const DETAIL_LIMIT = 300

const meQuery = { me: { resource: 'me', params: { fields: 'username' } } }

const DatasetSender = ({ ds, meta, baseUrl, creds, logRun, applyAll, username, onSetting }) => {
    const engine = useDataEngine()
    const supported = SUPPORTED_TYPES.includes(meta.periodType)
    const type = supported ? meta.periodType : 'Monthly'
    const isDaily = type === 'Daily'

    const prev = previousPeriod(isDaily ? 'Monthly' : type)
    const yesterday = addDays(localIso(), -1)
    const [year, setYear] = useState(String(prev.year))
    const [n, setN] = useState(String(prev.n))
    const [from, setFrom] = useState(addDays(yesterday, -6))
    const [to, setTo] = useState(yesterday)
    const [mode, setMode] = useState('relative')
    const [which, setWhich] = useState('previous')
    const [relCount, setRelCount] = useState('1')

    const [rows, setRows] = useState(null)
    const [rowsFor, setRowsFor] = useState('')
    const [busy, setBusy] = useState(false)
    const [progress, setProgress] = useState(null)
    const [dryRun, setDryRun] = useState(true)
    const [run, setRun] = useState(null)

    const count = periodCount(type)
    let ranges = []
    let rangeError = null
    if (mode === 'relative') {
        try {
            ranges = resolvePeriods(type, which, new Date(), relCount)
        } catch (e) {
            rangeError = e.message
        }
    } else if (isDaily) {
        try {
            ranges = dateRangeToPeriods(from, to)
        } catch (e) {
            rangeError = e.message
        }
    } else {
        ranges = [periodRange(type, Number(year), Math.min(Number(n) || 1, count))]
    }
    const rangeKey = ranges.map((r) => r.id).join(',')
    const ready = isReady(ds) && !rangeError
    const stale = rows && rowsFor !== rangeKey

    const ouName = (id) =>
        meta.organisationUnits.find((o) => o.id === id)?.displayName ||
        ds.facilities.find((f) => f.orgUnit === id)?.orgUnitName ||
        id
    const deName = (id) => meta.dataElements.find((d) => d.id === id)?.displayName || id

    const reset = () => {
        setRows(null)
        setRun(null)
    }

    // "Apply to all data sets" at the top of the tab: switch this card to that relative period.
    const lastApplied = useRef(applyAll?.id)
    useEffect(() => {
        if (!applyAll || applyAll.id === lastApplied.current) return
        lastApplied.current = applyAll.id
        setMode('relative')
        setWhich(applyAll.which)
        setRelCount(applyAll.count)
        setRows(null)
        setRun(null)
    }, [applyAll])

    const preset = (a, b) => {
        setFrom(a)
        setTo(b)
        reset()
    }

    const summary = useMemo(() => {
        if (!rows) return []
        const m = new Map()
        for (const r of rows) {
            const s = m.get(r.period) || { period: r.period, values: 0, failed: 0 }
            if (r.error) s.failed++
            else if (!r.skip) s.values++
            m.set(r.period, s)
        }
        return [...m.values()]
    }, [rows])

    const preview = async () => {
        setBusy(true)
        setRun(null)
        setRows(null)
        setProgress({ phase: 'compute', done: 0, total: 0 })
        const result = await computeRows({
            baseUrl,
            creds,
            dsConfig: ds,
            meta,
            ranges,
            onProgress: setProgress,
        })
        setRows(result)
        setRowsFor(rangeKey)
        setProgress(null)
        setBusy(false)
    }

    const push = async (payload, params, dry) => {
        try {
            const body = await engine.mutate(pushMutation(payload, dry, params))
            return { ok: true, body }
        } catch (e) {
            return {
                ok: false,
                status: e.details?.httpStatusCode ?? e.httpStatusCode,
                retryable: e.type === 'network',
                body: e.details || { message: e.message },
            }
        }
    }

    // values already in DHIS2 (with who entered them), to keep what other users typed
    const readExisting = async ({ dataSet, period, orgUnits, params }) => {
        const r = await engine.query({
            v: {
                resource: 'dataValueSets',
                params: { dataSet, period, orgUnit: orgUnits.join(','), children: 'false', ...params },
            },
        })
        return parseExistingValues(r.v)
    }

    const send = async () => {
        if (
            !dryRun &&
            ranges.length > 1 &&
            !window.confirm(`Send ${ranges.length} periods (${ranges[0].start} to ${ranges[ranges.length - 1].end}) to DHIS2?`)
        ) {
            return
        }
        setBusy(true)
        setRun(null)
        const startedAt = new Date().toISOString()
        const result = await sendRows({
            dsConfig: ds,
            meta,
            rows,
            ranges,
            dryRun,
            push,
            allowPartial: true,
            onProgress: setProgress,
            existing: existingMode(ds),
            readExisting,
            user: username,
        })
        setProgress(null)
        setRun({ ...result, dryRun })
        setBusy(false)
        logRun(
            makeEntry({
                source: 'manual',
                dataSetId: ds.dataSetId,
                dataSetName: meta.displayName,
                ranges,
                dryRun,
                startedAt,
                run: result,
            })
        )
    }

    const failed = rows?.filter((r) => r.error) || []
    const shown = rows ? rows.slice(0, DETAIL_LIMIT) : []

    return (
        <div className="card">
            <h2>
                {meta.displayName} <span className="hint">({meta.periodType})</span>
            </h2>
            {!supported && (
                <NoticeBox warning title="Unsupported period type">
                    This app sends Daily, Monthly, Quarterly or Yearly data. Values are sent as Monthly
                    and DHIS2 may reject them.
                </NoticeBox>
            )}

            <div className="row">
                <SingleSelectField
                    label="Period selection"
                    selected={mode}
                    onChange={({ selected }) => {
                        setMode(selected)
                        reset()
                    }}
                >
                    <SingleSelectOption value="relative" label="Relative (last month, year to date, …)" />
                    <SingleSelectOption
                        value="custom"
                        label={isDaily ? 'Custom date range' : `Pick a specific ${type === 'Yearly' ? 'year' : type === 'Quarterly' ? 'quarter' : 'month'}`}
                    />
                </SingleSelectField>
            </div>

            {mode === 'relative' ? (
                <>
                    <div className="row">
                        <SingleSelectField
                            label="Relative period"
                            selected={which}
                            onChange={({ selected }) => {
                                setWhich(selected)
                                reset()
                            }}
                        >
                            {relativeOptions(type).map((o) => (
                                <SingleSelectOption key={o.value} value={o.value} label={o.label} />
                            ))}
                        </SingleSelectField>
                        {(which === 'previous' || which === 'current') && (
                            <InputField
                                label={relativeCountLabel(type)}
                                type="number"
                                min="1"
                                value={relCount}
                                onChange={({ value }) => {
                                    setRelCount(value || '')
                                    reset()
                                }}
                            />
                        )}
                    </div>
                    {rangeError ? (
                        <p className="bad">{rangeError}</p>
                    ) : (
                        <p className="hint">
                            {ranges.length} {type.toLowerCase()} period{ranges.length === 1 ? '' : 's'}:{' '}
                            <span className="mono">
                                {ranges[0].id}
                                {ranges.length > 1 ? ` … ${ranges[ranges.length - 1].id}` : ''}
                            </span>{' '}
                            · ERPNext dates {ranges[0].start} to {ranges[ranges.length - 1].end}. Each period is
                            sent as its own DHIS2 import.
                            {ranges.length * Math.max(1, ds.mappings.length) * Math.max(1, ds.facilities.length) > 600
                                ? ' This needs many ERPNext queries and may take a while.'
                                : ''}
                        </p>
                    )}
                </>
            ) : isDaily ? (
                <>
                    <div className="row">
                        <InputField
                            label="From date"
                            type="date"
                            value={from}
                            max={to}
                            onChange={({ value }) => {
                                setFrom(value || '')
                                reset()
                            }}
                        />
                        <InputField
                            label="To date"
                            type="date"
                            value={to}
                            min={from}
                            onChange={({ value }) => {
                                setTo(value || '')
                                reset()
                            }}
                        />
                    </div>
                    <div className="card-actions" style={{ marginBottom: 8 }}>
                        <Button small onClick={() => preset(yesterday, yesterday)}>
                            Yesterday
                        </Button>
                        <Button small onClick={() => preset(addDays(yesterday, -6), yesterday)}>
                            Last 7 days
                        </Button>
                        <Button small onClick={() => preset(addDays(yesterday, -29), yesterday)}>
                            Last 30 days
                        </Button>
                        <Button
                            small
                            onClick={() => {
                                const t = localIso()
                                preset(`${t.slice(0, 8)}01`, t)
                            }}
                        >
                            This month so far
                        </Button>
                    </div>
                    {rangeError ? (
                        <p className="bad">{rangeError}</p>
                    ) : (
                        <p className="hint">
                            {ranges.length} daily period{ranges.length === 1 ? '' : 's'}, each sent
                            as its own DHIS2 import ({ranges[0].id}
                            {ranges.length > 1 ? ` to ${ranges[ranges.length - 1].id}` : ''}).
                            {ranges.length * Math.max(1, ds.mappings.length) * Math.max(1, ds.facilities.length) > 600
                                ? ' This range needs many ERPNext queries and may take a while.'
                                : ''}
                        </p>
                    )}
                </>
            ) : (
                <>
                    <div className="row">
                        <InputField
                            label="Year"
                            type="number"
                            value={year}
                            onChange={({ value }) => {
                                setYear(value || '')
                                reset()
                            }}
                        />
                        {count > 1 && (
                            <SingleSelectField
                                label={type === 'Monthly' ? 'Month' : 'Quarter'}
                                selected={String(Math.min(Number(n) || 1, count))}
                                onChange={({ selected }) => {
                                    setN(selected)
                                    reset()
                                }}
                            >
                                {Array.from({ length: count }, (_, i) => (
                                    <SingleSelectOption
                                        key={i + 1}
                                        value={String(i + 1)}
                                        label={periodLabel(type, i + 1)}
                                    />
                                ))}
                            </SingleSelectField>
                        )}
                    </div>
                    <p className="hint">
                        DHIS2 period <span className="mono">{ranges[0].id}</span> · ERPNext dates{' '}
                        {ranges[0].start} to {ranges[0].end}
                    </p>
                </>
            )}

            <Button primary onClick={preview} disabled={!ready || busy}>
                Compute preview
            </Button>
            {!isReady(ds) && (
                <p className="hint">
                    Add a facility with an org unit and complete every mapping on the Mappings tab to
                    enable this.
                </p>
            )}
            {busy && progress && (
                <p className="hint">
                    <CircularLoader extrasmall />{' '}
                    {progress.phase === 'compute'
                        ? `Querying ERPNext: ${progress.done} of ${progress.total}`
                        : `Sending to DHIS2: period ${Math.min(progress.done + 1, progress.total)} of ${progress.total}`}
                </p>
            )}

            {rows && (
                <>
                    {stale && (
                        <NoticeBox warning title="Period changed">
                            The preview below is for a different period or range. Compute it again
                            before sending.
                        </NoticeBox>
                    )}
                    {summary.length > 1 && (
                        <table className="results">
                            <thead>
                                <tr>
                                    <th>Period</th>
                                    <th>Values computed</th>
                                    <th>Failed in ERPNext</th>
                                </tr>
                            </thead>
                            <tbody>
                                {summary.map((s) => (
                                    <tr key={s.period}>
                                        <td>{s.period}</td>
                                        <td className="num">{s.values}</td>
                                        <td className={s.failed ? 'err num' : 'num'}>{s.failed}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    <table className="results">
                        <thead>
                            <tr>
                                {summary.length > 1 && <th>Period</th>}
                                <th>Org unit</th>
                                <th>Data element</th>
                                <th>Mapping</th>
                                <th>Value</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((r, i) => (
                                <tr key={i}>
                                    {summary.length > 1 && <td>{r.period}</td>}
                                    <td>{ouName(r.orgUnit)}</td>
                                    <td>{deName(r.dataElement || r.mapping.dataElement) || ''}</td>
                                    <td>{r.mapping.name || r.mapping.report || r.mapping.doctype}</td>
                                    {r.error ? (
                                        <td className="err">{r.error}</td>
                                    ) : r.skip ? (
                                        <td className="hint">not sent{r.note ? ` (${r.note})` : ''}: {r.value ?? ''}</td>
                                    ) : (
                                        <td className="num">{r.value}</td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {rows.length > DETAIL_LIMIT && (
                        <p className="hint">
                            Showing the first {DETAIL_LIMIT} of {rows.length} values. All of them are
                            sent.
                        </p>
                    )}
                    {failed.length > 0 && (
                        <p className="hint">
                            {failed.length} value(s) failed in ERPNext. They are skipped when sending
                            (the rest of the period is still sent). Fix the mapping and compute again
                            to include them.
                        </p>
                    )}
                    <ExistingValues ds={ds} onChange={onSetting} />
                    <div className="row" style={{ alignItems: 'center' }}>
                        <Checkbox
                            label="Dry run (validate only, nothing is saved in DHIS2)"
                            checked={dryRun}
                            onChange={({ checked }) => setDryRun(checked)}
                        />
                        <Button
                            primary
                            destructive={!dryRun}
                            onClick={send}
                            disabled={busy || stale || failed.length === rows.length}
                        >
                            {dryRun ? 'Validate (dry run)' : 'Send to DHIS2'}
                        </Button>
                    </div>
                </>
            )}

            {run && (
                <div className="section" style={{ marginTop: 16 }}>
                    <h2>
                        Result <StateBadge state={run.state} dryRun={run.dryRun} />
                    </h2>
                    <div className="tiles">
                        <div className="tile">
                            <b>{run.totals.imported}</b>
                            <span>imported</span>
                        </div>
                        <div className="tile">
                            <b>{run.totals.updated}</b>
                            <span>updated</span>
                        </div>
                        <div className="tile">
                            <b>{run.totals.ignored}</b>
                            <span>ignored</span>
                        </div>
                        <div className={`tile ${run.totals.failed ? 'tile-bad' : ''}`}>
                            <b>{run.totals.failed}</b>
                            <span>failed</span>
                        </div>
                        <div className="tile">
                            <b>
                                {run.totals.periodsOk}/{run.totals.periods}
                            </b>
                            <span>periods sent</span>
                        </div>
                    </div>
                    <table className="results">
                        <thead>
                            <tr>
                                <th>Period</th>
                                <th>Status</th>
                                <th>Imported</th>
                                <th>Updated</th>
                                <th>Ignored</th>
                                <th>Failed</th>
                                <th>Details</th>
                            </tr>
                        </thead>
                        <tbody>
                            {run.periods.map((p) => (
                                <tr key={p.period}>
                                    <td>{p.period}</td>
                                    <td>
                                        <StateBadge state={p.state} />
                                    </td>
                                    <td className="num">{p.counts.imported}</td>
                                    <td className="num">{p.counts.updated}</td>
                                    <td className="num">{p.counts.ignored}</td>
                                    <td className={p.failed ? 'err num' : 'num'}>{p.failed}</td>
                                    <td>{p.message}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <p className="hint">This run is also listed on the Sync status tab.</p>
                </div>
            )}
        </div>
    )
}

const Send = ({ config, creds, metas, dirty, logRun, updateDataset }) => {
    const { data: meData } = useDataQuery(meQuery)
    const [allWhich, setAllWhich] = useState('previous')
    const [allCount, setAllCount] = useState('1')
    const [applyAll, setApplyAll] = useState(null)
    if (!config.datasets.length) {
        return (
            <NoticeBox title="Nothing to send yet">Select data sets and add mappings first.</NoticeBox>
        )
    }
    return (
        <>
            {dirty && (
                <NoticeBox warning title="Unsaved settings">
                    Sending uses the settings as they are now. Save them to keep them, and so that
                    scheduled runs use them too.
                </NoticeBox>
            )}
            {config.datasets.length > 1 && (
                <div className="card">
                    <h2>Same relative period for every data set</h2>
                    <p className="hint">
                        Each data set resolves it in its own period type: “last 3” means three months for a
                        monthly data set and three days for a daily one.
                    </p>
                    <div className="row" style={{ alignItems: 'flex-end' }}>
                        <SingleSelectField
                            label="Relative period"
                            selected={allWhich}
                            onChange={({ selected }) => setAllWhich(selected)}
                        >
                            <SingleSelectOption value="previous" label="Last completed period(s)" />
                            <SingleSelectOption value="current" label="Current period(s) to date" />
                            <SingleSelectOption value="ytd" label="Year to date" />
                            <SingleSelectOption value="lastYear" label="Last year (all periods)" />
                        </SingleSelectField>
                        {(allWhich === 'previous' || allWhich === 'current') && (
                            <InputField
                                label="How many periods"
                                type="number"
                                min="1"
                                value={allCount}
                                onChange={({ value }) => setAllCount(value || '1')}
                            />
                        )}
                        <div style={{ flex: '0 0 auto', minWidth: 0 }}>
                            <Button
                                onClick={() =>
                                    setApplyAll({ id: Date.now(), which: allWhich, count: allCount })
                                }
                            >
                                Apply to all data sets
                            </Button>
                        </div>
                    </div>
                </div>
            )}
            {config.datasets.map((ds) => {
                const meta = metas[ds.dataSetId]
                if (!meta) return <CircularLoader key={ds.dataSetId} small />
                if (meta.error)
                    return (
                        <NoticeBox key={ds.dataSetId} error title={`Could not load ${ds.dataSetId}`}>
                            {meta.error}
                        </NoticeBox>
                    )
                return (
                    <DatasetSender
                        key={ds.dataSetId}
                        ds={ds}
                        meta={meta}
                        baseUrl={config.baseUrl}
                        creds={creds}
                        logRun={logRun}
                        applyAll={applyAll}
                        username={meData?.me?.username}
                        onSetting={(patch) => updateDataset(ds.dataSetId, patch)}
                    />
                )
            })}
        </>
    )
}

export default Send
