import { Button, InputField, SingleSelectField, SingleSelectOption } from '@dhis2/ui'
import React from 'react'

// Rows of "field  operator  value". Generic: used for ERPNext doctype filters and for the row
// filters of a report. `fields` = [{ fieldname, label, fieldtype, options }] or null (typed).
const FilterBuilder = ({ rows, onRows, fields, ops, noValueOps = [], valueChoices = {} }) => {
    const set = (i, patch) => onRows(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)))
    const byName = Object.fromEntries((fields || []).map((f) => [f.fieldname, f]))

    const choicesFor = (r) => {
        const f = byName[r.field]
        if (valueChoices[r.op]) return valueChoices[r.op]
        if (f?.fieldtype === 'Select' && f.options && (r.op === '=' || r.op === '!=')) {
            return f.options.split('\n').filter(Boolean)
        }
        if (f?.fieldtype === 'Check') return ['1', '0']
        return null
    }

    return (
        <div>
            {rows.map((r, i) => {
                const choices = choicesFor(r)
                const hideValue = noValueOps.includes(r.op)
                return (
                    <div className="row filter-row" key={i}>
                        {fields ? (
                            <SingleSelectField
                                label="Field"
                                selected={r.field || ''}
                                filterable
                                onChange={({ selected }) => set(i, { field: selected, value: '', num: false })}
                            >
                                {r.field && !byName[r.field] && (
                                    <SingleSelectOption value={r.field} label={r.field} />
                                )}
                                {fields.map((f) => (
                                    <SingleSelectOption
                                        key={f.fieldname}
                                        value={f.fieldname}
                                        label={`${f.label} (${f.fieldname})`}
                                    />
                                ))}
                            </SingleSelectField>
                        ) : (
                            <InputField
                                label="Field"
                                value={r.field || ''}
                                onChange={({ value }) => set(i, { field: value || '' })}
                            />
                        )}
                        <SingleSelectField
                            label="Operator"
                            selected={r.op || ops[0]}
                            onChange={({ selected }) => set(i, { op: selected })}
                        >
                            {ops.map((o) => (
                                <SingleSelectOption key={o} value={o} label={o} />
                            ))}
                        </SingleSelectField>
                        {hideValue ? (
                            <div />
                        ) : choices ? (
                            <SingleSelectField
                                label="Value"
                                selected={choices.includes(r.value) ? r.value : ''}
                                onChange={({ selected }) => set(i, { value: selected })}
                            >
                                {choices.map((c) => (
                                    <SingleSelectOption key={c} value={c} label={c} />
                                ))}
                            </SingleSelectField>
                        ) : (
                            <InputField
                                label={r.op === 'in' || r.op === 'not in' ? 'Values (comma separated)' : 'Value'}
                                value={r.value ?? ''}
                                onChange={({ value }) => set(i, { value: value || '' })}
                            />
                        )}
                        <div style={{ flex: '0 0 auto', minWidth: 0 }}>
                            <Button small destructive onClick={() => onRows(rows.filter((_, idx) => idx !== i))}>
                                Remove
                            </Button>
                        </div>
                    </div>
                )
            })}
            <Button small onClick={() => onRows([...rows, { field: '', op: ops[0], value: '' }])}>
                Add condition
            </Button>
        </div>
    )
}

export default FilterBuilder
