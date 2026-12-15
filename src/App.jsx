import { useDataEngine, useDataQuery } from '@dhis2/app-runtime'
import { Button, CircularLoader, NoticeBox, Tab, TabBar } from '@dhis2/ui'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Backup from './components/Backup.jsx'
import Connection from './components/Connection.jsx'
import DatasetEditor from './components/DatasetEditor.jsx'
import Explorer from './components/Explorer.jsx'
import Schedule from './components/Schedule.jsx'
import Send from './components/Send.jsx'
import Status from './components/Status.jsx'
import { addEntry } from './lib/history.mjs'
import { configureLimits } from './lib/limits.mjs'
import {
    NAMESPACE,
    defaultConfig,
    dsKey,
    historyMutation,
    splitConfig,
    loadCreds,
    migrate,
    queries,
    saveCreds,
    saveMutation,
    storeMutation,
    deleteMutation,
    isSplitConfig,
    assembleConfig,
    planSave,
} from './lib/store.mjs'
import { normalizeDataSetMeta } from './lib/sync.mjs'
import { makeCreds, setSourceName } from './lib/source.mjs'
import './App.css'

const TABS = [
    ['connection', '1. Connection & data sets'],
    ['explorer', '2. Data explorer'],
    ['mappings', '3. Mappings'],
    ['send', '4. Send data'],
    ['status', '5. Sync status'],
    ['schedule', '6. Schedule'],
    ['backup', 'Import / export'],
]

