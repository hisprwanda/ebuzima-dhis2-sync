import { Button, NoticeBox } from '@dhis2/ui'
import React, { useState } from 'react'
import { downloadText, readFileText } from '../lib/download.js'
import { exportEnvelope } from '../lib/exports.mjs'
import { migrate } from '../lib/store.mjs'

const Backup = ({ config, setConfig }) => {
    const [msg, setMsg] = useState(null)

    const onFile = async (e) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (!file) return
        try {
            const json = JSON.parse(await readFileText(file))
            // Accept a full export ({config}), a single-dataset export ({dataset}) or a raw config.
            let incoming
            if (json.dataset) incoming = migrate({ datasets: [json.dataset] }).datasets
            else incoming = migrate(json.config || json).datasets
            if (!incoming.length || incoming.some((d) => !d.dataSetId)) {
                throw new Error('No data set mappings found in this file')
            }
            const replaced = incoming.filter((d) =>
                config.datasets.some((x) => x.dataSetId === d.dataSetId)
            )
            if (
                replaced.length &&
                !window.confirm(
                    `${replaced.length} data set(s) already exist here and will be replaced by the file's version. Continue?`
                )
            ) {
                return
            }
            const kept = config.datasets.filter((x) => !incoming.some((d) => d.dataSetId === x.dataSetId))
            const fileUrl = json.config?.baseUrl || (!json.dataset && json.baseUrl) || ''
            setConfig({
                ...config,
                baseUrl: config.baseUrl || fileUrl,
                datasets: [...kept, ...incoming],
            })
            setMsg({
                ok: true,
                text: `Imported ${incoming.length} data set(s). Remember to save settings.`,
            })
        } catch (err) {
            setMsg({ ok: false, text: `Import failed: ${err.message}` })
        }
    }

    return (
        <>
            <div className="section">
                <h2>Export</h2>
                <p className="hint">
                    Downloads everything saved in this app: ERPNext URL, data sets, facilities,
                    indicator mappings, identifier schemes and schedules. API keys and secrets are
                    never included. To export a single data set, use the button on the Mappings tab.
                </p>
                <Button
                    onClick={() =>
                        downloadText(
                            'erpnext-dhis2-settings.json',
                            exportEnvelope({ config }),
                            'application/json'
                        )
                    }
                    disabled={!config.datasets.length}
                >
                    Export all settings (JSON)
                </Button>
            </div>
            <div className="section">
                <h2>Import</h2>
                <p className="hint">
                    Load a JSON file exported from this app (full settings or a single data set). It
                    is merged into the current settings; data sets with the same ID are replaced.
                </p>
                <label className="filebtn">
                    Choose JSON file…
                    <input type="file" accept=".json,application/json" onChange={onFile} hidden />
                </label>
                {msg && (
                    <div style={{ marginTop: 12 }}>
                        <NoticeBox
                            valid={msg.ok}
                            error={!msg.ok}
                            title={msg.ok ? 'Imported' : 'Import failed'}
                        >
                            {msg.text}
                        </NoticeBox>
                    </div>
                )}
            </div>
        </>
    )
}

export default Backup
