import 'server-only'
import { createHmac } from 'node:crypto'
import { headers } from 'next/headers'
import { createClient as createSupabaseClient, type User } from '@supabase/supabase-js'
import { INTERNAL_HEADER, isRead } from './policy'
import { openContext, panelSecret, type PhoneContext } from './context'

export async function phoneContext() {
  const header = (await headers()).get(INTERNAL_HEADER)
  return header === null ? null : openContext(header, panelSecret())
}

function forbidden() {
  return Response.json({ message: 'This operation is not available in the account view.' }, { status: 403 })
}

// Only PostgREST and Storage receive a short-lived, ordinary authenticated
// identity. It is never returned to the browser, persisted or used for Auth.
function dataAuthorization(view: PhoneContext) {
  const key = process.env.DB_SUPABASE_JWT_SECRET || process.env.SUPABASE_JWT_SECRET
  if (!key || view.expiresAt <= Date.now()) throw new Error('Account view is unavailable')
  const now = Math.floor(Date.now() / 1000)
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const value = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({
    aud: 'authenticated', role: 'authenticated', sub: view.targetId, email: view.email,
    iat: now, exp: Math.min(now + 45, Math.floor(view.expiresAt / 1000)),
    app_metadata: { support_actor: view.actorId, support_view: view.viewId, support_mode: view.mode },
  })
  return 'Bearer ' + value + '.' + createHmac('sha256', key).update(value).digest('base64url')
}

function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/password|refresh_token|access_token|secret_key|magic_link/i.test(key))
    .map(([key, field]) => [key, clean(field)]))
}

export async function phoneFetch(view: PhoneContext, input: RequestInfo | URL, init?: RequestInit, privileged = false) {
  const request = new Request(input, init)
  const url = new URL(request.url)
  const db = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!)
  const read = isRead(request.method)
  if (url.origin !== db.origin || !/^\/(rest|storage)\/v1\//.test(url.pathname) ||
      (!read && !view.canWrite) || view.expiresAt <= Date.now()) return forbidden()
  // An existing business handler may intentionally use the server admin client,
  // but no framed request can use Supabase Auth or change credentials/roles.
  if (!read && url.pathname === '/rest/v1/profiles') {
    const patch = await request.clone().json().catch(() => null)
    if (request.method !== 'PATCH' || url.searchParams.getAll('id').length !== 1 ||
        url.searchParams.get('id') !== 'eq.' + view.targetId || !patch || Array.isArray(patch) ||
        Object.keys(patch).some(key => !['name','phone','updated_at','avatar_url','avatar','device_type','language','theme','profile_image'].includes(key))) {
      return forbidden()
    }
  }
  if (!privileged) {
    request.headers.set('apikey', process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
    request.headers.set('Authorization', dataAuthorization(view))
  }
  const response = await fetch(request, { cache: 'no-store', redirect: 'error' })
  if (!response.ok || request.method === 'HEAD' || !response.body ||
      !response.headers.get('content-type')?.includes('json')) return response
  const body = clean(await response.json())
  const headers = new Headers(response.headers)
  for (const key of ['content-length', 'content-encoding', 'transfer-encoding', 'set-cookie']) headers.delete(key)
  return Response.json(body, { status: response.status, headers })
}

export function phoneClient(view: PhoneContext) {
  const client = createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: (input, init) => phoneFetch(view, input, init) } },
  )
  // No sign-out, session switch, password reset or credential API in the frame.
  const user = { id: view.targetId, email: view.email, role: 'authenticated', aud: 'authenticated',
    app_metadata: {}, user_metadata: {} } as User
  return new Proxy(client, { get(target, property, receiver) {
    if (property === 'auth') return { getUser: async () => ({ data: { user }, error: null }) }
    return Reflect.get(target, property, receiver)
  } })
}

// Shared service clients are also used by background jobs outside a Next
// request. Only the documented absence of a request is treated as unframed.
export async function guardServiceFetch(input: RequestInfo | URL, init?: RequestInit) {
  let view: PhoneContext | null
  try { view = await phoneContext() }
  catch (error) {
    if (!(error instanceof Error && error.message.includes('outside a request scope'))) throw error
    view = null
  }
  return view ? phoneFetch(view, input, init, true) : fetch(input, init)
}
