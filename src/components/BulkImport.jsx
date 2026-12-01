import {
    Button,
    Checkbox,
    NoticeBox,
    SingleSelectField,
    SingleSelectOption,
    TextAreaField,
} from '@dhis2/ui'
import React, { useState } from 'react'
import { AGGREGATIONS } from '../lib/advanced.mjs'
import { normKey, parseCsv } from '../lib/csv.mjs'
import { downloadText, readFileText } from '../lib/download.js'
import { facilitiesTemplate, indicatorsTemplate } from '../lib/exports.mjs'
import { findBy, SCHEMES } from '../lib/match.mjs'
import { blank } from './Indicators.jsx'

const str = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v).trim())

// First present column among `keys` (already normalised); returns undefined when none exist.
const col = (row, keys) => {
    const k = keys.find((x) => x in row)
    return k === undefined ? undefined : str(row[k])
}

export function toRows(text) {
    const t = text.trim()
    if (!t) return []
    if (t[0] === '[' || t[0] === '{') {
        let json = JSON.parse(t)
        if (!Array.isArray(json)) json = json.facilities || json.mappings || json.dataset?.facilities || []
        return json.map((o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [normKey(k), v])))
    }
    return parseCsv(t).rows
}

export function matchFacilities(rows, meta, by) {
    return rows.map((row, i) => {
        const company = col(row, ['company', 'erpnextcompany', 'erpcompany', 'facility', 'erpnext']) || ''
        const key = col(row, [
            `orgunit${by.toLowerCase()}`,
            'orgunit',
            'organisationunit',
            'dhis2orgunit',
            'dhis2',
        ])
        if (!company) return { line: i + 2, label: '(no company)', error: 'Missing company' }
        const r = findBy(meta.organisationUnits, key, by)
        if (r.error)
            return { line: i + 2, label: company, error: `${r.error} among this data set's org units` }
        return {
            line: i + 2,
            label: `${company} → ${r.item.displayName}`,
            value: { company, orgUnit: r.item.id, orgUnitName: r.item.displayName, path: r.item.path },
        }
    })
}

export function matchIndicators(rows, meta, by, cocBy) {
    return rows.map((row, i) => {
        const label = col(row, ['label', 'name', 'indicator']) || ''
        const fail = (error) => ({ line: i + 2, label: label || `row ${i + 2}`, error })
        const doctype = col(row, ['doctype']) || ''
        if (!doctype) return fail('Missing doctype')
        const aggregation = (col(row, ['aggregation']) || 'count').toLowerCase()
        if (!AGGREGATIONS.some((a) => a.value === aggregation))
            return fail(`Aggregation must be one of: ${AGGREGATIONS.map((a) => a.value).join(', ')}`)
        const sumField = col(row, ['sumfield']) || ''
        if (aggregation === 'sum' && !sumField) return fail('sum needs a sumField')
        const startField = col(row, ['startfield']) || ''
        const endField = col(row, ['endfield']) || ''
        if (aggregation === 'beddays' && !startField) return fail('beddays needs a startField (admission date)')
        const minCountRaw = col(row, ['mincount']) || ''
        const minCount = minCountRaw === '' ? undefined : Number(minCountRaw)
        if (aggregation === 'atleast' && !(minCount >= 1)) return fail('atleast needs minCount (1 or more)')
        const childDoctype = col(row, ['childdoctype']) || ''
        const childFilters = col(row, ['childfilters']) || ''
        if (childDoctype) {
            try {
                if (!Array.isArray(JSON.parse(childFilters))) return fail('childFilters must be a JSON array')
            } catch (e) {
                return fail('childFilters are not valid JSON (needed with childDoctype)')
            }
        }
        const filters = col(row, ['filters']) || ''
        if (filters) {
            try {
                if (!Array.isArray(JSON.parse(filters))) return fail('Filters must be a JSON array')
            } catch (e) {
                return fail('Filters are not valid JSON')
            }
        }
        const deKey = col(row, [`dataelement${by.toLowerCase()}`, 'dataelement', 'dhis2dataelement'])
        const de = findBy(meta.dataElements, deKey, by)
        if (de.error) return fail(`Data element: ${de.error} in this data set`)
        const cocKey = col(row, [
            `categoryoptioncombo${cocBy.toLowerCase()}`,
            'categoryoptioncombo',
            'coc',
            'disaggregation',
        ])
        let coc
        if (!cocKey) {
            if (de.item.cocs.length === 1) coc = de.item.cocs[0]
            else return fail('Category option combo is required (data element has several)')
        } else {
            const r = findBy(de.item.cocs, cocKey, cocBy)
            if (r.error) return fail(`Category option combo: ${r.error}`)
            coc = r.item
        }
        const dateField = col(row, ['datefield']) || ''
        if ((aggregation === 'new' || aggregation === 'repeat') && !dateField) return fail(`${aggregation} needs a dateField`)
        const companyField = col(row, ['companyfield'])
        return {
            line: i + 2,
            label: `${label || doctype} → ${de.item.displayName} / ${coc.displayName}`,
            value: {
                ...blank,
                name: label,
                doctype,
                dateField,
                companyField: companyField === undefined ? 'company' : companyField,
                aggregation,
                sumField,
                filters,
                ...(col(row, ['entityfield']) ? { entityField: col(row, ['entityfield']) } : {}),
                ...(minCount !== undefined ? { minCount } : {}),
                ...(startField ? { startField } : {}),
                ...(endField ? { endField } : {}),
                ...(childDoctype ? { childDoctype, childFilters } : {}),
                dataElement: de.item.id,
                categoryOptionCombo: coc.id,
            },
        }
    })
}

