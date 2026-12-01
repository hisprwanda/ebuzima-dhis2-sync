import { Button, CircularLoader, NoticeBox, SingleSelectField, SingleSelectOption, Tab, TabBar } from '@dhis2/ui'
import React, { useEffect, useState } from 'react'
import { downloadText } from '../lib/download.js'
import { exportEnvelope, facilitiesCsv, indicatorsCsv } from '../lib/exports.mjs'
import { SCHEMES } from '../lib/match.mjs'
import { useCompanies } from '../lib/useErp.js'
import BulkImport from './BulkImport.jsx'
import Facilities from './Facilities.jsx'
import Indicators from './Indicators.jsx'

const SCHEME_LABEL = { UID: 'UID', CODE: 'Code', NAME: 'Name' }

const DatasetEditor = ({ config, updateDataset, creds, metas, roots }) => {
    const [activeId, setActiveId] = useState(config.datasets[0]?.dataSetId)
    const { companies, error: companyErr } = useCompanies(config.baseUrl, creds)

    useEffect(() => {
        if (!config.datasets.some((d) => d.dataSetId === activeId)) {
            setActiveId(config.datasets[0]?.dataSetId)
        }
    }, [config.datasets, activeId])

    if (!config.datasets.length) {
        return (
            <NoticeBox title="Select a data set first">
                Choose one or more data sets on the Connection tab.
            </NoticeBox>
        )
    }

    const ds = config.datasets.find((d) => d.dataSetId === activeId) || config.datasets[0]
    const meta = metas[ds.dataSetId]
    const name = meta?.displayName || ds.dataSetId
    const set = (patch) => updateDataset(ds.dataSetId, patch)

    const slug = name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()

    return (
        <>
            <TabBar scrollable>
                {config.datasets.map((d) => (
                    <Tab
                        key={d.dataSetId}
                        selected={d.dataSetId === ds.dataSetId}
                        onClick={() => setActiveId(d.dataSetId)}
                    >
                        {metas[d.dataSetId]?.displayName || d.dataSetId}
                    </Tab>
                ))}
            </TabBar>

            {!meta && (
                <div className="panel">
                    <CircularLoader />
                </div>
            )}
            {meta?.error && (
                <div className="panel">
                    <NoticeBox error title="Could not load this data set">
                        {meta.error}
                    </NoticeBox>
                </div>
            )}

            {meta && !meta.error && (
                <div className="panel">
                    <div className="section">
                        <h2>
                            {name} <span className="hint">({meta.periodType})</span>
                        </h2>
                        <div className="card-actions">
                            <Button
                                small
                                onClick={() =>
                                    downloadText(
                                        `mapping-${slug}.json`,
                                        exportEnvelope({ dataset: ds }),
                                        'application/json'
                                    )
                                }
                            >
                                Export mapping (JSON)
                            </Button>
                            <Button
                                small
                                onClick={() =>
                                    downloadText(`facilities-${slug}.csv`, facilitiesCsv(ds, meta), 'text/csv')
                                }
                            >
                                Export facilities (CSV)
                            </Button>
                            <Button
                                small
                                onClick={() =>
                                    downloadText(`indicators-${slug}.csv`, indicatorsCsv(ds, meta), 'text/csv')
                                }
                            >
                                Export indicators (CSV)
                            </Button>
                        </div>
                    </div>

                    <div className="section">
                        <h2>Identifiers sent to DHIS2</h2>
                        <p className="hint">
                            Choose how each item is identified in the data that is sent. With Code or
                            Name, every mapped item needs a code or a unique name in DHIS2.
                        </p>
                        <div className="row">
                            {[
                                ['orgUnit', 'Organisation units'],
                                ['dataElement', 'Data elements'],
                                ['categoryOptionCombo', 'Category option combos'],
                            ].map(([key, label]) => (
                                <SingleSelectField
                                    key={key}
                                    label={label}
                                    selected={ds.idScheme?.[key] || 'UID'}
                                    onChange={({ selected }) =>
                                        set({ idScheme: { ...ds.idScheme, [key]: selected } })
                                    }
                                >
                                    {SCHEMES.map((s) => (
                                        <SingleSelectOption key={s} value={s} label={`By ${SCHEME_LABEL[s]}`} />
                                    ))}
                                </SingleSelectField>
                            ))}
                        </div>
                    </div>

                    <Facilities
                        ds={ds}
                        meta={meta}
                        roots={roots}
                        companies={companies}
                        companyErr={companyErr}
                        onChange={(facilities) => set({ facilities })}
                    />
                    <Indicators
                        ds={ds}
                        meta={meta}
                        baseUrl={config.baseUrl}
                        creds={creds}
                        companies={companies}
                        onChange={(mappings) => set({ mappings })}
                    />
                    <BulkImport
                        ds={ds}
                        meta={meta}
                        onFacilities={(facilities) => set({ facilities })}
                        onMappings={(mappings) => set({ mappings })}
                    />
                </div>
            )}
        </>
    )
}

export default DatasetEditor
