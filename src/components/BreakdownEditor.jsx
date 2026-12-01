import { Button, InputField, SingleSelectField, SingleSelectOption } from '@dhis2/ui'
import React from 'react'
import { bucketLabel } from '../lib/advanced.mjs'
import { DATE_TYPES } from '../lib/erpnext.mjs'
import { erpReady, useDoctypeFields } from '../lib/useErp.js'
import { FieldSelect } from './MappingSource.jsx'

const SEX = [['Male'], ['Female']]
const AGE = [
    { min: 0, max: 4 },
    { min: 5, max: 14 },
    { min: 15, max: 49 },
    { min: 50, max: '' },
]

// The combo whose name matches a bucket (“Female” → combo “Female”), or '' when unsure.
export function suggestCoc(label, cocs) {
    const l = String(label).trim().toLowerCase()
    if (!l) return ''
    const exact = cocs.filter((c) => c.displayName.trim().toLowerCase() === l)
    if (exact.length === 1) return exact[0].id
    const part = cocs.filter((c) => c.displayName.toLowerCase().includes(l))
    return part.length === 1 ? part[0].id : ''
}

// Split one mapping into several DHIS2 category option combos: by the value of a field (sex, status…) or by
// age group. Each bucket is one data value per facility.
const BreakdownEditor = ({ mapping: m, onChange, cocs, baseUrl, creds }) => {
    const bd = m.breakdown || null
    const live = erpReady(baseUrl, creds)
    const { fields } = useDoctypeFields(baseUrl, creds, m.doctype)
    const { fields: patientFields } = useDoctypeFields(baseUrl, creds, bd?.source === 'patient' && live ? bd.patientDoctype || 'Patient' : '')
    const buckets = bd?.buckets || []
    const set = (patch) => onChange({ breakdown: { ...bd, ...patch } })
    const setBucket = (i, patch) => set({ buckets: buckets.map((b, idx) => (idx === i ? { ...b, ...patch } : b)) })
    const withCoc = (b) => ({ ...b, categoryOptionCombo: suggestCoc(bucketLabel(b, bd.by), cocs) })

    const start = (by) => {
        if (!by) return onChange({ breakdown: undefined })
        onChange({
            breakdown: {
                by,
                source: 'self',
                field: by === 'field' ? 'patient_sex' : '',
                dobField: by === 'age' ? 'dob' : '',
                patientField: 'patient',
                patientDoctype: 'Patient',
                buckets: [],
            },
        })
    }

    return (
        <div className="filters">
            <div className="label">Split into several category option combos (optional)</div>
            <div className="row">
                <SingleSelectField
                    label="Split by"
                    selected={bd?.by || 'none'}
                    onChange={({ selected }) => start(selected === 'none' ? '' : selected)}
                >
                    <SingleSelectOption value="none" label="No split: one value per facility" />
                    <SingleSelectOption value="field" label="The value of a field (sex, status, …)" />
                    <SingleSelectOption value="age" label="Age group" />
                </SingleSelectField>
                {bd && (
                    <SingleSelectField
                        label={bd.by === 'age' ? 'Date of birth is on' : 'The field is on'}
                        selected={bd.source || 'self'}
                        onChange={({ selected }) => set({ source: selected })}
                    >
                        <SingleSelectOption value="self" label={`This doctype (${m.doctype || 'the records'}) - fast`} />
                        <SingleSelectOption value="patient" label="The patient record - reads the records one by one" />
                    </SingleSelectField>
                )}
            </div>
            {bd && (
                <div className="row">
                    {bd.by === 'field' ? (
                        <FieldSelect
                            label={bd.source === 'patient' ? 'Patient field' : 'Field'}
                            value={bd.field}
                            fields={bd.source === 'patient' ? patientFields : fields}
                            filter={() => true}
                            onChange={(field) => set({ field })}
                        />
                    ) : (
                        <FieldSelect
                            label="Date of birth field"
                            value={bd.dobField}
                            fields={bd.source === 'patient' ? patientFields : fields}
                            filter={(f) => DATE_TYPES.includes(f.fieldtype)}
                            onChange={(dobField) => set({ dobField })}
                        />
                    )}
                    {bd.source === 'patient' && (
                        <FieldSelect
                            label="Field linking to the patient"
                            value={bd.patientField}
                            fields={fields}
                            filter={(f) => f.fieldtype === 'Link'}
                            onChange={(patientField) => set({ patientField })}
                        />
                    )}
                </div>
            )}
            {bd && (
                <>
                    {buckets.map((b, i) => (
                        <div className="row" key={i} style={{ alignItems: 'flex-end' }}>
                            {bd.by === 'field' ? (
                                <InputField
                                    label="Value"
                                    value={String(b.value ?? '')}
                                    onChange={({ value }) => setBucket(i, { value: value || '' })}
                                />
                            ) : (
                                <>
                                    <InputField
                                        label="Age from (years)"
                                        type="number"
                                        min="0"
                                        value={String(b.min ?? '')}
                                        onChange={({ value }) => setBucket(i, { min: value === '' ? '' : Number(value) })}
                                    />
                                    <InputField
                                        label="to (empty = no limit)"
                                        type="number"
                                        min="0"
                                        value={String(b.max ?? '')}
                                        onChange={({ value }) => setBucket(i, { max: value === '' ? '' : Number(value) })}
                                    />
                                </>
                            )}
                            <SingleSelectField
                                label={`Category option combo for ${bucketLabel(b, bd.by) || 'this group'}`}
                                selected={b.categoryOptionCombo || ''}
                                disabled={!m.dataElement}
                                onChange={({ selected }) => setBucket(i, { categoryOptionCombo: selected })}
                            >
                                {cocs.map((c) => (
                                    <SingleSelectOption key={c.id} value={c.id} label={`${c.displayName}${c.code ? ` [${c.code}]` : ''}`} />
                                ))}
                            </SingleSelectField>
                            <Button small destructive onClick={() => set({ buckets: buckets.filter((_, idx) => idx !== i) })}>
                                Remove
                            </Button>
                        </div>
                    ))}
                    <div className="card-actions">
                        <Button small onClick={() => set({ buckets: [...buckets, bd.by === 'age' ? { min: 0, max: '', categoryOptionCombo: '' } : { value: '', categoryOptionCombo: '' }] })}>
                            Add group
                        </Button>
                        {bd.by === 'field' && (
                            <Button small onClick={() => set({ buckets: SEX.map(([value]) => withCoc({ value })) })}>
                                Male / Female
                            </Button>
                        )}
                        {bd.by === 'age' && (
                            <Button small onClick={() => set({ buckets: AGE.map((a) => withCoc(a)) })}>
                                0-4, 5-14, 15-49, 50+
                            </Button>
                        )}
                        <Button small secondary disabled={!buckets.length || !cocs.length} onClick={() => set({ buckets: buckets.map((b) => ({ ...b, categoryOptionCombo: b.categoryOptionCombo || suggestCoc(bucketLabel(b, bd.by), cocs) })) })}>
                            Match combos by name
                        </Button>
                    </div>
                    <p className="hint">
                        Choose the DHIS2 data element first. Records that fit no group (for example a missing date
                        of birth) are left out. Age is counted on the last day of the period.
                        {bd.source === 'self' && bd.by === 'age' ? ' This needs a date of birth stored on the same doctype.' : ''}
                    </p>
                </>
            )}
        </div>
    )
}

export default BreakdownEditor
