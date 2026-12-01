import { Button, NoticeBox, SingleSelectField, SingleSelectOption } from '@dhis2/ui'
import React, { useEffect, useState } from 'react'
import StateBadge from './StateBadge.jsx'

const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : '')

const rangeText = (e) =>
    !e.from ? '' : e.from === e.to ? e.from : `${e.from} → ${e.to}`

const Status = ({ history, loading, refresh, clear, metas }) => {
    const [dataset, setDataset] = useState('all')
    const [state, setState] = useState('all')
    const [open, setOpen] = useState(null)

    useEffect(() => {
        refresh()
    }, [])

    const shown = history.filter(
        (e) =>
            (dataset === 'all' || e.dataSetId === dataset) && (state === 'all' || e.state === state)
    )
    const real = shown.filter((e) => !e.dryRun)
    const sum = (k) => real.reduce((a, e) => a + (e.totals?.[k] || 0), 0)
    const count = (s) => shown.filter((e) => e.state === s).length

    const dsIds = [...new Set(history.map((e) => e.dataSetId))]
    const nameOf = (id) => metas[id]?.displayName || history.find((e) => e.dataSetId === id)?.dataSetName || id

    return (
        <>
            <div className="row" style={{ alignItems: 'flex-end' }}>
                <SingleSelectField
                    label="Data set"
                    selected={dataset}
                    onChange={({ selected }) => setDataset(selected)}
                >
                    <SingleSelectOption value="all" label="All data sets" />
                    {dsIds.map((id) => (
                        <SingleSelectOption key={id} value={id} label={nameOf(id)} />
                    ))}
                </SingleSelectField>
                <SingleSelectField
                    label="Result"
                    selected={state}
                    onChange={({ selected }) => setState(selected)}
                >
                    <SingleSelectOption value="all" label="All results" />
                    <SingleSelectOption value="success" label="Success" />
                    <SingleSelectOption value="warning" label="Partly sent" />
                    <SingleSelectOption value="failed" label="Failed" />
                </SingleSelectField>
                <div className="card-actions">
                    <Button onClick={refresh} loading={loading}>
                        Refresh
                    </Button>
                    <Button
                        destructive
                        disabled={!history.length}
                        onClick={() => {
                            if (window.confirm('Delete the whole sync history? This cannot be undone.')) clear()
                        }}
                    >
                        Clear history
                    </Button>
                </div>
            </div>

            {!history.length ? (
                <NoticeBox title="No syncs yet">
                    Every manual send and every scheduled run is recorded here, with how many values
                    were imported, updated, ignored or failed. Only the latest 50 runs are kept.
                </NoticeBox>
            ) : (
                <>
                    <div className="tiles" style={{ margin: '16px 0' }}>
                        <div className="tile">
                            <b>{shown.length}</b>
                            <span>runs shown</span>
                        </div>
                        <div className="tile tile-ok">
                            <b>{count('success')}</b>
                            <span>successful</span>
                        </div>
                        <div className="tile tile-warn">
                            <b>{count('warning')}</b>
                            <span>partly sent</span>
                        </div>
                        <div className={`tile ${count('failed') ? 'tile-bad' : ''}`}>
                            <b>{count('failed')}</b>
                            <span>failed</span>
                        </div>
                        <div className="tile">
                            <b>{sum('imported')}</b>
                            <span>imported</span>
                        </div>
                        <div className="tile">
                            <b>{sum('updated')}</b>
                            <span>updated</span>
                        </div>
                        <div className="tile">
                            <b>{sum('ignored')}</b>
                            <span>ignored</span>
                        </div>
                        <div className="tile">
                            <b>{sum('kept')}</b>
                            <span>existing kept</span>
                        </div>
                        <div className={`tile ${sum('failed') ? 'tile-bad' : ''}`}>
                            <b>{sum('failed')}</b>
                            <span>values failed</span>
                        </div>
                    </div>
                    <p className="hint">Value totals exclude dry runs.</p>

                    <table className="results">
                        <thead>
                            <tr>
                                <th>When</th>
                                <th>Data set</th>
                                <th>Dates</th>
                                <th>Source</th>
                                <th>Status</th>
                                <th>Periods</th>
                                <th>Imported</th>
                                <th>Updated</th>
                                <th>Ignored</th>
                                <th>Failed</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((e) => (
                                <React.Fragment key={e.id}>
                                    <tr
                                        className="clickable"
                                        onClick={() => setOpen(open === e.id ? null : e.id)}
                                    >
                                        <td>{fmt(e.at)}</td>
                                        <td>{nameOf(e.dataSetId)}</td>
                                        <td>{rangeText(e)}</td>
                                        <td>{e.source === 'scheduled' ? 'Scheduled' : 'Manual'}</td>
                                        <td>
                                            <StateBadge state={e.state} dryRun={e.dryRun} />
                                        </td>
                                        <td className="num">
                                            {e.totals.periodsOk}/{e.totals.periods}
                                        </td>
                                        <td className="num">{e.totals.imported}</td>
                                        <td className="num">{e.totals.updated}</td>
                                        <td className="num">{e.totals.ignored}</td>
                                        <td className={e.totals.failed ? 'err num' : 'num'}>
                                            {e.totals.failed}
                                        </td>
                                    </tr>
                                    {open === e.id && (
                                        <tr>
                                            <td colSpan={10} className="detail">
                                                <div>{e.message}</div>
                                                {e.issues?.length > 0 && (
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
                                                            {e.issues.map((p) => (
                                                                <tr key={p.period}>
                                                                    <td>{p.period}</td>
                                                                    <td>
                                                                        <StateBadge state={p.state} />
                                                                    </td>
                                                                    <td className="num">{p.imported}</td>
                                                                    <td className="num">{p.updated}</td>
                                                                    <td className="num">{p.ignored}</td>
                                                                    <td className="num">{p.failed}</td>
                                                                    <td>{p.message}</td>
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                )}
                                                {e.totals.periods > (e.issues?.length || 0) &&
                                                    e.issues?.length > 0 && (
                                                        <p className="hint">
                                                            Only periods with problems are listed; the
                                                            others succeeded.
                                                        </p>
                                                    )}
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            ))}
                        </tbody>
                    </table>
                    {!shown.length && <p className="hint">No runs match these filters.</p>}
                    <p className="hint">Click a row for details.</p>
                </>
            )}
        </>
    )
}

export default Status
