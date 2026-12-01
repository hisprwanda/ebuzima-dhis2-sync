export const normKey = (k) => String(k ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

function detectDelimiter(text) {
    const firstLine = text.split(/\r?\n/)[0] || ''
    const counts = { ',': 0, ';': 0, '\t': 0 }
    let quoted = false
    for (const ch of firstLine) {
        if (ch === '"') quoted = !quoted
        else if (!quoted && ch in counts) counts[ch]++
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0]
}

export function parseCsvRows(input) {
    const text = String(input).replace(/^﻿/, '')
    const delim = detectDelimiter(text)
    const rows = []
    let row = []
    let cell = ''
    let quoted = false
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (quoted) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    cell += '"'
                    i++
                } else quoted = false
            } else cell += ch
        } else if (ch === '"') quoted = true
        else if (ch === delim) {
            row.push(cell)
            cell = ''
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && text[i + 1] === '\n') i++
            row.push(cell)
            rows.push(row)
            row = []
            cell = ''
        } else cell += ch
    }
    if (cell !== '' || row.length) {
        row.push(cell)
        rows.push(row)
    }
    return rows
}

// Returns { headers, rows } where each row is an object keyed by normalised header.
export function parseCsv(text) {
    const all = parseCsvRows(text).filter((r) => r.some((c) => c.trim() !== ''))
    if (!all.length) return { headers: [], rows: [] }
    const headers = all[0].map(normKey)
    const rows = all.slice(1).map((r) =>
        Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()]))
    )
    return { headers, rows }
}

export function toCsv(columns, rows) {
    const esc = (v) => {
        const s = String(v ?? '')
        return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    return [
        columns.join(','),
        ...rows.map((r) => columns.map((c) => esc(r[c])).join(',')),
    ].join('\n')
}
