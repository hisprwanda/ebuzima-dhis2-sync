// ClickHouse as the data source: the replicated ERPNext / eBuzima tables are read through ClickHouse's
// HTTP interface with a user name and password.
//
// The rest of the app asks for data the way ERPNext's REST API takes it (doctype, fields, filters,
// or_filters, group_by, order_by, paging, child tables by `parent`). This module turns exactly those
// requests into ClickHouse SQL, so the counting engine, the record engine, linked records, stock and
// everything built on them work unchanged. Nothing user-typed is ever concatenated into SQL as it is:
// field names must be plain identifiers, doctype names are checked and quoted, and every value is
// written as an escaped literal.
//
// How a doctype maps to a table:  <database>.`<prefix><Doctype name>`   e.g.  ebuzima.`tabPatient Encounter`
// Replica settings (all in `creds`):
//   database        the database that holds the replicated tables
//   prefix          table-name prefix, default "tab"
//   final           read with FINAL where the table engine merges rows (Replacing, Collapsing, Summing, ...), so superseded versions are not counted
//   excludeCancelled add "docstatus < 2" to every table that has that column (cancelled documents)
//   deletedColumn   optional column of the replica that marks deleted rows (e.g. _is_deleted): rows where it is not 0 are left out
// The ClickHouse user should be a read-only user limited to that database. The app sends no query
// settings, so the server's own profile and quotas apply.

const ERR = (status, message) => {
    const e = new Error(message)
    e.status = status
    return e
}

export const isClickHouse = (creds) => !!creds && creds.kind === 'clickhouse'

const b64 = (s) => {
    const bytes = new TextEncoder().encode(s)
    let bin = ''
    bytes.forEach((b) => (bin += String.fromCharCode(b)))
    return typeof btoa === 'function' ? btoa(bin) : Buffer.from(bin, 'binary').toString('base64')
}

export function chSettings(creds) {
    return {
        database: String(creds.database || '').trim(),
        prefix: creds.prefix === undefined || creds.prefix === null ? 'tab' : String(creds.prefix),
        final: creds.final !== false,
        excludeCancelled: creds.excludeCancelled !== false,
        deletedColumn: String(creds.deletedColumn || '').trim(),
    }
}

