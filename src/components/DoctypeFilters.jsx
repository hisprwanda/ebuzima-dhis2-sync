import { Button, TextAreaField } from '@dhis2/ui'
import React, { useEffect, useMemo, useState } from 'react'
import { OPERATORS, parseFilters, serializeFilters } from '../lib/filters.mjs'
import FilterBuilder from './FilterBuilder.jsx'

// Doctype filters: a visual builder over the stored JSON string, with an "advanced" JSON editor.
// The period's date range and the company are added automatically and are not shown here.
const DoctypeFilters = ({ value, onChange, fields }) => {
    const types = useMemo(
        () => Object.fromEntries((fields || []).map((f) => [f.fieldname, f.fieldtype])),
        [fields]
    )
    const [advanced, setAdvanced] = useState(() => !!parseFilters(value).raw)
    const [rows, setRows] = useState(() => parseFilters(value).rows || [])

    // follow outside changes (templates, import, switching mapping)
    useEffect(() => {
        const parsed = parseFilters(value)
        if (parsed.raw) setAdvanced(true)
        else if (serializeFilters(rows, types) !== (value || '')) setRows(parsed.rows)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value])

    return (
        <div className="filters">
            <div className="label">Extra filters</div>
            {advanced ? (
                <TextAreaField
                    rows={3}
                    value={value || ''}
                    placeholder='[["status","=","Completed"]]'
                    helpText='JSON array of [field, operator, value].'
                    onChange={({ value: v }) => onChange(v || '')}
                />
            ) : (
                <FilterBuilder
                    rows={rows}
                    fields={fields}
                    ops={OPERATORS}
                    noValueOps={[]}
                    valueChoices={{ is: ['set', 'not set'] }}
                    onRows={(r) => {
                        setRows(r)
                        onChange(serializeFilters(r, types))
                    }}
                />
            )}
            <div className="card-actions">
                <Button small secondary onClick={() => setAdvanced(!advanced)}>
                    {advanced ? 'Use the filter builder' : 'Edit as JSON'}
                </Button>
            </div>
        </div>
    )
}

export default DoctypeFilters
