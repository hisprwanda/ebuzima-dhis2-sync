import { Checkbox, InputField, NoticeBox, SingleSelectField, SingleSelectOption } from '@dhis2/ui'
import React, { useState } from 'react'
import { DATE_TYPES, isCompanyLink, NUMERIC_TYPES, searchDoctypes, searchReports } from '../lib/erpnext.mjs'
import { AGGREGATIONS } from '../lib/advanced.mjs'
import { ROW_OPS } from '../lib/report.mjs'
import { erpReady, useDoctypeFields } from '../lib/useErp.js'
import DoctypeFilters from './DoctypeFilters.jsx'
import ErpPicker from './ErpPicker.jsx'
import FilterBuilder from './FilterBuilder.jsx'
import QueryTester from './QueryTester.jsx'
import ReportFilters from './ReportFilters.jsx'

const NONE = '__none__'
const SCHEME_OPTIONS = [
    ['CODE', 'code'],
    ['NAME', 'name'],
    ['UID', 'UID'],
]

// Choose a field of the doctype; falls back to a text box until the field list is known.
export const FieldSelect = ({ label, value, onChange, fields, filter, allowNone, help }) => {
    if (!fields) {
        return (
            <InputField label={label} value={value || ''} helpText={help} onChange={({ value: v }) => onChange(v || '')} />
        )
    }
    const list = fields.filter(filter)
    const missing = value && !fields.some((f) => f.fieldname === value)
    return (
        <SingleSelectField
            label={label}
            selected={value || (allowNone ? NONE : '')}
            filterable
            helpText={help}
            onChange={({ selected }) => onChange(selected === NONE ? '' : selected)}
        >
            {allowNone && <SingleSelectOption value={NONE} label="(none)" />}
            {missing && <SingleSelectOption value={value} label={`${value} (not in this doctype)`} />}
            {list.map((f) => (
                <SingleSelectOption key={f.fieldname} value={f.fieldname} label={`${f.label} (${f.fieldname})`} />
            ))}
        </SingleSelectField>
    )
}

// Choose a report column; falls back to a text box until the columns have been loaded.
const ColumnSelect = ({ label, value, onChange, columns, allowNone, help }) => {
    if (!columns) {
        return (
            <InputField label={label} value={value || ''} helpText={help} onChange={({ value: v }) => onChange(v || '')} />
        )
    }
    const missing = value && !columns.some((c) => c.key === value)
    return (
        <SingleSelectField
            label={label}
            selected={value || (allowNone ? NONE : '')}
            filterable
            helpText={help}
            onChange={({ selected }) => onChange(selected === NONE ? '' : selected)}
        >
            {allowNone && <SingleSelectOption value={NONE} label="(none)" />}
            {missing && <SingleSelectOption value={value} label={`${value} (not in report)`} />}
            {columns.map((c) => (
                <SingleSelectOption key={c.key} value={c.key} label={c.label === c.key ? c.key : `${c.label} (${c.key})`} />
            ))}
        </SingleSelectField>
    )
}

const SchemeSelect = ({ label, value, onChange }) => (
    <SingleSelectField label={label} selected={value} onChange={({ selected }) => onChange(selected)}>
        {SCHEME_OPTIONS.map(([v, l]) => (
            <SingleSelectOption key={v} value={v} label={`Matches DHIS2 ${l}`} />
        ))}
    </SingleSelectField>
)

// The ERPNext half of an indicator mapping: where the number comes from.
//   source = 'doctype': count / sum of a doctype's records, with browsable doctype, fields, filters
//   source = 'report' : a value (or many values) read from an ERPNext report
// Why some aggregations are slower: they read the records one by one.
const ROW_AGGS_NOTE = (agg, m) =>
    ['distinct', 'new', 'repeat', 'atleast', 'beddays'].includes(agg) || m.childDoctype ? (
        <p className="hint">
            This kind of mapping reads the individual records from ERPNext (a safety limit stops a period
            that needs too many). Counts and sums are much faster.
        </p>
    ) : null

