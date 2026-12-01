import { useDataQuery } from '@dhis2/app-runtime'
import { Button, Checkbox, InputField, MultiSelectField, MultiSelectOption, NoticeBox, SingleSelectField, SingleSelectOption, Tag } from '@dhis2/ui'
import React, { useMemo, useState } from 'react'
import { autoMatchUnits, facilityComplete, groupsQuery, rowsForUnits, setUnitCompany, unitsInGroups } from '../lib/groups.mjs'
import OrgUnitPicker from './OrgUnitPicker.jsx'

const Facilities = ({ ds, meta, roots, companies, companyErr, onChange }) => {
    const [pickIdx, setPickIdx] = useState(null)
    const [groupIds, setGroupIds] = useState([])
    const [groupSearch, setGroupSearch] = useState('')
    const [onlyOpen, setOnlyOpen] = useState(false)
    const [groupPage, setGroupPage] = useState(0)
    const { data: groupData, error: groupError } = useDataQuery(groupsQuery)
    const groups = groupData?.groups?.organisationUnitGroups || []

    const assigned = useMemo(
        () => new Map(meta.organisationUnits.map((o) => [o.id, o])),
        [meta]
    )

    const facilities = ds.facilities
    const set = (i, patch) =>
        onChange(facilities.map((f, idx) => (idx === i ? { ...f, ...patch } : f)))

    const addAllCompanies = () => {
        const have = new Set(facilities.map((f) => f.company))
        onChange([
            ...facilities,
            ...companies
                .filter((c) => !have.has(c))
                .map((company) => ({ company, orgUnit: '', orgUnitName: '', path: '' })),
        ])
    }

    const current = pickIdx !== null ? facilities[pickIdx] : null
    const unmapped = facilities.filter((f) => !facilityComplete(f)).length
    const inGroups = useMemo(
        () => unitsInGroups(groups, groupIds, meta.organisationUnits),
        [groups, groupIds, meta]
    )
    const newRows = useMemo(
        () => rowsForUnits(inGroups, facilities, companies, true),
        [inGroups, facilities, companies]
    )
    const unitCompany = useMemo(
        () => new Map(facilities.filter((f) => f.orgUnit).map((f) => [f.orgUnit, f.company])),
        [facilities]
    )
    const usedCompanies = useMemo(() => new Set(facilities.map((f) => f.company).filter(Boolean)), [facilities])
    const q = groupSearch.trim().toLowerCase()
    const listed = inGroups.filter(
        (u) =>
            (!onlyOpen || !unitCompany.get(u.id)) &&
            (!q || `${u.displayName || u.name} ${u.code || ''}`.toLowerCase().includes(q))
    )
    const GROUP_PAGE = 50
    const groupPages = Math.max(1, Math.ceil(listed.length / GROUP_PAGE))
    const groupPageNo = Math.min(groupPage, groupPages - 1)
    const listPage = listed.slice(groupPageNo * GROUP_PAGE, (groupPageNo + 1) * GROUP_PAGE)

    return (
        <div className="section">
            <h2>Facilities: ERPNext company → DHIS2 organisation unit</h2>
            <p className="hint">
                Pick the organisation unit by navigating the tree. Units not assigned to this data
                set are flagged, because DHIS2 rejects data for them.
            </p>
            <div className="filters">
                <div className="label">List the organisation units of a group and map their companies</div>
                {groupError ? (
                    <p className="hint bad">Could not load organisation unit groups: {groupError.message}</p>
                ) : (
                    <>
                        <MultiSelectField
                            label="Organisation unit groups (only units assigned to this data set are listed)"
                            filterable
                            selected={groupIds}
                            onChange={({ selected }) => {
                                setGroupIds(selected)
                                setGroupPage(0)
                            }}
                        >
                            {groups.map((g) => (
                                <MultiSelectOption key={g.id} value={g.id} label={g.displayName} />
                            ))}
                        </MultiSelectField>
                        {groupIds.length > 0 && (
                            <>
                                <div className="row" style={{ alignItems: 'flex-end' }}>
                                    <InputField
                                        label="Search the list"
                                        value={groupSearch}
                                        onChange={({ value }) => {
                                            setGroupSearch(value || '')
                                            setGroupPage(0)
                                        }}
                                    />
                                    <Checkbox
                                        label="Only units without a company"
                                        checked={onlyOpen}
                                        onChange={({ checked }) => {
                                            setOnlyOpen(checked)
                                            setGroupPage(0)
                                        }}
                                    />
                                    <Button
                                        disabled={!companies.length}
                                        onClick={() => onChange(autoMatchUnits(facilities, inGroups, companies))}
                                    >
                                        Match companies by name
                                    </Button>
                                    <Button
                                        disabled={!newRows.length}
                                        onClick={() => onChange([...facilities, ...newRows])}
                                    >
                                        Add all {newRows.length} unmapped unit{newRows.length === 1 ? '' : 's'} to the list below
                                    </Button>
                                </div>
                                <p className="hint">
                                    {inGroups.length} unit(s) in the selected groups;{' '}
                                    {inGroups.filter((u) => unitCompany.get(u.id)).length} have a company.
                                    Choosing a company here saves it straight into the facility list below.
                                </p>
                                <div className="scroll">
                                    <table className="results">
                                        <thead>
                                            <tr>
                                                <th>Organisation unit</th>
                                                <th>Code</th>
                                                <th>ERPNext company</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {listPage.map((u) => {
                                                const cur = unitCompany.get(u.id) || ''
                                                const options = companies.filter((c) => c === cur || !usedCompanies.has(c))
                                                return (
                                                    <tr key={u.id}>
                                                        <td>{u.displayName || u.name}</td>
                                                        <td className="mono">{u.code || ''}</td>
                                                        <td>
                                                            {companies.length ? (
                                                                <SingleSelectField
                                                                    dense
                                                                    filterable
                                                                    clearable
                                                                    clearText="No company"
                                                                    selected={options.includes(cur) ? cur : ''}
                                                                    onChange={({ selected }) =>
                                                                        onChange(setUnitCompany(facilities, u, selected || ''))
                                                                    }
                                                                >
                                                                    {options.map((c) => (
                                                                        <SingleSelectOption key={c} value={c} label={c} />
                                                                    ))}
                                                                </SingleSelectField>
                                                            ) : (
                                                                <InputField
                                                                    dense
                                                                    value={cur}
                                                                    placeholder="Company name"
                                                                    onChange={({ value }) =>
                                                                        onChange(setUnitCompany(facilities, u, value || ''))
                                                                    }
                                                                />
                                                            )}
                                                        </td>
                                                    </tr>
                                                )
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                                <div className="card-actions">
                                    <Button small disabled={groupPageNo === 0} onClick={() => setGroupPage(groupPageNo - 1)}>
                                        Previous
                                    </Button>
                                    <span className="hint">
                                        {listed.length} shown · page {groupPageNo + 1} of {groupPages}
                                    </span>
                                    <Button small disabled={groupPageNo >= groupPages - 1} onClick={() => setGroupPage(groupPageNo + 1)}>
                                        Next
                                    </Button>
                                </div>
                            </>
                        )}
                    </>
                )}
            </div>
            {companyErr && (
                <NoticeBox warning title="Could not list ERPNext companies">
                    {companyErr}. You can type the company name manually.
                </NoticeBox>
            )}
            {facilities.map((f, i) => {
                const ou = assigned.get(f.orgUnit)
                const name = ou?.displayName || f.orgUnitName
                return (
                    <div className="row" key={i}>
                        {companies.length ? (
                            <SingleSelectField
                                label="ERPNext company"
                                selected={companies.includes(f.company) ? f.company : ''}
                                onChange={({ selected }) => set(i, { company: selected })}
                            >
                                {companies.map((c) => (
                                    <SingleSelectOption key={c} value={c} label={c} />
                                ))}
                            </SingleSelectField>
                        ) : (
                            <InputField
                                label="ERPNext company"
                                value={f.company || ''}
                                onChange={({ value }) => set(i, { company: value || '' })}
                            />
                        )}
                        <div className="ou-cell">
                            <div className="ou-label">
                                {f.orgUnit ? (
                                    <>
                                        <strong>{name || f.orgUnit}</strong>
                                        {ou?.code && <span className="hint"> · {ou.code}</span>}
                                        {!ou && <Tag negative>Not assigned to this data set</Tag>}
                                    </>
                                ) : (
                                    <span className="hint">No organisation unit selected</span>
                                )}
                            </div>
                            <Button small onClick={() => setPickIdx(i)}>
                                {f.orgUnit ? 'Change…' : 'Browse…'}
                            </Button>
                        </div>
                        <Button
                            small
                            destructive
                            onClick={() => onChange(facilities.filter((_, idx) => idx !== i))}
                        >
                            Remove
                        </Button>
                    </div>
                )
            })}
            <div className="card-actions">
                <Button
                    onClick={() =>
                        onChange([...facilities, { company: '', orgUnit: '', orgUnitName: '', path: '' }])
                    }
                >
                    Add facility
                </Button>
                {companies.length > 0 && (
                    <Button onClick={addAllCompanies}>Add all ERPNext companies</Button>
                )}
                <Button
                    destructive
                    disabled={!unmapped}
                    onClick={() => {
                        if (
                            window.confirm(
                                `Remove the ${unmapped} facility row(s) that have no company or no organisation unit?`
                            )
                        )
                            onChange(facilities.filter(facilityComplete))
                    }}
                >
                    Remove {unmapped} unmapped
                </Button>
            </div>

            {current && (
                <OrgUnitPicker
                    roots={roots}
                    groups={groups}
                    units={meta.organisationUnits}
                    currentPath={assigned.get(current.orgUnit)?.path || current.path}
                    onClose={() => setPickIdx(null)}
                    onPick={(p) => {
                        set(pickIdx, { orgUnit: p.id, orgUnitName: p.displayName, path: p.path })
                        setPickIdx(null)
                    }}
                />
            )}
        </div>
    )
}

export default Facilities
