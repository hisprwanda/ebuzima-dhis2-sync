export const SCHEMES = ['UID', 'CODE', 'NAME']

const norm = (s) => String(s ?? '').trim().toLowerCase()

// The identifier of an item under a scheme (what DHIS2 expects in dataValueSets).
export function identifier(item, scheme) {
    if (!item) return ''
    if (scheme === 'CODE') return item.code || ''
    if (scheme === 'NAME') return item.name || ''
    return item.id
}

// Find exactly one item whose uid / code / name equals `key`.
// Returns { item } or { error }.
export function findBy(list, key, by) {
    const k = String(key ?? '').trim()
    if (!k) return { error: 'Empty value' }
    let hits
    if (by === 'CODE') hits = list.filter((x) => x.code && norm(x.code) === norm(k))
    else if (by === 'NAME')
        hits = list.filter((x) => norm(x.name) === norm(k) || norm(x.displayName) === norm(k))
    else hits = list.filter((x) => x.id === k)
    if (hits.length === 1) return { item: hits[0] }
    if (hits.length === 0) return { error: `No match for ${by.toLowerCase()} "${k}"` }
    return { error: `${hits.length} items share ${by.toLowerCase()} "${k}"` }
}
