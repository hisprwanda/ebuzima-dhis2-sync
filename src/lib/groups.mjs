// Helpers for picking organisation units through organisation unit groups.

export const groupsQuery = {
    groups: {
        resource: 'organisationUnitGroups',
        params: { fields: 'id,displayName,organisationUnits[id]', paging: false },
    },
}

const norm = (s) =>
    String(s || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()

// The ERPNext company whose name equals the organisation unit's name (ignoring case and punctuation);
// '' when there is none or when several would fit.
export function matchCompany(unitName, companies) {
    const n = norm(unitName)
    if (!n) return ''
    const hits = (companies || []).filter((c) => norm(c) === n)
    return hits.length === 1 ? hits[0] : ''
}

// Org units of this data set that belong to any of the chosen groups.
export function unitsInGroups(groups, groupIds, dataSetUnits) {
    const ids = new Set()
    for (const g of groups || []) if (groupIds.includes(g.id)) for (const o of g.organisationUnits || []) ids.add(o.id)
    return dataSetUnits.filter((u) => ids.has(u.id))
}

// New facility rows for the units not mapped yet; the company is filled in when its name matches.
export function rowsForUnits(units, existing, companies, matchByName = true) {
    const mapped = new Set(existing.map((f) => f.orgUnit).filter(Boolean))
    const takenCompanies = new Set(existing.map((f) => f.company).filter(Boolean))
    const rows = []
    for (const u of units) {
        if (mapped.has(u.id)) continue
        let company = matchByName ? matchCompany(u.displayName || u.name, companies) : ''
        if (company && takenCompanies.has(company)) company = '' // each company is mapped once
        if (company) takenCompanies.add(company)
        rows.push({ company, orgUnit: u.id, orgUnitName: u.displayName || u.name, path: u.path || '' })
    }
    return rows
}

// '/a/b/c' => ['/a', '/a/b', '/a/b/c']; for the picker to show a unit together with its parents.
export function pathsWithAncestors(paths) {
    const out = new Set()
    for (const p of paths) {
        const parts = String(p || '').split('/').filter(Boolean)
        parts.forEach((_, i) => out.add('/' + parts.slice(0, i + 1).join('/')))
    }
    return [...out]
}

// Set (or clear) the company of one organisation unit in the facility list.
// A unit without a row gets one when a company is chosen; clearing keeps the row with an empty company.
export function setUnitCompany(facilities, unit, company) {
    const has = facilities.some((f) => f.orgUnit === unit.id)
    if (has) return facilities.map((f) => (f.orgUnit === unit.id ? { ...f, company } : f))
    if (!company) return facilities
    return [...facilities, { company, orgUnit: unit.id, orgUnitName: unit.displayName || unit.name, path: unit.path || '' }]
}

// Fill the units whose company is still empty from matching names; never overwrites a chosen company
// and uses each company once.
export function autoMatchUnits(facilities, units, companies) {
    let out = facilities
    const taken = new Set(facilities.map((f) => f.company).filter(Boolean))
    for (const u of units) {
        const row = out.find((f) => f.orgUnit === u.id)
        if (row && row.company) continue
        const company = matchCompany(u.displayName || u.name, companies)
        if (!company || taken.has(company)) continue
        taken.add(company)
        out = setUnitCompany(out, u, company)
    }
    return out
}

// A facility row is complete when it has both an ERPNext company and an organisation unit.
export const facilityComplete = (f) => !!(f.company && f.orgUnit)
