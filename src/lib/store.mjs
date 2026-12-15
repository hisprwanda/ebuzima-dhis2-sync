import { DATASET_FIELDS, DEFAULT_SCHEME } from './sync.mjs'

export const NAMESPACE = 'erpnext-sync'
export const KEY = 'config'
export const HISTORY_KEY = 'history'
export const CONFIG_VERSION = 3

// Where the settings live (version 3 layout), so that a big installation stays small per request:
//   config      { version: 3, baseUrl, dataSource, ch (replica settings, no passwords), limits, datasets: [{ dataSetId, schedule }] }
//               small; the scheduled runner reads it every minute to see what is due
//   ds-<UID>    { dataSetId, idScheme, facilities, mappings }
//               one entry per data set, holding the long lists
// Older installations kept everything in the single "config" entry (version 2); they are read as
// before and moved to the new layout the next time the settings are saved.
export const dsKey = (dataSetId) => `ds-${dataSetId}`
export const isSplitConfig = (raw) => !!raw && typeof raw === 'object' && raw.version >= 3

// limits: load controls (see limits.mjs); empty means the defaults.
export const defaultConfig = { version: CONFIG_VERSION, baseUrl: '', dataSource: 'clickhouse', ch: {}, datasets: [], limits: {} }

export function newDataset(dataSetId) {
    return {
        dataSetId,
        idScheme: { ...DEFAULT_SCHEME },
        mappings: [],
        facilities: [],
        schedule: { enabled: false, cron: '0 2 1 * *', period: 'previous', days: 1, dryRun: false },
        // what to do with values that already exist in DHIS2: 'own' | 'keep' | 'update' (see sync.mjs)
        existing: 'own',
    }
}

// Accepts a stored config of any age and returns the current shape.
export function migrate(raw) {
    if (!raw || typeof raw !== 'object') return { ...defaultConfig }
    if (Array.isArray(raw.datasets)) {
        return {
            ...defaultConfig,
            ...raw,
            // settings saved before ClickHouse was supported read from ERPNext
            dataSource: raw.dataSource || (raw.baseUrl ? 'erpnext' : 'clickhouse'),
            ch: raw.ch || {},
            datasets: raw.datasets.map((d) => ({
                ...newDataset(d.dataSetId),
                ...d,
                idScheme: { ...DEFAULT_SCHEME, ...(d.idScheme || {}) },
                schedule: { ...newDataset('').schedule, ...(d.schedule || {}) },
                mappings: d.mappings || [],
                facilities: d.facilities || [],
            })),
        }
    }
    // version 1: a single dataset at the top level
    const datasets = raw.dataSetId
        ? [
              {
                  ...newDataset(raw.dataSetId),
                  mappings: raw.mappings || [],
                  facilities: raw.facilities || [],
              },
          ]
        : []
    return { ...defaultConfig, dataSource: 'erpnext', baseUrl: raw.baseUrl || '', datasets }
}

// Full settings -> the small core entry and one part per data set ({ 'ds-<UID>': value }).
export function splitConfig(config) {
    const core = {
        version: CONFIG_VERSION,
        baseUrl: config.baseUrl || '',
        dataSource: config.dataSource || 'clickhouse',
        ch: config.ch || {},
        limits: config.limits || {},
        datasets: config.datasets.map((d) => ({ dataSetId: d.dataSetId, schedule: d.schedule })),
    }
    const parts = {}
    for (const d of config.datasets) {
        const { schedule, ...rest } = d // the schedule lives in the core entry
        parts[dsKey(d.dataSetId)] = rest
    }
    return { core, parts }
}

// The core entry and the parts that were read -> full settings. `missing` lists data sets whose
// part could not be found (their mappings are empty until they are mapped again or imported).
export function assembleConfig(core, parts) {
    const missing = []
    const datasets = (core.datasets || []).map((entry) => {
        const part = parts[dsKey(entry.dataSetId)]
        if (!part) missing.push(entry.dataSetId)
        return { ...newDataset(entry.dataSetId), ...(part || {}), dataSetId: entry.dataSetId, schedule: entry.schedule }
    })
    return { config: migrate({ ...core, datasets }), missing }
}

// What a save has to write: only the data sets that changed since they were last stored.
//   saved: Map(key -> JSON text as last stored), existingKeys: Set of ds-* keys that exist in DHIS2
export function planSave({ config, saved, existingKeys }) {
    const { core, parts } = splitConfig(config)
    const writes = []
    for (const [key, value] of Object.entries(parts)) {
        const json = JSON.stringify(value)
        if (saved.get(key) !== json) writes.push({ key, exists: existingKeys.has(key), value, json })
    }
    const deletes = [...existingKeys].filter((k) => k.startsWith('ds-') && !(k in parts))
    return { core, writes, deletes }
}

const CREDS_KEY = 'erpnext-sync.creds'

export function loadCreds() {
    try {
        return JSON.parse(localStorage.getItem(CREDS_KEY)) || {}
    } catch (e) {
        return {}
    }
}

export function saveCreds(creds) {
    try {
        localStorage.setItem(CREDS_KEY, JSON.stringify(creds))
    } catch (e) {
        // storage unavailable; credentials must be re-entered
    }
}

export const queries = {
    config: { resource: `dataStore/${NAMESPACE}`, id: KEY },
    history: { resource: `dataStore/${NAMESPACE}`, id: HISTORY_KEY },
    part: { resource: `dataStore/${NAMESPACE}`, id: ({ key }) => key },
    dataSets: {
        resource: 'dataSets',
        params: { fields: 'id,displayName,periodType', paging: false },
    },
    dataSet: {
        resource: 'dataSets',
        id: ({ id }) => id,
        params: { fields: DATASET_FIELDS },
    },
    me: { resource: 'me', params: { fields: 'organisationUnits[id]' } },
    level1: {
        resource: 'organisationUnits',
        params: { filter: 'level:eq:1', fields: 'id', paging: false },
    },
}

// The data engine takes an id only on update (PUT dataStore/<namespace>/<key>); a create (POST) must
// carry the key in the resource path instead and no id, or it is rejected as an invalid query.
export const storeMutation = (key, exists, data) =>
    exists
        ? { resource: `dataStore/${NAMESPACE}`, id: key, type: 'update', data }
        : { resource: `dataStore/${NAMESPACE}/${key}`, type: 'create', data }

export const deleteMutation = (key) => ({ resource: `dataStore/${NAMESPACE}`, id: key, type: 'delete' })

export const saveMutation = (exists, data) => storeMutation(KEY, exists, data)

export const historyMutation = (exists, entries) => storeMutation(HISTORY_KEY, exists, { entries })

export const pushMutation = (data, dryRun, extraParams = {}) => ({
    resource: 'dataValueSets',
    type: 'create',
    params: {
        importStrategy: 'CREATE_AND_UPDATE',
        dryRun: dryRun ? 'true' : 'false',
        ...extraParams,
    },
    data,
})
