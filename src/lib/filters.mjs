// Visual filter builder <-> ERPNext filter JSON ([[field, operator, value], ...]).
export const OPERATORS = ['=', '!=', '>', '<', '>=', '<=', 'like', 'not like', 'in', 'not in', 'is']

const NUMERIC = new Set(['Int', 'Float', 'Currency', 'Percent', 'Check', 'Long Int'])

// -> { rows: [{field, op, value, num}] } or { raw: true } when the JSON is too advanced for rows
export function parseFilters(text) {
    const t = (text || '').trim()
    if (!t) return { rows: [] }
    let arr
    try {
        arr = JSON.parse(t)
    } catch (e) {
        return { raw: true }
    }
    if (
        !Array.isArray(arr) ||
        !arr.every(
            (f) => Array.isArray(f) && f.length === 3 && typeof f[0] === 'string' && OPERATORS.includes(f[1])
        )
    ) {
        return { raw: true }
    }
    return {
        rows: arr.map(([field, op, value]) => ({
            field,
            op,
            value: Array.isArray(value) ? value.join(', ') : String(value),
            num: typeof value === 'number',
        })),
    }
}

// rows -> JSON string; incomplete rows are left out. fieldTypes: { fieldname: fieldtype }
export function serializeFilters(rows, fieldTypes = {}) {
    const out = []
    for (const r of rows) {
        if (!r.field || !r.op) continue
        const raw = String(r.value ?? '').trim()
        if (raw === '') continue
        let value = raw
        if (r.op === 'in' || r.op === 'not in') {
            value = raw.split(',').map((x) => x.trim()).filter(Boolean)
        } else if (
            r.op !== 'is' &&
            r.op !== 'like' &&
            r.op !== 'not like' &&
            (r.num || NUMERIC.has(fieldTypes[r.field])) &&
            raw !== '' &&
            Number.isFinite(Number(raw))
        ) {
            value = Number(raw)
        }
        out.push([r.field, r.op, value])
    }
    return out.length ? JSON.stringify(out) : ''
}
