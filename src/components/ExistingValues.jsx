import { SingleSelectField, SingleSelectOption } from '@dhis2/ui'
import React from 'react'
import { EXISTING_MODES, existingMode } from '../lib/sync.mjs'

// What to do with values that already exist in DHIS2 (saved per data set; the scheduled runner obeys it too).
const ExistingValues = ({ ds, onChange }) => (
    <div>
        <SingleSelectField
            label="When a value already exists in DHIS2"
            selected={existingMode(ds)}
            onChange={({ selected }) => onChange({ existing: selected })}
        >
            {EXISTING_MODES.map((m) => (
                <SingleSelectOption key={m.value} value={m.value} label={m.label} />
            ))}
        </SingleSelectField>
        <p className="hint">
            {existingMode(ds) === 'own' &&
                'Values that someone typed or imported with another account are never changed. Values this account sent earlier are updated when ERPNext gives a new number. Save the settings to apply this to scheduled runs.'}
            {existingMode(ds) === 'keep' &&
                'Only missing values are added. Nothing in DHIS2 is ever changed, so corrections in ERPNext are not sent again.'}
            {existingMode(ds) === 'update' &&
                'Every value is written, replacing what is in DHIS2, including values entered by other users.'}
        </p>
    </div>
)

export default ExistingValues
