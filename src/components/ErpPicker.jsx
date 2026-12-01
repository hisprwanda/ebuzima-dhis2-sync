import { InputField, SingleSelectField, SingleSelectOption } from '@dhis2/ui'
import React, { useEffect, useState } from 'react'

// Searchable select that browses ERPNext. `fetchOptions(text)` resolves to
// [{ value, label, description }]. When ERPNext cannot be browsed (no credentials, no permission,
// network/CORS), it turns into a plain text box so the name can still be typed.
const ErpPicker = ({ label, value, onChange, fetchOptions, deps = [], disabled, help }) => {
    const [options, setOptions] = useState([])
    const [filter, setFilter] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState(null)

    useEffect(() => {
        if (disabled) return undefined
        let alive = true
        setLoading(true)
        const t = setTimeout(
            () => {
                fetchOptions(filter)
                    .then((o) => {
                        if (!alive) return
                        setOptions(o)
                        setError(null)
                    })
                    .catch((e) => alive && setError(e.message))
                    .finally(() => alive && setLoading(false))
            },
            filter ? 300 : 0
        )
        return () => {
            alive = false
            clearTimeout(t)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [filter, disabled, ...deps])

    if (disabled || error) {
        return (
            <InputField
                label={label}
                value={value || ''}
                onChange={({ value: v }) => onChange(v || '')}
                warning={!!error}
                helpText={help}
                validationText={
                    error
                        ? `Could not browse ERPNext (${error.slice(0, 120)}). Type the name instead.`
                        : 'Add the ERPNext URL and API keys on the Connection tab to browse. You can type the name.'
                }
            />
        )
    }

    const known = options.some((o) => o.value === value)
    const list = value && !known ? [{ value, label: value }, ...options] : options
    return (
        <SingleSelectField
            label={label}
            selected={value || ''}
            filterable
            filterValue={filter}
            onFilterChange={({ value: v }) => setFilter(v || '')}
            loading={loading}
            noMatchText="No match in ERPNext"
            helpText={help}
            onChange={({ selected }) => onChange(selected)}
        >
            {list.map((o) => (
                <SingleSelectOption
                    key={o.value}
                    value={o.value}
                    label={o.description ? `${o.label} · ${o.description}` : o.label}
                />
            ))}
        </SingleSelectField>
    )
}

export default ErpPicker
