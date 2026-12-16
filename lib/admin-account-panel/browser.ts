import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { DATA_ROUTE, FRAME_HEADER, FRAME_PARAM } from './policy'

declare global {
  interface Window { readonly __mbmPhone?: string }
}

export function activePhone() {
  if (typeof window === 'undefined' || window === window.top) return null
  return window.__mbmPhone || new URL(window.location.href).searchParams.get(FRAME_PARAM)
}

export function browserPhoneClient(id: string) {
  const db = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const client = createSupabaseClient(db, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const source = new Request(input, init)
      const url = new URL(source.url)
      if (url.origin !== new URL(db).origin) throw new Error('Invalid data destination')
      const params = new URLSearchParams({ resource: url.pathname, query: url.search })
      const headers = new Headers(source.headers)
      headers.delete('authorization')
      headers.delete('apikey')
      headers.set(FRAME_HEADER, id)
      return fetch(DATA_ROUTE + '?' + params, {
        method: source.method, headers, credentials: 'same-origin', cache: 'no-store',
        signal: source.signal, body: source.body ? await source.arrayBuffer() : undefined,
      })
    } },
  })
  const auth = {
    getUser: async () => {
      const response = await fetch(DATA_ROUTE + '?resource=me', { headers: { [FRAME_HEADER]: id }, cache: 'no-store' })
      return response.ok ? response.json() : { data: { user: null }, error: new Error('Account view ended') }
    },
    signOut: async () => {
      window.parent.postMessage({ type: 'mbm-phone-close', viewId: id }, location.origin)
      return { error: null }
    },
  }
  return new Proxy(client, { get(target, property, receiver) {
    return property === 'auth' ? auth : Reflect.get(target, property, receiver)
  } })
}
