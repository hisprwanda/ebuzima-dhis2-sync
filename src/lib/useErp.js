import { useEffect, useState } from 'react'
import { getDoctypeFields, listCompanies } from './erpnext.mjs'

import { sourceReady } from './source.mjs'

export const erpReady = sourceReady
const credKey = (c) => [c?.apiKey, c?.apiSecret, c?.user, c?.password, c?.database, c?.prefix, c?.final, c?.excludeCancelled, c?.deletedColumn].join('|')

// ERPNext companies (for the company pickers and tests).
export function useCompanies(baseUrl, creds) {
    const [state, setState] = useState({ companies: [], error: null })
    useEffect(() => {
        if (!erpReady(baseUrl, creds)) {
            setState({ companies: [], error: null })
            return undefined
        }
        let alive = true
        listCompanies(baseUrl, creds)
            .then((companies) => alive && setState({ companies, error: null }))
            .catch((e) => alive && setState({ companies: [], error: e.message }))
        return () => {
            alive = false
        }
    }, [baseUrl, credKey(creds)])
    return state
}

const fieldCache = new Map()

// Fields of an ERPNext doctype (cached per ERPNext URL + doctype).
export function useDoctypeFields(baseUrl, creds, doctype) {
    const [state, setState] = useState({ fields: null, error: null, loading: false })
    useEffect(() => {
        if (!doctype || !erpReady(baseUrl, creds)) {
            setState({ fields: null, error: null, loading: false })
            return undefined
        }
        const key = `${baseUrl}|${creds?.database || ''}|${creds?.prefix ?? ''}|${doctype}`
        if (fieldCache.has(key)) {
            setState({ fields: fieldCache.get(key), error: null, loading: false })
            return undefined
        }
        let alive = true
        setState({ fields: null, error: null, loading: true })
        getDoctypeFields(baseUrl, creds, doctype)
            .then((fields) => {
                fieldCache.set(key, fields)
                if (alive) setState({ fields, error: null, loading: false })
            })
            .catch((e) => alive && setState({ fields: null, error: e.message, loading: false }))
        return () => {
            alive = false
        }
    }, [baseUrl, credKey(creds), doctype])
    return state
}
