// Minimal 5-field cron: minute hour day-of-month month day-of-week.
// Supports *, lists (1,15), ranges (1-5) and steps (*/10, 0-30/5).
const FIELDS = [
    { name: 'minute', min: 0, max: 59 },
    { name: 'hour', min: 0, max: 23 },
    { name: 'day of month', min: 1, max: 31 },
    { name: 'month', min: 1, max: 12 },
    { name: 'day of week', min: 0, max: 7 },
]

function parseField(text, { name, min, max }) {
    const values = new Set()
    for (const part of text.split(',')) {
        if (!part) throw new Error(`Empty value in ${name}`)
        const [rangeText, stepText, extra] = part.split('/')
        if (extra !== undefined) throw new Error(`Bad step in ${name}`)
        const step = stepText === undefined ? 1 : Number(stepText)
        if (!Number.isInteger(step) || step < 1) throw new Error(`Bad step in ${name}`)
        let lo
        let hi
        if (rangeText === '*') {
            lo = min
            hi = max === 7 ? 6 : max
        } else if (/^\d+-\d+$/.test(rangeText)) {
            ;[lo, hi] = rangeText.split('-').map(Number)
        } else if (/^\d+$/.test(rangeText)) {
            lo = Number(rangeText)
            hi = stepText === undefined ? lo : max
        } else {
            throw new Error(`Bad value "${part}" in ${name}`)
        }
        if (lo < min || hi > max || lo > hi) {
            throw new Error(`${name} must be between ${min} and ${max}`)
        }
        for (let v = lo; v <= hi; v += step) {
            values.add(name === 'day of week' && v === 7 ? 0 : v)
        }
    }
    return values
}

export function parseCron(expr) {
    const parts = String(expr || '').trim().split(/\s+/)
    if (parts.length !== 5) {
        throw new Error('A cron expression needs 5 fields: minute hour day month weekday')
    }
    const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i]))
    return {
        minute,
        hour,
        dom,
        month,
        dow,
        domStar: parts[2].startsWith('*'),
        dowStar: parts[4].startsWith('*'),
    }
}

// Returns an error message, or null when valid.
export function validateCron(expr) {
    try {
        parseCron(expr)
        return null
    } catch (e) {
        return e.message
    }
}

function dayOk(c, d) {
    const domOk = c.dom.has(d.getDate())
    const dowOk = c.dow.has(d.getDay())
    return c.domStar || c.dowStar ? domOk && dowOk : domOk || dowOk
}

export function cronMatches(expr, date = new Date()) {
    const c = typeof expr === 'string' ? parseCron(expr) : expr
    return (
        c.minute.has(date.getMinutes()) &&
        c.hour.has(date.getHours()) &&
        c.month.has(date.getMonth() + 1) &&
        dayOk(c, date)
    )
}

export function nextRuns(expr, from = new Date(), count = 3) {
    const c = parseCron(expr)
    const out = []
    const d = new Date(from)
    d.setSeconds(0, 0)
    d.setMinutes(d.getMinutes() + 1)
    const limit = from.getTime() + 5 * 366 * 864e5
    while (out.length < count && d.getTime() < limit) {
        if (!c.month.has(d.getMonth() + 1)) {
            d.setMonth(d.getMonth() + 1, 1)
            d.setHours(0, 0, 0, 0)
        } else if (!dayOk(c, d)) {
            d.setDate(d.getDate() + 1)
            d.setHours(0, 0, 0, 0)
        } else if (!c.hour.has(d.getHours())) {
            d.setHours(d.getHours() + 1, 0, 0, 0)
        } else if (!c.minute.has(d.getMinutes())) {
            d.setMinutes(d.getMinutes() + 1)
        } else {
            out.push(new Date(d))
            d.setMinutes(d.getMinutes() + 1)
        }
    }
    return out
}
