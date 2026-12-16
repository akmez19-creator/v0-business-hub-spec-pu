import { NextRequest, NextResponse } from 'next/server'
import { loadContractorHome } from '@/lib/contractor-home'
import { loadRiderHome } from '@/lib/rider-home'
import { cookies } from 'next/headers'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { issueCapability, isId, PANEL_COOKIE, PANEL_TTL_SECONDS, readCapability, sealCapability, type PanelCapability } from '@/lib/admin-account-panel/capability'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const FIELDS = 'id,name,email,role,approved,phone,created_at,last_login'
const response = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } })

async function authorize(request: NextRequest) {
  if (request.method !== 'GET' && request.headers.get('origin') !== request.nextUrl.origin) {
    return { error: response({ error: 'Request origin was not accepted.' }, 403) } as const
  }
  const client = await createClient()
  const { data: { user }, error } = await client.auth.getUser()
  if (error || !user) return { error: response({ error: 'Please sign in again.' }, 401) } as const
  const { data: actor, error: actorError } = await client.from('profiles').select('role').eq('id', user.id).single()
  if (actorError || actor?.role !== 'admin') return { error: response({ error: 'Administrator access is required.' }, 403) } as const
  return { actorId: user.id } as const
}

function persist(capability: PanelCapability, body: unknown) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) return response({ error: 'Account panel is unavailable. Please try later.' }, 503)
  const result = response(body)
  result.cookies.set(PANEL_COOKIE, sealCapability(capability, secret), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict',
    path: '/api/admin/account-panel', maxAge: PANEL_TTL_SECONDS,
  })
  return result
}

async function currentView(actorId: string, viewId: unknown) {
  const store = await cookies()
  const view = readCapability(store.get(PANEL_COOKIE)?.value, process.env.SUPABASE_SERVICE_ROLE_KEY || '', actorId)
  return view && view.viewId === viewId ? view : null
}

export async function GET(request: NextRequest) {
  const auth = await authorize(request)
  if ('error' in auth) return auth.error
  const viewId = request.nextUrl.searchParams.get('viewId')
  if (viewId) {
    const view = await currentView(auth.actorId, viewId)
    if (!view) return response({ error: 'This panel session has ended. Open the account again.' }, 409)
    const db = createAdminClient()
    const { data: selected, error } = await db.from('profiles').select('id,role,rider_id,contractor_id').eq('id', view.targetId).single()
    if (error || !selected) return response({ error: 'This account is unavailable.' }, 404)
    if (!['rider', 'contractor'].includes(selected.role)) return response({ error: 'This role workspace is not connected yet.' }, 501)
    try {
      if (selected.role === 'contractor') {
        const result = await loadContractorHome(db, selected)
        return response({ kind: 'contractor', home: result?.content || null })
      }
      const home = await loadRiderHome(db, selected)
      return response({ kind: 'rider', home })
    } catch {
      return response({ error: 'Could not load this account’s workspace. Please retry.' }, 503)
    }
  }
  const page = Number(request.nextUrl.searchParams.get('page') || 0)
  if (!Number.isInteger(page) || page < 0 || page > 10000) return response({ error: 'Invalid page.' }, 400)
  const q = (request.nextUrl.searchParams.get('q') || '').trim().slice(0, 100)
  // No PostgREST filter syntax from the user. Only letters, numbers, spaces, @, dot and hyphen.
  const search = q.replace(/[^\p{L}\p{N}\s@.\-]/gu, ' ').trim()
  let query = createAdminClient().from('profiles').select(FIELDS).order('name', { ascending: true, nullsFirst: false }).order('id')
  if (search) query = query.or(`name.ilike.%${search}%,email.ilike.%${search}%`)
  const { data, error } = await query.range(page * 40, page * 40 + 40)
  if (error) return response({ error: 'Could not load accounts.' }, 503)
  return response({ people: (data || []).slice(0, 40), hasMore: (data || []).length > 40 })
}

export async function POST(request: NextRequest) {
  const auth = await authorize(request)
  if ('error' in auth) return auth.error
  const body = await request.json().catch(() => null)
  if (!isId(body?.targetId)) return response({ error: 'Choose an account.' }, 400)
  const { data: person, error } = await createAdminClient().from('profiles').select(FIELDS).eq('id', body.targetId).single()
  if (error || !person) return response({ error: 'This account is unavailable.' }, 404)
  // Selection ALWAYS starts read-only. A mode supplied by the client is ignored.
  const capability = issueCapability(auth.actorId, person.id, 'read')
  return persist(capability, { person, viewId: capability.viewId, mode: 'read', expiresAt: capability.expiresAt })
}

export async function PATCH(request: NextRequest) {
  const auth = await authorize(request)
  if ('error' in auth) return auth.error
  const body = await request.json().catch(() => null)
  const view = await currentView(auth.actorId, body?.viewId)
  if (!view) return response({ error: 'This panel session has ended. Open the account again.' }, 409)
  const db = createAdminClient()
  const { data: person, error: personError } = await db.from('profiles').select(FIELDS).eq('id', view.targetId).single()
  if (personError || !person) return response({ error: 'This account is unavailable.' }, 404)
  if (body?.operation === 'mode') {
    if (!['read', 'actions'].includes(body.mode) || body.targetId !== view.targetId) return response({ error: 'Confirm the selected account.' }, 400)
    const next = issueCapability(auth.actorId, view.targetId, body.mode)
    // Rotate the view ID so requests from the previous state cannot be reused.
    return persist(next, { person, viewId: next.viewId, mode: next.mode, expiresAt: next.expiresAt })
  }
  if (view.mode !== 'actions') return response({ error: 'This panel is read-only. Enable actions first.' }, 403)
  if (body?.operation !== 'contact' || body.targetId !== view.targetId) return response({ error: 'Unsupported action.' }, 400)
  if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 120 ||
      typeof body.phone !== 'string' || body.phone.length > 40 || !/^[\d+()\s.\-]*$/.test(body.phone)) {
    return response({ error: 'Enter a name and a valid phone number.' }, 400)
  }
  // Explicit fields and selected target only. Never accept role, email, approvals, credentials or an arbitrary patch.
  const { data: updated, error } = await db.from('profiles').update({ name: body.name.trim(), phone: body.phone.trim() || null })
    .eq('id', view.targetId).select(FIELDS).single()
  if (error || !updated) return response({ error: 'Could not save the account details.' }, 503)
  console.info('[admin-account-panel] contact updated', { actorId: auth.actorId, targetId: view.targetId, viewId: view.viewId })
  return response({ person: updated, viewId: view.viewId, mode: view.mode, expiresAt: view.expiresAt })
}

export async function DELETE(request: NextRequest) {
  const auth = await authorize(request)
  if ('error' in auth) return auth.error
  const body = await request.json().catch(() => null)
  const view = await currentView(auth.actorId, body?.viewId)
  if (!view) return response({ error: 'Panel session already ended.' }, 409)
  const result = response({ closed: true })
  result.cookies.set(PANEL_COOKIE, '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/api/admin/account-panel', maxAge: 0 })
  return result
}
