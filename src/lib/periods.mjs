const pad = (n) => String(n).padStart(2, '0')
const iso = (d) => d.toISOString().slice(0, 10)

export const SUPPORTED_TYPES = ['Daily', 'Monthly', 'Quarterly', 'Yearly']
export const MAX_RANGE_DAYS = 366

// Local calendar date as YYYY-MM-DD.
export const localIso = (d = new Date()) =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

export function addDays(isoDate, n) {
    const [y, m, d] = isoDate.split('-').map(Number)
    return iso(new Date(Date.UTC(y, m - 1, d + n)))
}

// True only for real calendar dates in YYYY-MM-DD form (rejects 2026-02-30, 2026-13-01).
export function isIsoDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false
    const [y, m, d] = s.split('-').map(Number)
    return iso(new Date(Date.UTC(y, m - 1, d))) === s
}

export function dailyRange(isoDate) {
    return { id: isoDate.replace(/-/g, ''), start: isoDate, end: isoDate }
}

// Every day from `from` to `to` inclusive as daily period ranges. Throws on bad input.
export function dateRangeToPeriods(from, to) {
    if (!isIsoDate(from) || !isIsoDate(to)) throw new Error('Enter valid dates (YYYY-MM-DD)')
    if (from > to) throw new Error('The start date must not be after the end date')
    const out = []
    for (let d = from; d <= to; d = addDays(d, 1)) {
        out.push(dailyRange(d))
        if (out.length > MAX_RANGE_DAYS) {
            throw new Error(`A date range is limited to ${MAX_RANGE_DAYS} days`)
        }
    }
    return out
}

export function periodCount(type) {
    return type === 'Monthly' ? 12 : type === 'Quarterly' ? 4 : 1
}

export function periodRange(type, year, n) {
    if (type === 'Quarterly') {
        return {
            id: `${year}Q${n}`,
            start: iso(new Date(Date.UTC(year, (n - 1) * 3, 1))),
            end: iso(new Date(Date.UTC(year, n * 3, 0))),
        }
    }
    if (type === 'Yearly') {
        return { id: `${year}`, start: `${year}-01-01`, end: `${year}-12-31` }
    }
    return {
        id: `${year}${pad(n)}`,
        start: iso(new Date(Date.UTC(year, n - 1, 1))),
        end: iso(new Date(Date.UTC(year, n, 0))),
    }
}

export function periodLabel(type, n) {
    if (type === 'Quarterly') return `Q${n}`
    if (type === 'Yearly') return 'Full year'
    return new Date(Date.UTC(2000, n - 1, 1)).toLocaleString('en', {
        month: 'long',
        timeZone: 'UTC',
    })
}

// The period that contains `now` (local time) as {year, n}. Not for Daily.
export function currentPeriod(type, now = new Date()) {
    const year = now.getFullYear()
    const m = now.getMonth()
    if (type === 'Quarterly') return { year, n: Math.floor(m / 3) + 1 }
    if (type === 'Yearly') return { year, n: 1 }
    return { year, n: m + 1 }
}

const stepBack = (type, { year, n }) => {
    if (type === 'Yearly') return { year: year - 1, n: 1 }
    if (n > 1) return { year, n: n - 1 }
    return { year: year - 1, n: periodCount(type) }
}

// The last completed period before `now` as {year, n}. Not for Daily.
export function previousPeriod(type, now = new Date()) {
    return stepBack(type, currentPeriod(type, now))
}

// Single period relative to `now`. which: 'previous' | 'current'.
// Daily: yesterday / today. Others: last completed / current period.
export function resolvePeriod(type, which, now = new Date()) {
    if (type === 'Daily') {
        const today = localIso(now)
        return dailyRange(which === 'current' ? today : addDays(today, -1))
    }
    const { year, n } = which === 'current' ? currentPeriod(type, now) : previousPeriod(type, now)
    return periodRange(type, year, n)
}

const periodsOfYear = (type, year, upTo) => {
    if (type === 'Yearly') return [periodRange('Yearly', year, 1)]
    const n = upTo ?? periodCount(type)
    return Array.from({ length: n }, (_, i) => periodRange(type, year, i + 1))
}

export const RELATIVE_MODES = ['previous', 'current', 'ytd', 'lastYear']
const MAX_RELATIVE_COUNT = { Daily: MAX_RANGE_DAYS, Monthly: 60, Quarterly: 40, Yearly: 20 }

// Relative periods for every period type, oldest first.
//   previous : `count` completed periods ending with the last completed one
//   current  : `count` periods ending with the current (running) one
//   ytd      : every period of this year up to and including the current one
//   lastYear : every period of last year
// Daily uses days (yesterday/today); the others use their own period.
export function resolvePeriods(type, which = 'previous', now = new Date(), count = 1) {
    const y = now.getFullYear()
    if (which === 'ytd') {
        return type === 'Daily'
            ? dateRangeToPeriods(`${y}-01-01`, localIso(now))
            : periodsOfYear(type, y, currentPeriod(type, now).n)
    }
    if (which === 'lastYear') {
        return type === 'Daily'
            ? dateRangeToPeriods(`${y - 1}-01-01`, `${y - 1}-12-31`)
            : periodsOfYear(type, y - 1)
    }
    const n = Math.max(1, Math.min(Number(count) || 1, MAX_RELATIVE_COUNT[type] || 12))
    if (type === 'Daily') {
        const end = resolvePeriod('Daily', which, now).start
        return dateRangeToPeriods(addDays(end, -(n - 1)), end)
    }
    let p = which === 'current' ? currentPeriod(type, now) : previousPeriod(type, now)
    const out = []
    for (let i = 0; i < n; i++) {
        out.unshift(periodRange(type, p.year, p.n))
        p = stepBack(type, p)
    }
    return out
}

const UNIT = { Daily: 'day', Monthly: 'month', Quarterly: 'quarter', Yearly: 'year' }

// Labels for the relative period pickers, per period type.
export function relativeOptions(type) {
    const u = UNIT[type] || 'period'
    return [
        {
            value: 'previous',
            label: type === 'Daily' ? 'Last days (ending yesterday)' : `Last completed ${u}(s)`,
        },
        {
            value: 'current',
            label: type === 'Daily' ? 'Recent days (ending today)' : `Current ${u}(s) to date`,
        },
        { value: 'ytd', label: 'Year to date' },
        { value: 'lastYear', label: 'Last year (all periods)' },
    ]
}

export const relativeCountLabel = (type) => `Number of ${UNIT[type] || 'period'}s`
