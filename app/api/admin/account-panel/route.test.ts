import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { issueCapability, PANEL_COOKIE, readCapability, sealCapability } from '@/lib/admin-account-panel/capability'

const state = vi.hoisted(() => ({ actorId: '00000000-0000-4000-8000-000000000001', role: 'admin', cookie: undefined as string | undefined, writes: vi.fn(), adminFactory: vi.fn(), selected: '' }))
const person = { id: '00000000-0000-4000-8000-000000000002', name: 'Test Rider', email: 'test@example.invalid', role: 'rider', phone: null, approved: true, created_at: '', last_login: null }
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => state.cookie ? { value: state.cookie } : undefined }) }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.actorId ? { id: state.actorId } : null }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: state.role }, error: null }) }) }) }) }),
  createAdminClient: () => {
    state.adminFactory()
    return { from: () => {
      const chain: any = {
        select: (fields: string) => { state.selected = fields; return chain },
        eq: () => chain, order: () => chain, or: () => chain,
        single: async () => ({ data: person, error: null }), range: async () => ({ data: [person], error: null }),
        update: (data: unknown) => { state.writes(data); return chain },
      }
      return chain
    } }
  },
}))
vi.mock('@/lib/rider-home', () => ({ loadRiderHome: vi.fn(async () => ({ stats: { todayTotal: 2 } })) }))
import { loadRiderHome } from '@/lib/rider-home'
import { DELETE, GET, PATCH, POST } from './route'
const secret = 'unit-test-only-key'
function req(method: string, body?: unknown, origin = 'https://example.test') {
  return new NextRequest('https://example.test/api/admin/account-panel', {
    method, headers: { origin, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  })
}
function view(mode: 'read' | 'actions' = 'read') {
  const cap = issueCapability(state.actorId, person.id, mode)
  state.cookie = sealCapability(cap, secret)
  return cap
}
beforeEach(() => {
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', secret)
  state.actorId = '00000000-0000-4000-8000-000000000001'; state.role = 'admin'; state.cookie = undefined
  state.writes.mockReset(); state.adminFactory.mockReset(); state.selected = ''
})
describe('account panel authorization', () => {
  it('rejects logged-out and non-admin users before constructing a privileged client', async () => {
    state.actorId = ''
    expect((await GET(req('GET'))).status).toBe(401)
    state.actorId = person.id; state.role = 'rider'
    expect((await GET(req('GET'))).status).toBe(403)
    expect((await POST(req('POST', { targetId: person.id }))).status).toBe(403)
    expect(state.adminFactory).not.toHaveBeenCalled()
  })
  it('rejects cross-origin mutations', async () => {
    expect((await POST(req('POST', { targetId: person.id }, 'https://other.test'))).status).toBe(403)
    expect(state.adminFactory).not.toHaveBeenCalled()
  })
  it('allows directory reads with an explicit safe field list', async () => {
    expect((await GET(req('GET'))).status).toBe(200)
    expect(state.selected).not.toContain('*')
    expect(state.selected).not.toContain('password')
    expect(state.writes).not.toHaveBeenCalled()
  })
  it('always opens read-only even if the client asks for actions', async () => {
    const result = await POST(req('POST', { targetId: person.id, mode: 'actions' }))
    const data = await result.json()
    expect(data.mode).toBe('read')
    const cookie = result.cookies.get(PANEL_COOKIE)
    expect(cookie?.httpOnly).toBe(true)
    expect(readCapability(cookie?.value, secret, state.actorId)?.mode).toBe('read')
    expect(state.writes).not.toHaveBeenCalled()
  })
  it('blocks actual writes in read-only mode', async () => {
    const cap = view()
    const result = await PATCH(req('PATCH', { viewId: cap.viewId, targetId: person.id, operation: 'contact', name: 'New', phone: '' }))
    expect(result.status).toBe(403)
    expect(state.writes).not.toHaveBeenCalled()
  })
  it('rejects stale, expired and forged sessions', async () => {
    const cap = view('actions')
    const body = { operation: 'contact', viewId: 'stale', targetId: person.id, name: 'New', phone: '' }
    expect((await PATCH(req('PATCH', body))).status).toBe(409)
    state.cookie = sealCapability({ ...cap, expiresAt: Date.now() - 1 }, secret)
    expect((await PATCH(req('PATCH', { ...body, viewId: cap.viewId }))).status).toBe(409)
    state.cookie = 'forged'
    expect((await PATCH(req('PATCH', { ...body, viewId: cap.viewId }))).status).toBe(409)
    expect(state.writes).not.toHaveBeenCalled()
  })
  it('requires the selected target when enabling actions and rotates the view identifier', async () => {
    const cap = view()
    expect((await PATCH(req('PATCH', { viewId: cap.viewId, operation: 'mode', mode: 'actions', targetId: state.actorId }))).status).toBe(400)
    const result = await PATCH(req('PATCH', { viewId: cap.viewId, operation: 'mode', mode: 'actions', targetId: person.id }))
    expect(result.status).toBe(200)
    const data = await result.json()
    expect(data.viewId).not.toBe(cap.viewId)
    expect(data.mode).toBe('actions')
    state.cookie = result.cookies.get(PANEL_COOKIE)!.value
    expect((await PATCH(req('PATCH', { viewId: cap.viewId, operation: 'contact', name: 'New', phone: '', targetId: person.id }))).status).toBe(409)
    expect(state.writes).not.toHaveBeenCalled()
  })
  it('only updates allowed contact fields after action mode is enabled', async () => {
    const cap = view('actions')
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const result = await PATCH(req('PATCH', { viewId: cap.viewId, targetId: person.id, operation: 'contact', name: ' New Name ', phone: ' +230 1234 ', role: 'admin', email: 'bad@example.invalid', approved: true }))
    expect(result.status).toBe(200)
    expect(state.writes).toHaveBeenCalledExactlyOnceWith({ name: 'New Name', phone: '+230 1234' })
    log.mockRestore()
  })
  it('does not allow an action to redirect to another account or unknown operation', async () => {
    const cap = view('actions')
    for (const body of [{ operation: 'contact', targetId: state.actorId }, { operation: 'delete', targetId: person.id }]) {
      expect((await PATCH(req('PATCH', { ...body, viewId: cap.viewId, name: 'New', phone: '' }))).status).toBe(400)
    }
    expect(state.writes).not.toHaveBeenCalled()
  })
  it('loads the selected rider home only with a matching active capability', async () => {
    const cap = view()
    const request = req('GET')
    request.nextUrl.searchParams.set('viewId', cap.viewId)
    const result = await GET(request)
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ kind: 'rider', home: { stats: { todayTotal: 2 } } })
    expect(loadRiderHome).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: person.id }))
    request.nextUrl.searchParams.set('viewId', 'stale')
    expect((await GET(request)).status).toBe(409)
    expect(state.writes).not.toHaveBeenCalled()
  })
  it('closing the panel clears only the matching panel cookie, not the admin login', async () => {
    const cap = view('actions')
    const result = await DELETE(req('DELETE', { viewId: cap.viewId }))
    expect(result.status).toBe(200)
    expect(result.cookies.getAll()).toHaveLength(1)
    expect(result.cookies.get(PANEL_COOKIE)?.maxAge).toBe(0)
    expect(state.writes).not.toHaveBeenCalled()
  })
})
