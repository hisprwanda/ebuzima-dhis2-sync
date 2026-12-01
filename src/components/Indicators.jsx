import { Button, Checkbox, InputField, SingleSelectField, SingleSelectOption } from '@dhis2/ui'
import React, { useState } from 'react'
import { TEMPLATES } from '../lib/templates.mjs'
import { mappingReady } from '../lib/sync.mjs'
import BreakdownEditor from './BreakdownEditor.jsx'
import MappingSource from './MappingSource.jsx'

export const blank = {
    source: 'doctype',
    name: '',
    doctype: '',
    dateField: '',
    companyField: 'company',
    aggregation: 'count',
    sumField: '',
    filters: '',
    dataElement: '',
    categoryOptionCombo: '',
}

export const blankReport = {
    source: 'report',
    name: '',
    report: '',
    reportFilters: '{"company":"{company}","from_date":"{from_date}","to_date":"{to_date}"}',
    reportMode: 'cell',
    valueColumn: '',
    aggregation: 'sum',
    rowFilters: [],
    dataElement: '',
    categoryOptionCombo: '',
}

export const blankCalc = {
    source: 'calc',
    name: '',
    aggregation: 'ratio',
    numerator: '',
    denominator: '',
    multiplier: 100,
    decimals: 1,
    dataElement: '',
    categoryOptionCombo: '',
}

// Sensible defaults when a mapping is switched between doctype, report and calculation.
export function withSourceDefaults(m, patch) {
    if (patch.source === 'calc' && m.source !== 'calc') {
        return { ...patch, aggregation: 'ratio', numerator: m.numerator || '', denominator: m.denominator || '', multiplier: m.multiplier ?? 100, decimals: m.decimals ?? 1, breakdown: undefined }
    }
    if (patch.source && patch.source !== 'calc' && m.source === 'calc') {
        return withSourceDefaults({ ...m, source: patch.source === 'report' ? 'doctype' : 'report' }, { ...patch, aggregation: patch.source === 'report' ? 'sum' : 'count' })
    }
    if (patch.source === 'report' && m.source !== 'report') patch = { ...patch, breakdown: undefined, childDoctype: '', childFilters: '' }
    if (patch.source === 'report' && m.source !== 'report') {
        return {
            ...patch,
            reportFilters: m.reportFilters ?? blankReport.reportFilters,
            reportMode: m.reportMode || 'cell',
            aggregation: 'sum',
            rowFilters: m.rowFilters || [],
        }
    }
    if (patch.source === 'doctype' && m.source === 'report') return { ...patch, aggregation: 'count' }
    return patch
}

const deLabel = (de) => `${de.displayName}${de.code ? ` [${de.code}]` : ''}`

const PAGE_SIZE = 25

