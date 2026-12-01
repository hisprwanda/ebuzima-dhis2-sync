import { Button, InputField, MultiSelectField, MultiSelectOption, NoticeBox } from '@dhis2/ui'
import React, { useState } from 'react'
import { getVersions, testConnection } from '../lib/erpnext.mjs'
import { DEFAULT_LIMITS } from '../lib/limits.mjs'
import { newDataset } from '../lib/store.mjs'

const LIMIT_FIELDS = [
    ['erpConcurrency', 'ERPNext requests at the same time', 'Lower it if ERPNext is slow'],
    ['erpDelayMs', 'Pause between ERPNext requests (ms)', 'Spaces requests out'],
    ['erpRetries', 'Retries when ERPNext is busy', 'Waits longer after each retry'],
    ['dhisBatchSize', 'Values per DHIS2 import request', 'Big periods are split'],
    ['dhisDelayMs', 'Pause between DHIS2 imports (ms)', 'Only matters for many batches'],
]

const Connection = ({ config, update, creds, updateCreds, dataSets }) => {
    const [status, setStatus] = useState(null)
    const [testing, setTesting] = useState(false)

    const test = async () => {
        setTesting(true)
        setStatus(null)
        try {
            const user = await testConnection(config.baseUrl, creds)
            setStatus({ ok: true, text: `Connected to ERPNext as ${user}`, versions: null, loadingVersions: true })
            const versions = await getVersions(config.baseUrl, creds)
            setStatus({ ok: true, text: `Connected to ERPNext as ${user}`, versions })
        } catch (e) {
            setStatus({
                ok: false,
                text: `${e.message}. If this is a network error, check CORS or use a reverse proxy (see README).`,
            })
        }
        setTesting(false)
    }

    const selected = config.datasets.map((d) => d.dataSetId)

    const onSelect = (next) => {
        const removed = config.datasets.filter((d) => !next.includes(d.dataSetId))
        const loses = removed.filter((d) => d.mappings.length || d.facilities.length)
        if (
            loses.length &&
            !window.confirm(
                `Removing ${loses.length} data set(s) also deletes their mappings, facilities and schedules. Continue?`
            )
        ) {
            return
        }
        update({
            datasets: next.map(
                (id) => config.datasets.find((d) => d.dataSetId === id) || newDataset(id)
            ),
        })
    }

    return (
        <>
            <div className="section">
                <h2>ERPNext</h2>
                <div className="row">
                    <InputField
                        label="ERPNext URL"
                        placeholder="https://erp.example.org"
                        value={config.baseUrl}
                        onChange={({ value }) => update({ baseUrl: value || '' })}
                    />
                </div>
                <div className="row">
                    <InputField
                        label="API key"
                        value={creds.apiKey || ''}
                        onChange={({ value }) => updateCreds({ ...creds, apiKey: value || '' })}
                    />
                    <InputField
                        label="API secret"
                        type="password"
                        value={creds.apiSecret || ''}
                        onChange={({ value }) => updateCreds({ ...creds, apiSecret: value || '' })}
                    />
                </div>
                <p className="hint">
                    The API key and secret are kept only in this browser, not in DHIS2. Scheduled
                    runs read them from environment variables instead (see the Schedule tab).
                </p>
                <Button
                    onClick={test}
                    loading={testing}
                    disabled={!config.baseUrl || !creds.apiKey || !creds.apiSecret}
                >
                    Test connection
                </Button>
                {status && (
                    <div style={{ marginTop: 12 }}>
                        <NoticeBox
                            valid={status.ok}
                            error={!status.ok}
                            title={status.ok ? 'Success' : 'Connection failed'}
                        >
                            {status.text}
                            {status.ok && !status.loadingVersions && (
                                <ul className="versions">
                                    {status.versions ? (
                                        <>
                                            <li>ERPNext version: {status.versions.erpnext || 'not reported'}</li>
                                            <li>
                                                Healthcare module version:{' '}
                                                {status.versions.healthcare ||
                                                    (status.versions.erpnext
                                                        ? 'not installed as a separate app (older ERPNext versions include it inside ERPNext)'
                                                        : 'not reported')}
                                            </li>
                                            {status.versions.frappe && <li>Frappe framework: {status.versions.frappe}</li>}
                                        </>
                                    ) : (
                                        <li>Versions could not be read (this API user may not be allowed to).</li>
                                    )}
                                </ul>
                            )}
                        </NoticeBox>
                    </div>
                )}
            </div>

            <div className="section">
                <h2>DHIS2 data sets</h2>
                <div className="row">
                    <MultiSelectField
                        label="Aggregate data sets to send to"
                        selected={selected}
                        filterable
                        clearable
                        onChange={({ selected: next }) => onSelect(next)}
                    >
                        {dataSets.map((ds) => (
                            <MultiSelectOption
                                key={ds.id}
                                value={ds.id}
                                label={`${ds.displayName} (${ds.periodType})`}
                            />
                        ))}
                    </MultiSelectField>
                </div>
                <p className="hint">
                    Each selected data set gets its own facilities, indicator mappings, identifier
                    scheme and schedule on the next tabs.
                </p>
            </div>

            <div className="section">
                <h2>Load control</h2>
                <p className="hint">
                    Keeps big runs (hundreds of facilities) from overloading ERPNext or DHIS2. Both the
                    app and the scheduled runner use these saved values. Leave a field empty for its
                    default.
                </p>
                <div className="row">
                    {LIMIT_FIELDS.map(([key, label, help]) => (
                        <InputField
                            key={key}
                            label={label}
                            type="number"
                            min="0"
                            placeholder={String(DEFAULT_LIMITS[key])}
                            helpText={help}
                            value={config.limits?.[key] ?? ''}
                            onChange={({ value }) =>
                                update({ limits: { ...(config.limits || {}), [key]: value } })
                            }
                        />
                    ))}
                </div>
                <Button small onClick={() => update({ limits: {} })} disabled={!Object.keys(config.limits || {}).length}>
                    Reset to defaults
                </Button>
            </div>
        </>
    )
}

export default Connection
