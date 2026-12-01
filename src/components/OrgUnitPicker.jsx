import {
    Button,
    ButtonStrip,
    CircularLoader,
    Modal,
    ModalActions,
    ModalContent,
    ModalTitle,
    OrganisationUnitTree,
    SingleSelectField,
    SingleSelectOption,
} from '@dhis2/ui'
import React, { useMemo, useState } from 'react'
import { pathsWithAncestors } from '../lib/groups.mjs'

// All ancestor paths of '/a/b/c' => ['/a', '/a/b'] so the tree opens down to the selection.
const ancestors = (path) => {
    if (!path) return undefined
    const parts = path.split('/').filter(Boolean)
    return parts.slice(0, -1).map((_, i) => '/' + parts.slice(0, i + 1).join('/'))
}

// groups: [{ id, displayName, organisationUnits: [{ id }] }]; units: the selectable units with their paths.
const OrgUnitPicker = ({ roots, currentPath, onClose, onPick, groups = [], units = [] }) => {
    const [picked, setPicked] = useState(null)
    const [groupId, setGroupId] = useState('')
    const filter = useMemo(() => {
        const g = groups.find((x) => x.id === groupId)
        if (!g) return undefined
        const ids = new Set((g.organisationUnits || []).map((o) => o.id))
        return pathsWithAncestors(units.filter((u) => ids.has(u.id)).map((u) => u.path))
    }, [groupId, groups, units])
    const selectedPath = picked?.path || currentPath

    return (
        <Modal position="top" large onClose={onClose}>
            <ModalTitle>Select an organisation unit</ModalTitle>
            <ModalContent>
                {groups.length > 0 && (
                    <SingleSelectField
                        label="Only show units in the group"
                        filterable
                        clearable
                        clearText="All units"
                        selected={groupId}
                        onChange={({ selected }) => setGroupId(selected || '')}
                    >
                        {groups.map((g) => (
                            <SingleSelectOption key={g.id} value={g.id} label={g.displayName} />
                        ))}
                    </SingleSelectField>
                )}
                {filter && filter.length === 0 && <p className="hint">No unit of this data set is in that group.</p>}
                {roots.length === 0 ? (
                    <CircularLoader />
                ) : (
                    <OrganisationUnitTree
                        roots={roots}
                        singleSelection
                        selected={selectedPath ? [selectedPath] : []}
                        filter={filter && filter.length ? filter : undefined}
                        initiallyExpanded={ancestors(selectedPath)}
                        onChange={({ id, displayName, path }) =>
                            setPicked({ id, displayName, path })
                        }
                    />
                )}
                {picked && (
                    <p className="hint">
                        Selected: <strong>{picked.displayName}</strong>
                    </p>
                )}
            </ModalContent>
            <ModalActions>
                <ButtonStrip>
                    <Button secondary onClick={onClose}>
                        Cancel
                    </Button>
                    <Button primary disabled={!picked} onClick={() => onPick(picked)}>
                        Use this unit
                    </Button>
                </ButtonStrip>
            </ModalActions>
        </Modal>
    )
}

export default OrgUnitPicker
