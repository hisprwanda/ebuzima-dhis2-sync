import { useEffect, useState } from 'react'
import { getDoctypeFields, listCompanies } from './erpnext.mjs'

export const erpReady = (baseUrl, creds) => !!(baseUrl && creds?.apiKey && creds?.apiSecret)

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
    }, [baseUrl, creds?.apiKey, creds?.apiSecret])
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
        const key = `${baseUrl}|${doctype}`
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
    }, [baseUrl, creds?.apiKey, creds?.apiSecret, doctype])
    return state
}
