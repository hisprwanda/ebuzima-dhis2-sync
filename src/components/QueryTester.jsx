import {
    Button,
    CircularLoader,
    InputField,
    NoticeBox,
    SingleSelectField,
    SingleSelectOption,
} from '@dhis2/ui'
import React, { useState } from 'react'
import { needsRows, previewMapping } from '../lib/advanced.mjs'
import { runReport, sampleRecords } from '../lib/erpnext.mjs'
import { isIsoDate, localIso } from '../lib/periods.mjs'
import { normalizeReport, parseReportFilters, reportCell, reportRows, tokenContext } from '../lib/report.mjs'

const lastMonth = () => {
    const t = new Date()
    const start = new Date(t.getFullYear(), t.getMonth() - 1, 1)
    const end = new Date(t.getFullYear(), t.getMonth(), 0)
    return [localIso(start), localIso(end)]
}

const Table = ({ columns, rows }) => (
    <div className="scroll">
        <table className="results">
            <thead>
                <tr>
                    {columns.map((c) => (
                        <th key={c.key}>{c.label}</th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {rows.map((r, i) => (
                    <tr key={i}>
                        {columns.map((c) => (
                            <td key={c.key}>{r[c.key] === null || r[c.key] === undefined ? '' : String(r[c.key])}</td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
)

// Runs a mapping's ERPNext side for one company and date range so the result can be checked
// before it is used: the number it produces, and the records / report rows behind it.
const QueryTester = ({ mapping: m, baseUrl, creds, companies, onColumns }) => {
    const [defFrom, defTo] = lastMonth()
    const [company, setCompany] = useState('')
    const [from, setFrom] = useState(defFrom)
    const [to, setTo] = useState(defTo)
    const [busy, setBusy] = useState(false)
    const [out, setOut] = useState(null)

    const isReport = m.source === 'report'
    const ready = isReport ? !!m.report : !!m.doctype

    const run = async () => {
        setOut(null)
        if (!isIsoDate(from) || !isIsoDate(to) || from > to) {
            setOut({ error: 'Enter a valid date range (from is not after to).' })
            return
        }
        const comp = company || companies[0] || ''
        const range = { id: from.replace(/-/g, '') + '_' + to.replace(/-/g, ''), start: from, end: to }
        setBusy(true)
        try {
            if (!isReport) {
                const { values } = await previewMapping({ baseUrl, creds, mapping: m, company: comp, range })
                const plain = !needsRows(m) && values.length === 1
                const sample = !needsRows(m) && !m.breakdown?.by ? await sampleRecords(baseUrl, creds, m, comp, range) : []
                const cols = Object.keys(sample[0] || {}).map((k) => ({ key: k, label: k }))
                setOut({
                    value: plain ? values[0].value : undefined,
                    values: plain ? undefined : values,
                    cols,
                    rows: sample,
                    note: m.aggregation === 'sum' ? 'Sum' : 'Result',
                })
            } else {
                const filters = parseReportFilters(m.reportFilters, tokenContext({ company: comp, range }))
                const rep = normalizeReport(await runReport(baseUrl, creds, m.report, filters))
                onColumns(rep.columns)
                const res = { cols: rep.columns, rows: rep.rows.slice(0, 25), total: rep.rows.length }
                try {
                    if (m.reportMode === 'rows') {
                        res.tuples = reportRows(rep.rows, m).slice(0, 25)
                    } else {
                        res.value = reportCell(rep.rows, m)
                    }
                } catch (e) {
                    res.hint = e.message
                }
                setOut(res)
            }
        } catch (e) {
            setOut({ error: e.message })
        }
        setBusy(false)
    }

    return (
        <div className="tester">
            <div className="label">Test against ERPNext</div>
            <div className="row filter-row">
                {companies.length ? (
                    <SingleSelectField
                        label="Company"
                        selected={company || companies[0]}
                        onChange={({ selected }) => setCompany(selected)}
                    >
                        {companies.map((c) => (
                            <SingleSelectOption key={c} value={c} label={c} />
                        ))}
                    </SingleSelectField>
                ) : (
                    <InputField label="Company" value={company} onChange={({ value }) => setCompany(value || '')} />
                )}
                <InputField label="From" type="date" value={from} onChange={({ value }) => setFrom(value || '')} />
                <InputField label="To" type="date" value={to} onChange={({ value }) => setTo(value || '')} />
                <div style={{ flex: '0 0 auto', minWidth: 0 }}>
                    <Button small primary onClick={run} disabled={!ready || busy || !baseUrl}>
                        {isReport ? 'Run report & load columns' : 'Run test'}
                    </Button>
                </div>
            </div>
            {busy && <CircularLoader small />}
            {out?.error && (
                <NoticeBox error title="Test failed">
                    {out.error}
                </NoticeBox>
            )}
            {out && !out.error && (
                <>
                    {out.value !== undefined && (
                        <p>
                            <strong>Value: {out.value}</strong>
                            {out.note ? ` (${out.note.toLowerCase()} for ${company || companies[0] || 'all'}, ${from} to ${to})` : ''}
                        </p>
                    )}
                    {out.values && (
                        <table className="results">
                            <thead>
                                <tr>
                                    <th>Group</th>
                                    <th>Value for {company || companies[0] || 'all'}, {from} to {to}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {out.values.map((v, i) => (
                                    <tr key={i}>
                                        <td>{v.label}</td>
                                        <td className="num">{v.value}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    {out.hint && <p className="hint bad">{out.hint}</p>}
                    {out.tuples && (
                        <>
                            <p className="hint">
                                Rows that will be sent (first {out.tuples.length}), before matching to DHIS2:
                            </p>
                            <div className="scroll">
                                <table className="results">
                                    <thead>
                                        <tr>
                                            <th>Data element</th>
                                            <th>Category option combo</th>
                                            <th>Org unit</th>
                                            <th>Value</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {out.tuples.map((t, i) => (
                                            <tr key={i}>
                                                <td>{t.deKey}</td>
                                                <td>{t.cocKey}</td>
                                                <td>{t.ouKey}</td>
                                                <td className="num">{t.value === null ? `“${t.raw}”` : t.value}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    )}
                    {out.cols.length > 0 && (
                        <>
                            <p className="hint">
                                {out.total !== undefined ? `Report returned ${out.total} row(s)` : 'Matching records'}
                                {out.rows.length ? `, showing ${out.rows.length}:` : ': none found.'}
                            </p>
                            {out.rows.length > 0 && <Table columns={out.cols} rows={out.rows} />}
                        </>
                    )}
                    {out.cols.length === 0 && !out.tuples && !out.values && <p className="hint">No records matched.</p>}
                </>
            )}
        </div>
    )
}

export default QueryTester
