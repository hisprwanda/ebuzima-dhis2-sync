// Which system the data is read from, and the credentials object the data layer expects.
// Passwords and keys stay in the browser (or in the runner's environment); the settings saved in
// DHIS2 only hold the non-secret parts.
export const SOURCES = [
    { value: 'clickhouse', label: 'ClickHouse replica (user name and password)' },
    { value: 'erpnext', label: 'ERPNext (API key and secret)' },
]

export const isCH = (config) => (config?.dataSource || 'erpnext') === 'clickhouse'

// config: saved settings; stored: what the browser (or environment) holds -> creds for erpnext.mjs
export function makeCreds(config, stored = {}) {
    if (isCH(config)) {
        return { kind: 'clickhouse', user: stored.chUser || '', password: stored.chPassword || '', ...(config.ch || {}) }
    }
    return { apiKey: stored.apiKey, apiSecret: stored.apiSecret }
}

export const sourceReady = (baseUrl, creds) =>
    !!(baseUrl && (creds?.kind === 'clickhouse' ? creds.user && creds.database : creds?.apiKey && creds?.apiSecret))

// Name of the current data source for texts in the app ("ERPNext" or "ClickHouse"). The app sets it
// whenever the settings change, so every screen can use it without passing the settings around.
let currentName = 'ClickHouse'
export const setSourceName = (config) => {
    currentName = isCH(config) ? 'ClickHouse' : 'ERPNext'
}
export const srcName = () => currentName