const BulkImport = ({ ds, meta, onFacilities, onMappings }) => {
    const [kind, setKind] = useState('facilities')
    const [by, setBy] = useState('CODE')
    const [cocBy, setCocBy] = useState('NAME')
    const [replace, setReplace] = useState(false)
    const [text, setText] = useState('')
    const [parsed, setParsed] = useState(null)
    const [msg, setMsg] = useState(null)
    const [showAll, setShowAll] = useState(false)

    const parse = (source = text) => {
        setMsg(null)
        try {
            const rows = toRows(source)
            if (!rows.length) {
                setParsed(null)
                setMsg({ error: true, text: 'Nothing to import: no data rows found.' })
                return
            }
            setParsed(
                kind === 'facilities'
                    ? matchFacilities(rows, meta, by)
                    : matchIndicators(rows, meta, by, cocBy)
            )
        } catch (e) {
            setParsed(null)
            setMsg({ error: true, text: `Could not read the input: ${e.message}` })
        }
    }

    const onFile = async (e) => {
        const file = e.target.files?.[0]
        if (!file) return
        const content = await readFileText(file)
        setText(content)
        parse(content)
        e.target.value = ''
    }

    const good = (parsed || []).filter((r) => r.value)
    const bad = (parsed || []).filter((r) => r.error)

    const apply = () => {
        const incoming = good.map((r) => r.value)
        if (kind === 'facilities') {
            const keep = replace
                ? []
                : ds.facilities.filter((f) => !incoming.some((n) => n.company === f.company))
            onFacilities([...keep, ...incoming])
        } else {
            const key = (m) => `${m.name}|${m.dataElement}|${m.categoryOptionCombo}`
            const keep = replace
                ? []
                : ds.mappings.filter((m) => !incoming.some((n) => key(n) === key(m)))
            onMappings([...keep, ...incoming])
        }
        setMsg({
            error: false,
            text: `Imported ${incoming.length} ${kind === 'facilities' ? 'facility mapping(s)' : 'indicator mapping(s)'}. Remember to save settings.`,
        })
        setParsed(null)
        setText('')
    }

    const schemeSelect = (label, value, set) => (
        <SingleSelectField label={label} selected={value} onChange={({ selected }) => set(selected)}>
            {SCHEMES.map((s) => (
                <SingleSelectOption
                    key={s}
                    value={s}
                    label={s === 'UID' ? 'UID' : s === 'CODE' ? 'Code' : 'Name'}
                />
            ))}
        </SingleSelectField>
    )

    return (
        <div className="section">
            <h2>Bulk import mappings</h2>
            <p className="hint">
                Upload or paste a CSV (comma, semicolon or tab separated) or JSON. Rows are matched
                to this data set's organisation units and data elements by UID, code or name, and
                you can review every match before anything is applied.
            </p>
            <div className="row">
                <SingleSelectField
                    label="What are you importing?"
                    selected={kind}
                    onChange={({ selected }) => {
                        setKind(selected)
                        setParsed(null)
                    }}
                >
                    <SingleSelectOption value="facilities" label="Organisation units (company → org unit)" />
                    <SingleSelectOption value="indicators" label="Data elements (indicator mappings)" />
                </SingleSelectField>
                {schemeSelect(
                    kind === 'facilities' ? 'Match org units by' : 'Match data elements by',
                    by,
                    setBy
                )}
                {kind === 'indicators' && schemeSelect('Match category option combos by', cocBy, setCocBy)}
            </div>
            <div className="card-actions" style={{ marginBottom: 12 }}>
                <Button
                    small
                    onClick={() =>
                        kind === 'facilities'
                            ? downloadText('facilities-template.csv', facilitiesTemplate(), 'text/csv')
                            : downloadText('indicators-template.csv', indicatorsTemplate(), 'text/csv')
                    }
                >
                    Download CSV template
                </Button>
                <label className="filebtn">
                    Choose file…
                    <input type="file" accept=".csv,.tsv,.txt,.json" onChange={onFile} hidden />
                </label>
            </div>
            <TextAreaField
                label="…or paste CSV / JSON here"
                rows={6}
                value={text}
                onChange={({ value }) => setText(value || '')}
            />
            <div className="card-actions">
                <Button onClick={() => parse()} disabled={!text.trim()}>
                    Check and match
                </Button>
                <Checkbox
                    label="Replace existing mappings (otherwise merge)"
                    checked={replace}
                    onChange={({ checked }) => setReplace(checked)}
                />
            </div>

            {msg && (
                <div style={{ marginTop: 12 }}>
                    <NoticeBox error={msg.error} valid={!msg.error} title={msg.error ? 'Problem' : 'Done'}>
                        {msg.text}
                    </NoticeBox>
                </div>
            )}

            {parsed && (
                <>
                    <table className="results">
                        <thead>
                            <tr>
                                <th>Line</th>
                                <th>Row</th>
                                <th>Result</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(showAll ? parsed : [...bad, ...good].slice(0, 100)).map((r, i) => (
                                <tr key={i}>
                                    <td>{r.line}</td>
                                    <td>{r.label}</td>
                                    <td className={r.error ? 'err' : 'okcell'}>{r.error || 'Matched'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {parsed.length > 100 && (
                        <p className="hint">
                            {showAll ? 'Showing all rows.' : `Showing the problem rows first, up to 100 of ${parsed.length} rows.`}{' '}
                            <a href="#all" onClick={(e) => { e.preventDefault(); setShowAll(!showAll) }}>
                                {showAll ? 'Show fewer' : 'Show all'}
                            </a>
                        </p>
                    )}
                    <Button primary disabled={!good.length} onClick={apply}>
                        Apply {good.length} matched row{good.length === 1 ? '' : 's'}
                        {bad.length ? ` (skip ${bad.length})` : ''}
                    </Button>
                </>
            )}
        </div>
    )
}

export default BulkImport