const App = () => {
    const engine = useDataEngine()
    const [tab, setTab] = useState('connection')
    const [config, setConfig] = useState(defaultConfig)
    const [stored, setCreds] = useState(loadCreds())
    const [exists, setExists] = useState(false)
    const [dirty, setDirty] = useState(false)
    const [saveMsg, setSaveMsg] = useState(null)
    const [metas, setMetas] = useState({})
    const [history, setHistory] = useState([])
    const [historyLoading, setHistoryLoading] = useState(false)
    const pending = useRef(new Set())
    const savedParts = useRef(new Map()) // ds-<UID> key -> JSON as last stored (to write only what changed)
    const [partsError, setPartsError] = useState(null)

    const { loading, error, data } = useDataQuery({ config: queries.config })
    const { data: dsList } = useDataQuery({ dataSets: queries.dataSets })
    const { data: ouData } = useDataQuery({ me: queries.me, level1: queries.level1 })

    useEffect(() => {
        if (!data?.config) return
        setExists(true)
        if (!isSplitConfig(data.config)) {
            setConfig(migrate(data.config))
            setDirty(true) // older single-entry layout: saving moves it to one entry per data set
            return
        }
        // Current layout: a small core entry plus one entry per data set, read in parallel.
        let cancelled = false
        ;(async () => {
            const parts = {}
            const ids = (data.config.datasets || []).map((d) => d.dataSetId)
            for (let i = 0; i < ids.length; i += 6) {
                await Promise.all(
                    ids.slice(i, i + 6).map(async (id) => {
                        const key = dsKey(id)
                        try {
                            const r = await engine.query({ part: queries.part }, { variables: { key } })
                            parts[key] = r.part
                        } catch (e) {
                            if (e.details?.httpStatusCode !== 404) throw e
                        }
                    })
                )
            }
            const { config: full, missing } = assembleConfig(data.config, parts)
            if (cancelled) return
            for (const [key, value] of Object.entries(splitConfig(full).parts))
                if (parts[key]) savedParts.current.set(key, JSON.stringify(value))
            setConfig(full)
            if (missing.length) setPartsError(`Mappings of ${missing.length} data set(s) were not found in the data store: ${missing.join(', ')}.`)
        })().catch((e) => !cancelled && setPartsError(`Could not load mappings: ${e.message}`))
        return () => {
            cancelled = true
        }
    }, [data])

    // Load controls (parallel requests, pauses, retries, batch size) apply to everything the app sends.
    useEffect(() => {
        configureLimits(config.limits)
    }, [config.limits])

    // A 404 means no settings have been saved yet: that is fine.
    const realError = error && error.details?.httpStatusCode !== 404

    // Load metadata (org units, data elements, category option combos) for every selected data set.
    useEffect(() => {
        config.datasets.forEach((d) => {
            const id = d.dataSetId
            if (metas[id] || pending.current.has(id)) return
            pending.current.add(id)
            engine
                .query({ ds: queries.dataSet }, { variables: { id } })
                .then((r) =>
                    setMetas((m) => ({ ...m, [id]: normalizeDataSetMeta(r.ds) }))
                )
                .catch((e) => setMetas((m) => ({ ...m, [id]: { id, error: e.message } })))
        })
    }, [config.datasets, metas, engine])

    const roots = useMemo(() => {
        const mine = (ouData?.me?.organisationUnits || []).map((o) => o.id)
        if (mine.length) return mine
        return (ouData?.level1?.organisationUnits || []).map((o) => o.id)
    }, [ouData])

    const touch = () => {
        setDirty(true)
        setSaveMsg(null)
    }

    const update = useCallback((patch) => {
        setConfig((c) => ({ ...c, ...patch }))
        touch()
    }, [])

    // patch may be an object or a function (dataset) => object
    const updateDataset = useCallback((id, patch) => {
        setConfig((c) => ({
            ...c,
            datasets: c.datasets.map((d) =>
                d.dataSetId === id
                    ? { ...d, ...(typeof patch === 'function' ? patch(d) : patch) }
                    : d
            ),
        }))
        touch()
    }, [])

    const updateCreds = (c) => {
        setCreds(c)
        saveCreds(c)
    }
    setSourceName(config)
    const creds = makeCreds(config, stored)

    // Read the latest history from DHIS2 (the scheduled runner writes to it too).
    const fetchHistory = useCallback(async () => {
        try {
            const r = await engine.query({ history: queries.history })
            return { entries: r.history?.entries || [], exists: true }
        } catch (e) {
            return { entries: [], exists: false } // 404: nothing recorded yet
        }
    }, [engine])

    const refreshHistory = useCallback(async () => {
        setHistoryLoading(true)
        setHistory((await fetchHistory()).entries)
        setHistoryLoading(false)
    }, [fetchHistory])

    const logRun = useCallback(
        async (entry) => {
            const { entries, exists: has } = await fetchHistory()
            const next = addEntry(entries, entry)
            setHistory(next)
            try {
                await engine.mutate(historyMutation(has, next))
            } catch (e) {
                // history is best-effort; the send itself already succeeded or failed
            }
        },
        [engine, fetchHistory]
    )

    const clearHistory = async () => {
        const { exists: has } = await fetchHistory()
        setHistory([])
        try {
            await engine.mutate(historyMutation(has, []))
        } catch (e) {
            // ignore
        }
    }

    useEffect(() => {
        refreshHistory()
    }, [refreshHistory])

    const save = async () => {
        try {
            const keysRes = await engine.query({ keys: { resource: `dataStore/${NAMESPACE}` } }).catch(() => ({ keys: [] }))
            const existingKeys = new Set((keysRes.keys || []).filter((k) => k.startsWith('ds-')))
            const plan = planSave({ config, saved: savedParts.current, existingKeys })
            for (const w of plan.writes) {
                await engine.mutate(storeMutation(w.key, w.exists, w.value))
                savedParts.current.set(w.key, w.json)
            }
            // the core entry goes last, so an interrupted save never points at missing data
            await engine.mutate(saveMutation(exists, plan.core))
            for (const k of plan.deletes) await engine.mutate(deleteMutation(k)).catch(() => {})
            setExists(true)
            setDirty(false)
            setSaveMsg({ ok: true, text: 'Settings saved.' })
        } catch (e) {
            setSaveMsg({ ok: false, text: `Could not save: ${e.message}` })
        }
    }

    if (loading) return <CircularLoader />
    if (realError)
        return (
            <NoticeBox error title="Could not load settings">
                {error.message}
            </NoticeBox>
        )

    const shared = { config, update, updateDataset, creds, metas }

    return (
        <div className="app">
            <h1>eBuzima DHIS2 Sync</h1>
            {partsError && (
                <NoticeBox warning title="Some settings could not be loaded">
                    {partsError}
                </NoticeBox>
            )}
            <TabBar scrollable>
                {TABS.map(([id, label]) => (
                    <Tab key={id} selected={tab === id} onClick={() => setTab(id)}>
                        {label}
                    </Tab>
                ))}
            </TabBar>

            <div className="panel">
                {tab === 'connection' && (
                    <Connection
                        {...shared}
                        stored={stored}
                        updateCreds={updateCreds}
                        dataSets={dsList?.dataSets?.dataSets || []}
                    />
                )}
                {tab === 'mappings' && <DatasetEditor {...shared} roots={roots} />}
                {tab === 'explorer' && <Explorer {...shared} />}
                {tab === 'send' && <Send {...shared} dirty={dirty} logRun={logRun} />}
                {tab === 'status' && (
                    <Status
                        history={history}
                        loading={historyLoading}
                        refresh={refreshHistory}
                        clear={clearHistory}
                        metas={metas}
                    />
                )}
                {tab === 'schedule' && <Schedule {...shared} history={history} dirty={dirty} />}
                {tab === 'backup' && (
                    <Backup
                        config={config}
                        setConfig={(c) => {
                            setConfig(c)
                            touch()
                        }}
                    />
                )}
            </div>

            <div className="savebar">
                <Button primary disabled={!dirty} onClick={save}>
                    Save settings
                </Button>
                {dirty && !saveMsg && <span className="hint">You have unsaved changes.</span>}
                {saveMsg && (
                    <span className={saveMsg.ok ? 'ok' : 'bad'}>{saveMsg.text}</span>
                )}
            </div>
        </div>
    )
}

export default App
