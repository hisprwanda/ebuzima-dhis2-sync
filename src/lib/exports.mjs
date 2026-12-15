import { isExtended } from './advanced.mjs'
import { toCsv } from './csv.mjs'

export const FACILITY_COLUMNS = ['company', 'orgunit_uid', 'orgunit_code', 'orgunit_name']

export const INDICATOR_COLUMNS = [
    'label',
    'doctype',
    'dateField',
    'companyField',
    'aggregation',
    'sumField',
    'filters',
    'entityField',
    'minCount',
    'startField',
    'endField',
    'childDoctype',
    'childFilters',
    'dataElement_uid',
    'dataElement_code',
    'dataElement_name',
    'categoryOptionCombo_uid',
    'categoryOptionCombo_code',
    'categoryOptionCombo_name',
]

export function facilitiesCsv(ds, meta) {
    const ous = new Map(meta.organisationUnits.map((o) => [o.id, o]))
    return toCsv(
        FACILITY_COLUMNS,
        ds.facilities.map((f) => {
            const o = ous.get(f.orgUnit) || {}
            return {
                company: f.company,
                orgunit_uid: f.orgUnit,
                orgunit_code: o.code || '',
                orgunit_name: o.name || f.orgUnitName || '',
            }
        })
    )
}

export function indicatorsCsv(ds, meta) {
    const des = new Map(meta.dataElements.map((d) => [d.id, d]))
    return toCsv(
        INDICATOR_COLUMNS,
        ds.mappings
            .filter((m) => m.source !== 'report' && m.source !== 'calc' && !m.breakdown?.by && !isExtended(m) && m.aggregation !== 'stock') // CSV covers plain doctype mappings; use the JSON export for reports, calculations, splits, several forms, linked records and stock
            .map((m) => {
            const de = des.get(m.dataElement) || {}
            const coc = (de.cocs || []).find((c) => c.id === m.categoryOptionCombo) || {}
            return {
                label: m.name,
                doctype: m.doctype,
                dateField: m.dateField,
                companyField: m.companyField,
                aggregation: m.aggregation,
                sumField: m.sumField,
                filters: m.filters,
                entityField: m.entityField,
                minCount: m.minCount,
                startField: m.startField,
                endField: m.endField,
                childDoctype: m.childDoctype,
                childFilters: m.childFilters,
                dataElement_uid: m.dataElement,
                dataElement_code: de.code || '',
                dataElement_name: de.name || '',
                categoryOptionCombo_uid: m.categoryOptionCombo,
                categoryOptionCombo_code: coc.code || '',
                categoryOptionCombo_name: coc.name || '',
            }
        })
    )
}

export function facilitiesTemplate() {
    return toCsv(FACILITY_COLUMNS, [
        { company: 'My Hospital Ltd', orgunit_uid: '', orgunit_code: 'OU_0001', orgunit_name: '' },
    ])
}

export function indicatorsTemplate() {
    return toCsv(INDICATOR_COLUMNS, [
        {
            label: 'OPD visits',
            doctype: 'Patient Encounter',
            dateField: 'encounter_date',
            companyField: 'company',
            aggregation: 'count',
            sumField: '',
            filters: '[["docstatus","=",1]]',
            entityField: '',
            minCount: '',
            startField: '',
            endField: '',
            childDoctype: '',
            childFilters: '',
            dataElement_code: 'OPD_VISITS',
            categoryOptionCombo_name: 'default',
        },
    ])
}

export function exportEnvelope(payload) {
    return JSON.stringify(
        { app: 'ebuzima-dhis2-sync', version: 2, exportedAt: new Date().toISOString(), ...payload },
        null,
        2
    )
}
