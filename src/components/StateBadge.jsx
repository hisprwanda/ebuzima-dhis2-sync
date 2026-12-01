import React from 'react'

const LABELS = {
    success: 'Success',
    warning: 'Partly sent',
    failed: 'Failed',
}

const StateBadge = ({ state, dryRun }) => (
    <span className={`badge badge-${state}`}>
        {LABELS[state] || state}
        {dryRun ? ' · dry run' : ''}
    </span>
)

export default StateBadge