// ---- escaping ---------------------------------------------------------------------------------
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
const q = (name) => {
    if (!IDENT.test(String(name))) throw ERR(417, `Not a valid field name: ${String(name).slice(0, 60)}`)
    return '`' + name + '`'
}
const DOCTYPE = /^[A-Za-z0-9 _\-.()/&']+$/
export const tableOf = (creds, doctype) => {
    const s = chSettings(creds)
    if (!s.database || !IDENT.test(s.database)) throw ERR(400, 'Enter the ClickHouse database name')
    if (!DOCTYPE.test(String(doctype))) throw ERR(417, `Not a valid doctype name: ${String(doctype).slice(0, 60)}`)
    const t = `${s.prefix}${doctype}`
    if (/[`\\]/.test(t)) throw ERR(417, 'Not a valid doctype name')
    return { db: s.database, table: t, sql: `\`${s.database}\`.\`${t}\`` }
}
export function lit(v) {
    if (v === null || v === undefined) return 'NULL'
    if (typeof v === 'number') {
        if (!Number.isFinite(v)) throw ERR(417, 'Not a valid number')
        return String(v)
    }
    if (typeof v === 'boolean') return v ? '1' : '0'
    return (
        "'" +
        String(v)
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "\\'")
            .replace(/\n/g, '\\n')
            .replace(/\r/g, '\\r')
            .replace(/\t/g, '\\t')
            .replace(/\0/g, '\\0') +
        "'"
    )
}

// ---- HTTP ---------------------------------------------------------------------------------------
const numericType = /^(Nullable\()?(LowCardinality\()?(U?Int|Float|Decimal|Bool)/

export async function runSql(baseUrl, creds, sql, { timeoutMs = 120000 } = {}) {
    const origin = typeof window !== 'undefined' ? window.location.origin : undefined
    const url = new URL(String(baseUrl).replace(/\/$/, '') + '/', origin)
    const db = chSettings(creds).database
    if (db) url.searchParams.set('database', db)
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    let res
    try {
        res = await fetch(url.toString(), {
            method: 'POST',
            headers: {
                Authorization: `Basic ${b64(`${creds.user || ''}:${creds.password || ''}`)}`,
                'Content-Type': 'text/plain; charset=utf-8',
                Accept: 'application/json',
            },
            body: `${sql}\nFORMAT JSON`,
            signal: ctrl.signal,
        })
    } catch (e) {
        if (e.name === 'AbortError') {
            const err = new Error('ClickHouse request timed out')
            err.timeout = true
            throw err
        }
        throw e
    } finally {
        clearTimeout(timer)
    }
    const text = await res.text()
    if (!res.ok) {
        const err = new Error(`ClickHouse ${res.status}: ${text.slice(0, 300)}`)
        err.status = res.status
        err.retryAfterMs = Number(res.headers?.get?.('retry-after')) * 1000 || 0
        throw err
    }
    let body
    try {
        body = JSON.parse(text)
    } catch (e) {
        throw ERR(502, 'ClickHouse returned something that is not JSON. Check the URL (it should be the HTTP port, usually 8123 or 8443).')
    }
    const types = Object.fromEntries((body.meta || []).map((m) => [m.name, m.type]))
    // 64-bit integers and decimals arrive as strings: make them numbers
    return (body.data || []).map((row) => {
        const o = {}
        for (const [k, v] of Object.entries(row)) o[k] = typeof v === 'string' && numericType.test(types[k] || '') ? Number(v) : v
        return o
    })
}

// ---- column types ----------------------------------------------------------------------------------
const columnCache = new Map()
export const clearClickHouseCache = () => columnCache.clear()
const kindOfType = (t) => {
    const s = String(t)
    if (/^(Nullable\()?(LowCardinality\()?Date(32)?\b(?!Time)/.test(s) && !/DateTime/.test(s)) return 'date'
    if (/DateTime/.test(s)) return 'datetime'
    if (numericType.test(s)) return 'num'
    return 'str'
}

// Map(column -> { type, kind }) of a doctype's table
export async function columnsOf(baseUrl, creds, doctype) {
    const { db, table } = tableOf(creds, doctype)
    const key = `${baseUrl}|${db}|${table}`
    const hit = columnCache.get(key)
    if (hit && Date.now() - hit.at < 300000) return hit.cols
    const rows = await runSql(baseUrl, creds, `SELECT name, type FROM system.columns WHERE database = ${lit(db)} AND table = ${lit(table)} ORDER BY position`)
    if (!rows.length) throw ERR(417, `Table ${table} was not found in database ${db} (check the database name and table prefix)`)
    const cols = new Map(rows.map((r) => [r.name, { type: r.type, kind: kindOfType(r.type) }]))
    // FINAL only exists for the engines that merge rows; plain MergeTree and views refuse it
    const eng = await runSql(baseUrl, creds, `SELECT engine FROM system.tables WHERE database = ${lit(db)} AND name = ${lit(table)}`)
    cols.engine = eng[0]?.engine || ''
    columnCache.set(key, { at: Date.now(), cols })
    return cols
}

// ---- translating filters -------------------------------------------------------------------------------
const isDateOnly = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const isDateTimeStr = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?/.test(v)
const normDT = (v) => String(v).replace('T', ' ').padEnd(19, ':00').slice(0, 19)

// literal of a date bound for a column kind. side: 'lo' | 'hi' (a date-only bound is the start / end of that day)
function dateLit(kind, v, side) {
    if (kind === 'date') return lit(String(v).slice(0, 10))
    if (isDateOnly(v)) return lit(`${v} ${side === 'hi' ? '23:59:59' : '00:00:00'}`)
    if (isDateTimeStr(v)) return lit(normDT(v))
    return lit(v)
}

function condition(col, kind, op, v) {
    const c = q(col)
    const temporal = kind === 'date' || kind === 'datetime' || (kind === 'str' && (isDateOnly(v) || isDateTimeStr(v)))
    const one = (x) => (kind === 'num' ? lit(Number(x)) : lit(x))
    switch (String(op).toLowerCase()) {
        case '=':
            return temporal && kind !== 'str' && isDateOnly(v) && kind === 'datetime'
                ? `(${c} >= ${dateLit(kind, v, 'lo')} AND ${c} <= ${dateLit(kind, v, 'hi')})`
                : `${c} = ${one(v)}`
        case '!=':
            return kind === 'str' ? `(${c} IS NULL OR ${c} != ${one(v)})` : `${c} != ${one(v)}`
        case '<':
            return `${c} < ${temporal ? dateLit(kind, v, 'lo') : one(v)}`
        case '<=':
            return `${c} <= ${temporal ? dateLit(kind, v, 'hi') : one(v)}`
        case '>':
            return `${c} > ${temporal ? dateLit(kind, v, 'hi') : one(v)}`
        case '>=':
            return `${c} >= ${temporal ? dateLit(kind, v, 'lo') : one(v)}`
        case 'between': {
            if (!Array.isArray(v) || v.length !== 2) throw ERR(417, 'between needs two values')
            const t2 = temporal || isDateOnly(v[0]) || isDateTimeStr(v[0])
            return t2 ? `(${c} >= ${dateLit(kind, v[0], 'lo')} AND ${c} <= ${dateLit(kind, v[1], 'hi')})` : `(${c} >= ${one(v[0])} AND ${c} <= ${one(v[1])})`
        }
        case 'in':
        case 'not in': {
            const list = Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim())
            if (!list.length) return String(op).toLowerCase() === 'in' ? '0' : '1'
            return `${c} ${String(op).toLowerCase() === 'in' ? 'IN' : 'NOT IN'} (${list.map(one).join(', ')})`
        }
        case 'like':
            return `toString(${c}) ILIKE ${lit(v)}`
        case 'not like':
            return `(${c} IS NULL OR toString(${c}) NOT ILIKE ${lit(v)})`
        case 'is': {
            const set = String(v).toLowerCase() === 'set'
            if (kind === 'str') return set ? `(${c} IS NOT NULL AND ${c} != '')` : `(${c} IS NULL OR ${c} = '')`
            return set ? `${c} IS NOT NULL` : `${c} IS NULL`
        }
        default:
            throw ERR(417, `Unsupported condition operator: ${op}`)
    }
}

function whereOf(cols, params, creds) {
    const parts = []
    const known = (f) => {
        if (!IDENT.test(String(f))) throw ERR(417, `Not a valid field name: ${String(f).slice(0, 60)}`)
        const c = cols.get(f)
        if (!c) throw ERR(417, `Unknown column ${f}`)
        return c
    }
    for (const f of params.filters || []) {
        const [field, op, value] = f
        parts.push(condition(field, known(field).kind, op, value))
    }
    if (params.or_filters && params.or_filters.length) {
        parts.push('(' + params.or_filters.map(([field, op, value]) => condition(field, known(field).kind, op, value)).join(' OR ') + ')')
    }
    if (params.parent) {
        if (!cols.has('parenttype')) throw ERR(417, 'This table is not a child table (it has no parenttype column)')
        parts.push(`\`parenttype\` = ${lit(params.parent)}`)
    }
    const s = chSettings(creds)
    if (s.excludeCancelled && cols.has('docstatus')) parts.push(cols.get('docstatus').kind === 'num' ? '`docstatus` < 2' : 'toInt32OrZero(`docstatus`) < 2')
    if (s.deletedColumn) {
        if (!IDENT.test(s.deletedColumn)) throw ERR(400, 'The "deleted rows" column name is not valid')
        if (cols.has(s.deletedColumn)) parts.push(`\`${s.deletedColumn}\` = 0`)
    }
    return parts.length ? `WHERE ${parts.join('\n  AND ')}` : ''
}

const useFinal = (creds, cols) => (chSettings(creds).final && /Replacing|Collapsing|Summing|Aggregating|Coalescing/.test(cols.engine || '') ? ' FINAL' : '')

const AGG = /^(count|sum)\(\s*(\*|`?[A-Za-z_]\w*`?)\s*\)(?:\s+as\s+([A-Za-z_]\w*))?$/i

// SQL for a get_list style request, and how to read its answer
export async function buildSelect(baseUrl, creds, params) {
    const cols = await columnsOf(baseUrl, creds, params.doctype)
    const { sql: from } = tableOf(creds, params.doctype)
    const select = []
    let aggregate = false
    for (const f of params.fields && params.fields.length ? params.fields : ['name']) {
        const m = AGG.exec(String(f).trim())
        if (m) {
            aggregate = true
            const fn = m[1].toLowerCase()
            const arg = m[2].replace(/`/g, '')
            const alias = m[3] || fn
            let expr
            if (fn === 'count') expr = arg === '*' ? 'count()' : `count(${q(arg)})`
            else {
                const c = cols.get(arg)
                if (!c) throw ERR(417, `Unknown column ${arg}`)
                expr = c.kind === 'num' ? `sum(${q(arg)})` : `sum(toFloat64OrZero(toString(${q(arg)})))`
            }
            select.push(`${expr} AS ${q(alias)}`)
        } else {
            if (!IDENT.test(String(f))) throw ERR(417, `Not a valid field name: ${String(f).slice(0, 60)}`)
            if (!cols.has(f)) throw ERR(417, `Unknown column ${f}`)
            select.push(q(f))
        }
    }
    let sql = `SELECT ${select.join(', ')}\nFROM ${from}${useFinal(creds, cols)}\n${whereOf(cols, params, creds)}`
    if (params.group_by) {
        const g = String(params.group_by).split(',').map((s) => s.trim().replace(/`/g, '')).filter(Boolean)
        g.forEach((x) => {
            if (!cols.has(x)) throw ERR(417, `Unknown column ${x}`)
        })
        sql += `\nGROUP BY ${g.map(q).join(', ')}`
    }
    let order = params.order_by
    if (!order && !aggregate && !params.group_by && cols.has('name')) order = 'name asc'
    if (order && !(aggregate && !params.group_by)) {
        const parts = String(order).split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
            const m = /^`?([A-Za-z_]\w*)`?(?:\s+(asc|desc))?$/i.exec(s)
            if (!m) throw ERR(417, `Not a valid sort order: ${s.slice(0, 60)}`)
            if (!cols.has(m[1]) && !select.some((x) => x.endsWith('AS ' + q(m[1])))) throw ERR(417, `Unknown column ${m[1]}`)
            return `${q(m[1])} ${(m[2] || 'asc').toUpperCase()}`
        })
        if (parts.length) sql += `\nORDER BY ${parts.join(', ')}`
    }
    const len = params.limit_page_length
    if (len !== undefined && len !== null && Number(len) > 0) {
        sql += `\nLIMIT ${Math.floor(Number(len))}`
        if (Number(params.limit_start) > 0) sql += ` OFFSET ${Math.floor(Number(params.limit_start))}`
    }
    return sql
}

// ---- what the ERPNext layer calls ---------------------------------------------------------------------------
const LINKS = { company: 'Company', patient: 'Patient', practitioner: 'Healthcare Practitioner', item_code: 'Item', customer: 'Customer', supplier: 'Supplier', warehouse: 'Warehouse', encounter: 'Patient Encounter' }
const fieldTypeOf = (name, type) => {
    const kind = kindOfType(type)
    if (kind === 'date') return 'Date'
    if (kind === 'datetime') return 'Datetime'
    if (kind === 'num') return /Float|Decimal/.test(type) ? 'Float' : 'Int'
    if (LINKS[name]) return 'Link'
    return 'Data'
}

export async function chTest(baseUrl, creds) {
    const s = chSettings(creds)
    const who = await runSql(baseUrl, creds, 'SELECT currentUser() AS user, version() AS version')
    let tables = 0
    let hasCompany = false
    if (s.database) {
        const t = await runSql(baseUrl, creds, `SELECT name FROM system.tables WHERE database = ${lit(s.database)} AND startsWith(name, ${lit(s.prefix)})`)
        tables = t.length
        hasCompany = t.some((r) => r.name === `${s.prefix}Company`)
    }
    return { user: who[0].user, version: who[0].version, database: s.database, tables, hasCompany }
}

// Answers in the shape of the ERPNext API: { message } or { docs }
export async function chCall(baseUrl, creds, method, params = {}) {
    const timeoutMs = params.__timeoutMs
    switch (method) {
        case 'frappe.auth.get_logged_user': {
            const r = await runSql(baseUrl, creds, 'SELECT currentUser() AS user', { timeoutMs })
            return { message: r[0].user }
        }
        case 'frappe.utils.change_log.get_versions': {
            const r = await runSql(baseUrl, creds, 'SELECT version() AS version', { timeoutMs })
            return { message: { clickhouse: { title: 'ClickHouse', version: r[0].version } } }
        }
        case 'frappe.desk.form.load.getdoctype': {
            const cols = await columnsOf(baseUrl, creds, params.doctype)
            const fields = [...cols.entries()]
                .filter(([name]) => !name.startsWith('_'))
                .map(([name, c]) => ({
                    fieldname: name,
                    label: name.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase()),
                    fieldtype: fieldTypeOf(name, c.type),
                    options: LINKS[name] && fieldTypeOf(name, c.type) === 'Link' ? LINKS[name] : '',
                }))
            return { docs: [{ name: params.doctype, fields }] }
        }
        case 'frappe.client.get_count': {
            const cols = await columnsOf(baseUrl, creds, params.doctype)
            const { sql: from } = tableOf(creds, params.doctype)
            const sql = `SELECT count() AS c\nFROM ${from}${useFinal(creds, cols)}\n${whereOf(cols, { filters: params.filters }, creds)}`
            const r = await runSql(baseUrl, creds, sql, { timeoutMs })
            return { message: Number(r[0].c) }
        }
        case 'frappe.client.get_list': {
            if (params.doctype === 'DocType') return { message: await searchTables(baseUrl, creds, params) }
            if (params.doctype === 'Report') return { message: [] }
            const sql = await buildSelect(baseUrl, creds, params)
            return { message: await runSql(baseUrl, creds, sql, { timeoutMs }) }
        }
        case 'frappe.desk.query_report.run':
            throw ERR(501, 'ERPNext reports cannot run on ClickHouse. Rebuild this indicator as a table mapping.')
        default:
            throw ERR(501, `This is not available when reading from ClickHouse (${method})`)
    }
}

// the "doctype" list: tables of the database; child tables have a parenttype column
async function searchTables(baseUrl, creds, params) {
    const s = chSettings(creds)
    if (!s.database) throw ERR(400, 'Enter the ClickHouse database name')
    const filters = params.filters || []
    const txt = (filters.find((f) => f[0] === 'name') || [0, 0, ''])[2].replace(/%/g, '')
    const istable = filters.find((f) => f[0] === 'istable')
    const tables = await runSql(baseUrl, creds, `SELECT name FROM system.tables WHERE database = ${lit(s.database)} AND startsWith(name, ${lit(s.prefix)}) AND name ILIKE ${lit('%' + txt + '%')} ORDER BY name LIMIT 400`)
    const children = new Set((await runSql(baseUrl, creds, `SELECT DISTINCT table FROM system.columns WHERE database = ${lit(s.database)} AND name = 'parenttype' AND startsWith(table, ${lit(s.prefix)})`)).map((r) => r.table))
    return tables
        .filter((t) => !istable || (istable[2] ? children.has(t.name) : !children.has(t.name)))
        .slice(0, 60)
        .map((t) => ({ name: t.name.slice(s.prefix.length), module: children.has(t.name) ? 'child table' : '' }))
}