const Indicators = ({ ds, meta, onChange, baseUrl, creds, companies }) => {
    const mappings = ds.mappings
    const [query, setQuery] = useState('')
    const [page, setPage] = useState(0)
    const deName = (id) => meta.dataElements.find((d) => d.id === id)?.displayName || ''
    const q = query.trim().toLowerCase()
    // keep the original index of every mapping, so edits and removals hit the right one
    const visible = mappings
        .map((m, i) => ({ m, i }))
        .filter(
            ({ m }) =>
                !q ||
                [m.name, m.doctype, m.report, m.reportName, deName(m.dataElement)]
                    .filter(Boolean)
                    .some((t) => String(t).toLowerCase().includes(q))
        )
    const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
    const current = Math.min(page, pages - 1)
    const shown = visible.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
    // every data element x category option combo of this data set, so that none is forgotten
    const allPairs = meta.dataElements.flatMap((de) => de.cocs.map((coc) => ({ de, coc })))
    const mappedKeys = new Set(mappings.map((m) => `${m.dataElement}|${m.categoryOptionCombo}`))
    const missingPairs = allPairs.filter(({ de, coc }) => !mappedKeys.has(`${de.id}|${coc.id}`))
    const incomplete = mappings.filter((m) => !mappingReady(m)).length
    const addAllPairs = () => {
        onChange([
            ...mappings,
            ...missingPairs.map(({ de, coc }) => ({
                ...blank,
                name: coc.displayName && coc.displayName !== 'default' ? `${de.displayName} - ${coc.displayName}` : de.displayName,
                dataElement: de.id,
                categoryOptionCombo: coc.id,
            })),
        ])
        setQuery('')
        setPage(Math.floor(mappings.length / PAGE_SIZE))
    }
    const add = (item) => {
        onChange([...mappings, item])
        setQuery('')
        setPage(Math.floor(mappings.length / PAGE_SIZE)) // jump to the page with the new mapping
    }
    const set = (i, patch) =>
        onChange(mappings.map((m, idx) => (idx === i ? { ...m, ...patch } : m)))
    const cocsFor = (id) => meta.dataElements.find((d) => d.id === id)?.cocs || []

    return (
        <div className="section">
            <h2>Indicator mappings</h2>
            <p className="hint">
                Each mapping reads a number from ERPNext (a doctype or a report) and stores it in one DHIS2
                data element and category option combo. The period you send is applied automatically.
            </p>

            <div className="row" style={{ alignItems: 'center' }}>
                <Button disabled={!missingPairs.length} onClick={addAllPairs}>
                    Add all data elements &amp; category option combos ({missingPairs.length} missing)
                </Button>
                <Button
                    destructive
                    disabled={!incomplete}
                    onClick={() => {
                        if (window.confirm(`Remove the ${incomplete} mapping(s) that are not complete yet (no doctype/report chosen)?`))
                            onChange(mappings.filter(mappingReady))
                    }}
                >
                    Remove {incomplete} incomplete
                </Button>
                <span className="hint">
                    {allPairs.length - missingPairs.length} of {allPairs.length} data element / option combo
                    pairs of this data set have a mapping. Added rows still need an ERPNext doctype (and
                    filters) chosen; remove the ones you do not need.
                </span>
            </div>

            {mappings.length > PAGE_SIZE && (
                <div className="row" style={{ alignItems: 'flex-end' }}>
                    <InputField
                        label={`Search ${mappings.length} mappings (label, doctype, data element)`}
                        value={query}
                        onChange={({ value }) => {
                            setQuery(value || '')
                            setPage(0)
                        }}
                    />
                    <span className="hint">
                        {visible.length} match{visible.length === 1 ? '' : 'es'} · page {current + 1} of {pages}
                    </span>
                    <Button small disabled={current === 0} onClick={() => setPage(current - 1)}>
                        Previous
                    </Button>
                    <Button small disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
                        Next
                    </Button>
                </div>
            )}

            {shown.map(({ m, i }) => {
                const target = m.source === 'report' && m.reportMode === 'rows' ? null : m
                return (
                    <div className="card" key={i}>
                        <div className="row">
                            <InputField
                                label="Label"
                                value={m.name}
                                onChange={({ value }) => set(i, { name: value || '' })}
                            />
                        </div>
                        <MappingSource
                            mapping={m}
                            onChange={(patch) => set(i, withSourceDefaults(m, patch))}
                            baseUrl={baseUrl}
                            creds={creds}
                            companies={companies}
                            siblings={mappings
                                .filter((x, idx) => idx !== i && x.source !== 'calc' && x.name)
                                .map((x) => x.name)}
                        />
                        {(!m.source || m.source === 'doctype') && (
                            <BreakdownEditor
                                mapping={m}
                                onChange={(patch) => set(i, patch)}
                                cocs={cocsFor(m.dataElement)}
                                baseUrl={baseUrl}
                                creds={creds}
                            />
                        )}
                        <div className="label" style={{ marginTop: 12 }}>
                            DHIS2 target
                        </div>
                        {target ? (
                            <div className="row">
                                <SingleSelectField
                                    label="DHIS2 data element"
                                    selected={m.dataElement || ''}
                                    filterable
                                    onChange={({ selected }) => {
                                        const cocs = cocsFor(selected)
                                        set(i, {
                                            dataElement: selected,
                                            categoryOptionCombo: cocs.length === 1 ? cocs[0].id : '',
                                        })
                                    }}
                                >
                                    {meta.dataElements.map((de) => (
                                        <SingleSelectOption key={de.id} value={de.id} label={deLabel(de)} />
                                    ))}
                                </SingleSelectField>
                                {m.breakdown?.by ? (
                                    <p className="hint">The category option combos are chosen for each group in the split above.</p>
                                ) : (
                                <SingleSelectField
                                    label="Category option combo"
                                    selected={m.categoryOptionCombo || ''}
                                    disabled={!m.dataElement}
                                    onChange={({ selected }) => set(i, { categoryOptionCombo: selected })}
                                >
                                    {cocsFor(m.dataElement).map((c) => (
                                        <SingleSelectOption
                                            key={c.id}
                                            value={c.id}
                                            label={`${c.displayName}${c.code ? ` [${c.code}]` : ''}`}
                                        />
                                    ))}
                                </SingleSelectField>
                                )}
                            </div>
                        ) : (
                            <p className="hint">
                                The report decides the data elements: each row is matched to this data set's
                                data elements by the column chosen above.
                            </p>
                        )}
                        {target && (
                            <Checkbox
                                label="Helper only: do not send this to DHIS2 (it is used inside a calculation)"
                                checked={m.send === false}
                                onChange={({ checked }) => set(i, { send: checked ? false : undefined })}
                            />
                        )}
                        <div className="card-actions">
                            <Button
                                small
                                destructive
                                onClick={() => onChange(mappings.filter((_, idx) => idx !== i))}
                            >
                                Remove mapping
                            </Button>
                        </div>
                    </div>
                )
            })}

            <div className="row" style={{ alignItems: 'center' }}>
                <Button onClick={() => add({ ...blank })}>Add doctype mapping</Button>
                <Button onClick={() => add({ ...blankReport })}>Add report mapping</Button>
                <Button onClick={() => add({ ...blankCalc })}>Add calculation (ratio)</Button>
                <SingleSelectField
                    label="Or start from a healthcare template"
                    filterable
                    selected=""
                    onChange={({ selected }) =>
                        add({ ...blank, ...TEMPLATES[Number(selected)] })
                    }
                >
                    {TEMPLATES.map((t, idx) => (
                        <SingleSelectOption key={t.name} value={String(idx)} label={t.name} />
                    ))}
                </SingleSelectField>
            </div>
        </div>
    )
}

export default Indicators
