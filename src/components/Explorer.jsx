import { Button, InputField, NoticeBox, SingleSelectField, SingleSelectOption } from '@dhis2/ui'
import React, { useState } from 'react'
import { useCompanies } from '../lib/useErp.js'
import { blank, withSourceDefaults } from './Indicators.jsx'
import MappingSource from './MappingSource.jsx'

// Browse ERPNext the way the Mappings tab browses DHIS2: pick a doctype or a report, look at its
// fields and records for a company and period, then add what you built as a mapping.
const Explorer = ({ config, creds, updateDataset, metas }) => {
    const { companies } = useCompanies(config.baseUrl, creds)
    const [draft, setDraft] = useState({ ...blank })
    const [target, setTarget] = useState('')
    const [msg, setMsg] = useState(null)

    const datasets = config.datasets
    const targetId = target || datasets[0]?.dataSetId || ''
    const nameOf = (id) => metas[id]?.displayName || id
    const ready = draft.source === 'report' ? !!draft.report : !!draft.doctype

    const add = () => {
        const label = draft.name || draft.report || draft.doctype
        updateDataset(targetId, (d) => ({ mappings: [...d.mappings, { ...draft, name: label }] }))
        setMsg(`Added “${label}” to ${nameOf(targetId)}. Choose its DHIS2 data element on the Mappings tab.`)
        setDraft({ ...blank })
    }

    return (
        <>
            <NoticeBox title="ERPNext explorer">
                Choose a doctype (or a report), see its fields, filter it, and test it against a company and date
                range to check the numbers before mapping them to DHIS2.
            </NoticeBox>
            {!config.baseUrl && (
                <div style={{ marginTop: 12 }}>
                    <NoticeBox warning title="ERPNext is not connected">
                        Enter the ERPNext URL and API keys on the Connection tab to browse ERPNext.
                    </NoticeBox>
                </div>
            )}
            <div className="card" style={{ marginTop: 16 }}>
                <MappingSource
                    mapping={draft}
                    onChange={(patch) => {
                        setMsg(null)
                        setDraft((d) => ({ ...d, ...withSourceDefaults(d, patch) }))
                    }}
                    baseUrl={config.baseUrl}
                    creds={creds}
                    companies={companies}
                />
            </div>
            <div className="section">
                <h2>Use it as an indicator mapping</h2>
                {datasets.length === 0 ? (
                    <p className="hint">Select a data set on the Connection tab first.</p>
                ) : (
                    <div className="row">
                        <InputField
                            label="Label"
                            value={draft.name}
                            placeholder={draft.report || draft.doctype}
                            onChange={({ value }) => setDraft((d) => ({ ...d, name: value || '' }))}
                        />
                        <SingleSelectField
                            label="Add to data set"
                            selected={targetId}
                            onChange={({ selected }) => setTarget(selected)}
                        >
                            {datasets.map((d) => (
                                <SingleSelectOption key={d.dataSetId} value={d.dataSetId} label={nameOf(d.dataSetId)} />
                            ))}
                        </SingleSelectField>
                        <div style={{ flex: '0 0 auto', minWidth: 0 }}>
                            <Button primary disabled={!ready} onClick={add}>
                                Add mapping
                            </Button>
                        </div>
                    </div>
                )}
                {msg && <p className="ok">{msg} Remember to save settings.</p>}
            </div>
        </>
    )
}

export default Explorer