const MappingSource = ({ mapping: m, onChange, baseUrl, creds, companies, siblings = [] }) => {
    const live = erpReady(baseUrl, creds)
    const isReport = m.source === 'report'
    const isCalc = m.source === 'calc'
    const [healthcareOnly, setHealthcareOnly] = useState(true)
    const [columns, setColumns] = useState(null)
    const { fields, error: fieldsError, loading: fieldsLoading } = useDoctypeFields(
        baseUrl,
        creds,
        isReport || isCalc ? '' : m.doctype
    )
    const { fields: childFields } = useDoctypeFields(baseUrl, creds, isReport || isCalc ? '' : m.childDoctype)
    const agg = m.aggregation || 'count'

    return (
        <div>
            <div className="row">
                <SingleSelectField
                    label="Data comes from"
                    selected={isReport ? 'report' : isCalc ? 'calc' : 'doctype'}
                    onChange={({ selected }) => onChange({ source: selected })}
                >
                    <SingleSelectOption value="doctype" label="An ERPNext doctype (count or sum of records)" />
                    <SingleSelectOption value="report" label="An ERPNext report (Script / Query / Report Builder)" />
                    <SingleSelectOption value="calc" label="A calculation: percentage / ratio of two other mappings" />
                </SingleSelectField>
            </div>

            {isCalc && (
                <>
                    <div className="row">
                        <SingleSelectField
                            label="Numerator (top)"
                            selected={siblings.includes(m.numerator) ? m.numerator : ''}
                            onChange={({ selected }) => onChange({ numerator: selected })}
                        >
                            {siblings.map((n) => (
                                <SingleSelectOption key={n} value={n} label={n} />
                            ))}
                        </SingleSelectField>
                        <SingleSelectField
                            label="Denominator (bottom)"
                            selected={siblings.includes(m.denominator) ? m.denominator : ''}
                            onChange={({ selected }) => onChange({ denominator: selected })}
                        >
                            {siblings.map((n) => (
                                <SingleSelectOption key={n} value={n} label={n} />
                            ))}
                        </SingleSelectField>
                        <InputField
                            label="Multiply by"
                            type="number"
                            value={String(m.multiplier ?? 100)}
                            onChange={({ value }) => onChange({ multiplier: value === '' ? '' : Number(value) })}
                        />
                        <InputField
                            label="Decimals"
                            type="number"
                            value={String(m.decimals ?? 1)}
                            onChange={({ value }) => onChange({ decimals: value === '' ? '' : Number(value) })}
                        />
                    </div>
                    <p className="hint">
                        value = numerator ÷ denominator × multiplier, per facility. The two parts are other
                        mappings of this data set (identified by their label, so keep labels unique); tick “do
                        not send” on them if they are only needed for this calculation. When the denominator is
                        0 nothing is sent for that facility. Tip: DHIS2 can also calculate percentages itself as
                        indicators from the raw counts.
                    </p>
                </>
            )}

            {!isReport && !isCalc && (
                <>
                    <div className="row">
                        <ErpPicker
                            label="ERPNext doctype"
                            value={m.doctype}
                            disabled={!live}
                            deps={[healthcareOnly, baseUrl]}
                            fetchOptions={(txt) => searchDoctypes(baseUrl, creds, { txt, healthcareOnly })}
                            onChange={(doctype) =>
                                onChange({ doctype, dateField: '', sumField: '', filters: '', companyField: m.companyField })
                            }
                        />
                        <Checkbox
                            label="Healthcare doctypes only"
                            checked={healthcareOnly}
                            disabled={!live}
                            onChange={({ checked }) => setHealthcareOnly(checked)}
                        />
                    </div>
                    {fieldsError && (
                        <NoticeBox warning title="Could not read the doctype's fields">
                            {fieldsError}. Field names can be typed instead.
                        </NoticeBox>
                    )}
                    {fieldsLoading && <p className="hint">Loading fields…</p>}
                    <div className="row">
                        <FieldSelect
                            label="Date field (the period applies to it)"
                            value={m.dateField}
                            fields={fields}
                            filter={(f) => DATE_TYPES.includes(f.fieldtype)}
                            onChange={(dateField) => onChange({ dateField })}
                        />
                        <FieldSelect
                            label="Company field"
                            value={m.companyField}
                            fields={fields}
                            allowNone
                            filter={isCompanyLink}
                            help="Records are limited to the facility's company"
                            onChange={(companyField) => onChange({ companyField })}
                        />
                    </div>
                    <div className="row">
                        <SingleSelectField
                            label="Aggregation"
                            selected={AGGREGATIONS.some((a) => a.value === agg) ? agg : 'count'}
                            onChange={({ selected }) => onChange({ aggregation: selected })}
                        >
                            {AGGREGATIONS.map((a) => (
                                <SingleSelectOption key={a.value} value={a.value} label={a.label} />
                            ))}
                        </SingleSelectField>
                        {agg === 'sum' && (
                            <FieldSelect
                                label="Field to sum"
                                value={m.sumField}
                                fields={fields}
                                filter={(f) => NUMERIC_TYPES.includes(f.fieldtype)}
                                onChange={(sumField) => onChange({ sumField })}
                            />
                        )}
                        {['distinct', 'new', 'repeat', 'atleast'].includes(agg) && (
                            <FieldSelect
                                label="Count each … once (usually the patient)"
                                value={m.entityField || 'patient'}
                                fields={fields}
                                filter={(f) => f.fieldtype === 'Link' || f.fieldtype === 'Data'}
                                help="Field that identifies the person or case"
                                onChange={(entityField) => onChange({ entityField })}
                            />
                        )}
                        {agg === 'atleast' && (
                            <InputField
                                label="At least this many records"
                                type="number"
                                min="1"
                                value={String(m.minCount ?? 4)}
                                onChange={({ value }) => onChange({ minCount: value === '' ? '' : Number(value) })}
                            />
                        )}
                        {agg === 'beddays' && (
                            <>
                                <FieldSelect
                                    label="Admission date field"
                                    value={m.startField}
                                    fields={fields}
                                    filter={(f) => DATE_TYPES.includes(f.fieldtype)}
                                    onChange={(startField) => onChange({ startField })}
                                />
                                <FieldSelect
                                    label="Discharge date field"
                                    value={m.endField}
                                    fields={fields}
                                    allowNone
                                    filter={(f) => DATE_TYPES.includes(f.fieldtype)}
                                    help="Empty = still admitted"
                                    onChange={(endField) => onChange({ endField })}
                                />
                            </>
                        )}
                    </div>
                    {(agg === 'new' || agg === 'repeat') && (
                        <p className="hint">
                            Uses the date field above: a record is “new” when the same patient (at the same
                            facility) has no earlier record with these filters. Choose the first qualifying
                            event, for example the first encounter with the diagnosis filter set.
                        </p>
                    )}
                    {agg === 'beddays' && (
                        <p className="hint">
                            Counts each day a patient occupied a bed within the period (the day of admission
                            counts, the day of discharge does not). The date field above is not used.
                        </p>
                    )}
                    {ROW_AGGS_NOTE(agg, m)}
                    <DoctypeFilters value={m.filters} fields={fields} onChange={(filters) => onChange({ filters })} />
                    <div className="filters">
                        <div className="label">Only records with a matching row in a child table (optional, e.g. an encounter diagnosis)</div>
                        <div className="row">
                            <InputField
                                label="Child table doctype"
                                value={m.childDoctype || ''}
                                placeholder="Patient Encounter Diagnosis"
                                helpText="Leave empty when not needed. Slower: records are read one by one."
                                onChange={({ value }) => onChange({ childDoctype: value || '', childFilters: value ? m.childFilters || '' : '' })}
                            />
                        </div>
                        {m.childDoctype && (
                            <DoctypeFilters
                                value={m.childFilters}
                                fields={childFields}
                                onChange={(childFilters) => onChange({ childFilters })}
                            />
                        )}
                    </div>
                </>
            )}

            {isReport && (
                <>
                    <div className="row">
                        <ErpPicker
                            label="ERPNext report"
                            value={m.report}
                            disabled={!live}
                            deps={[baseUrl]}
                            fetchOptions={(txt) => searchReports(baseUrl, creds, { txt })}
                            onChange={(report) => {
                                setColumns(null)
                                onChange({ report })
                            }}
                        />
                    </div>
                    <ReportFilters value={m.reportFilters} onChange={(reportFilters) => onChange({ reportFilters })} />
                    <div className="row">
                        <SingleSelectField
                            label="What does the report give you?"
                            selected={m.reportMode === 'rows' ? 'rows' : 'cell'}
                            onChange={({ selected }) => onChange({ reportMode: selected })}
                        >
                            <SingleSelectOption value="cell" label="One number for one data element" />
                            <SingleSelectOption value="rows" label="Many numbers: each row names its data element" />
                        </SingleSelectField>
                    </div>
                    {!columns && (
                        <p className="hint">
                            Use “Run report & load columns” below to pick columns from a list instead of typing
                            their names.
                        </p>
                    )}
                    <div className="row">
                        <ColumnSelect
                            label="Value column"
                            value={m.valueColumn}
                            columns={columns}
                            onChange={(valueColumn) => onChange({ valueColumn })}
                        />
                        {m.reportMode !== 'rows' && (
                            <SingleSelectField
                                label="Combine the rows by"
                                selected={m.aggregation || 'sum'}
                                onChange={({ selected }) => onChange({ aggregation: selected })}
                            >
                                <SingleSelectOption value="sum" label="Sum" />
                                <SingleSelectOption value="count" label="Count rows" />
                                <SingleSelectOption value="first" label="First row" />
                                <SingleSelectOption value="max" label="Largest" />
                                <SingleSelectOption value="min" label="Smallest" />
                            </SingleSelectField>
                        )}
                    </div>
                    {m.reportMode === 'rows' && (
                        <>
                            <div className="row">
                                <ColumnSelect
                                    label="Data element column"
                                    value={m.deColumn}
                                    columns={columns}
                                    onChange={(deColumn) => onChange({ deColumn })}
                                />
                                <SchemeSelect label="Data element is" value={m.deBy || 'CODE'} onChange={(deBy) => onChange({ deBy })} />
                            </div>
                            <div className="row">
                                <ColumnSelect
                                    label="Category option combo column"
                                    value={m.cocColumn}
                                    columns={columns}
                                    allowNone
                                    help="Optional when the data element has a single combo"
                                    onChange={(cocColumn) => onChange({ cocColumn })}
                                />
                                <SchemeSelect label="Combo is" value={m.cocBy || 'NAME'} onChange={(cocBy) => onChange({ cocBy })} />
                            </div>
                            <div className="row">
                                <ColumnSelect
                                    label="Organisation unit column"
                                    value={m.orgUnitColumn}
                                    columns={columns}
                                    allowNone
                                    help="Set when one report covers all facilities; leave empty to run it per facility"
                                    onChange={(orgUnitColumn) => onChange({ orgUnitColumn })}
                                />
                                <SchemeSelect label="Org unit is" value={m.ouBy || 'CODE'} onChange={(ouBy) => onChange({ ouBy })} />
                            </div>
                            <p className="hint">Rows that resolve to the same data element, combo and org unit are added together.</p>
                        </>
                    )}
                    <div className="filters">
                        <div className="label">Only use these report rows (for example to skip a “Total” row)</div>
                        <FilterBuilder
                            rows={m.rowFilters || []}
                            fields={columns ? columns.map((c) => ({ fieldname: c.key, label: c.label, fieldtype: 'Data' })) : null}
                            ops={ROW_OPS}
                            noValueOps={['is set', 'is empty']}
                            onRows={(rowFilters) => onChange({ rowFilters })}
                        />
                    </div>
                </>
            )}

            {!isCalc && (
            <QueryTester
                mapping={m}
                baseUrl={baseUrl}
                creds={creds}
                companies={companies}
                onColumns={setColumns}
            />
            )}
        </div>
    )
}

export default MappingSource
