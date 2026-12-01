import { Button, InputField, SingleSelectField, SingleSelectOption, TextAreaField } from '@dhis2/ui'
import React, { useState } from 'react'
import { TOKENS } from '../lib/report.mjs'

const parse = (text) => {
    const t = (text || '').trim()
    if (!t) return { rows: [] }
    try {
        const o = JSON.parse(t)
        if (!o || typeof o !== 'object' || Array.isArray(o)) return { raw: true }
        return { rows: Object.entries(o).map(([key, v]) => ({ key, value: typeof v === 'string' ? v : JSON.stringify(v) })) }
    } catch (e) {
        return { raw: true }
    }
}

const serialize = (rows) => {
    const o = {}
    for (const r of rows) if (r.key) o[r.key] = r.value
    return Object.keys(o).length ? JSON.stringify(o) : ''
}

const SUGGESTIONS = [
    ['company', '{company}'],
    ['from_date', '{from_date}'],
    ['to_date', '{to_date}'],
]

// Filters passed to an ERPNext report: name -> value, where a value may contain tokens such as
// {company}, {from_date}, {to_date}, {period}, {year} that are filled in for every run.
const ReportFilters = ({ value, onChange }) => {
    const [advanced, setAdvanced] = useState(() => !!parse(value).raw)
    const parsed = parse(value)
    const rows = parsed.rows || []
    const setRows = (r) => onChange(serialize(r))
    const set = (i, patch) => setRows(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)))

    return (
        <div className="filters">
            <div className="label">Report filters</div>
            <p className="hint" style={{ marginTop: 0 }}>
                The filter names must match the ones the report defines. Tokens {TOKENS.join(' ')} are
                replaced for each facility and period.
            </p>
            {advanced || parsed.raw ? (
                <TextAreaField
                    rows={3}
                    value={value || ''}
                    placeholder='{"company":"{company}","from_date":"{from_date}","to_date":"{to_date}"}'
                    onChange={({ value: v }) => onChange(v || '')}
                />
            ) : (
                <>
                    {rows.map((r, i) => (
                        <div className="row filter-row" key={i}>
                            <InputField
                                label="Filter name"
                                value={r.key}
                                onChange={({ value: v }) => set(i, { key: v || '' })}
                            />
                            <InputField
                                label="Value"
                                value={r.value}
                                onChange={({ value: v }) => set(i, { value: v || '' })}
                            />
                            <SingleSelectField
                                label="Insert token"
                                selected=""
                                onChange={({ selected }) => set(i, { value: selected })}
                            >
                                {TOKENS.map((t) => (
                                    <SingleSelectOption key={t} value={t} label={t} />
                                ))}
                            </SingleSelectField>
                            <div style={{ flex: '0 0 auto', minWidth: 0 }}>
                                <Button small destructive onClick={() => setRows(rows.filter((_, idx) => idx !== i))}>
                                    Remove
                                </Button>
                            </div>
                        </div>
                    ))}
                    <div className="card-actions">
                        <Button small onClick={() => setRows([...rows, { key: '', value: '' }])}>
                            Add filter
                        </Button>
                        {rows.length === 0 && (
                            <Button
                                small
                                onClick={() => setRows(SUGGESTIONS.map(([key, v]) => ({ key, value: v })))}
                            >
                                Add company + date range
                            </Button>
                        )}
                    </div>
                </>
            )}
            <div className="card-actions">
                <Button small secondary onClick={() => setAdvanced(!advanced)}>
                    {advanced ? 'Use the filter list' : 'Edit as JSON'}
                </Button>
            </div>
        </div>
    )
}

export default ReportFilters
