// Load controls shared by the browser app and the scheduled runner.
// The app/runner call configureLimits() once the settings are loaded; the ERPNext and DHIS2
// code read them with getLimits().
export const DEFAULT_LIMITS = {
    erpConcurrency: 3, // ERPNext requests in flight at the same time
    erpDelayMs: 0, // minimum gap between the start of two ERPNext requests
    erpRetries: 4, // retries on 429 / 502 / 503 / 504, timeouts and network errors
    erpRetryBaseMs: 1000, // first backoff step (doubles each retry, max 30 s)
    erpTimeoutMs: 60000,
    erpPageSize: 5000, // records per page when a mapping needs the individual records
    erpMaxRows: 200000, // most records one mapping may read per period (a safety stop)
    dhisBatchSize: 5000, // data values per DHIS2 import request
    dhisDelayMs: 0, // pause between DHIS2 import requests
    dhisRetries: 2,
    dhisRetryBaseMs: 2000,
}

// [min, max] per setting; anything outside is clamped, anything not a number is ignored.
const BOUNDS = {
    erpConcurrency: [1, 20],
    erpDelayMs: [0, 10000],
    erpRetries: [0, 10],
    erpRetryBaseMs: [0, 30000],
    erpTimeoutMs: [1000, 600000],
    erpPageSize: [100, 20000],
    erpMaxRows: [1000, 5000000],
    dhisBatchSize: [100, 50000],
    dhisDelayMs: [0, 60000],
    dhisRetries: [0, 5],
    dhisRetryBaseMs: [0, 60000],
}

export function cleanLimits(input = {}) {
    const out = {}
    for (const [k, [lo, hi]] of Object.entries(BOUNDS)) {
        const raw = input?.[k]
        if (raw === '' || raw === null || raw === undefined) continue
        const n = Number(raw)
        if (!Number.isFinite(n)) continue
        out[k] = Math.min(hi, Math.max(lo, Math.round(n)))
    }
    return out
}

let current = { ...DEFAULT_LIMITS }

export function configureLimits(partial) {
    current = { ...DEFAULT_LIMITS, ...cleanLimits(partial) }
    return current
}

export const getLimits = () => current
