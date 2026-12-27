import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { readCapability, issueCapability, sealCapability, PANEL_COOKIE } from './capability'
import { frameId, phoneGate } from './gate'
import { openContext, sealContext, type PhoneContext } from './context'
import { allowedDataPath, allowedRequest, DATA_ROUTE, LOOKUP_ROUTE, FRAME_HEADER, INTERNAL_HEADER, landingPage } from './policy'
import { guardServiceFetch, phoneClient, phoneFetch } from './server'
import { GET, PATCH } from '@/app/api/admin/account-panel/data/route'

const state = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ headers: async () => state.headers }))
const admin = '00000000-0000-4000-8000-000000000001'
const target = '00000000-0000-4000-8000-000000000002'
const site = 'https://app.example.test'
const db = 'https://db.example.test'
const key = 'unit-test-key'
const users = [{ id: admin, role: 'admin' }, { id: target, role: 'storekeeper', approved: true, email: 'fixture@example.invalid' }]
const mock = vi.fn()
beforeEach(() => {
  state.headers = new Headers()
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', key)
  vi.stubEnv('DB_SUPABASE_JWT_SECRET', 'unit-test-data-secret')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', db)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'unit-test-public-key')
  mock.mockReset().mockImplementation(async () => Response.json(users))
  vi.stubGlobal('fetch', mock)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

function request(path: string, method = 'GET', mode: 'read' | 'actions' = 'read') {
  const view = issueCapability(admin, target, mode)
  const req = new NextRequest(site + path, { method, headers: {
    [FRAME_HEADER]: view.viewId, origin: site, 'sec-fetch-site': 'same-origin',
    cookie: PANEL_COOKIE + '=' + sealCapability(view, key) + '; sb-auth=parent',
  } })
  return { view, req }
}
function context(write: boolean): PhoneContext {
  return { ...issueCapability(admin, target, write ? 'actions' : 'read'), role: 'storekeeper', email: 'fixture@example.invalid', canWrite: write }
}
describe('native phone requests', () => {
  it('leaves all parent requests unmarked, restores framed links and rejects unknown frames', () => {
    const { req, view } = request('/dashboard')
    req.headers.delete(FRAME_HEADER)
    expect(frameId(req)).toBeNull()
    req.headers.set('sec-fetch-dest', 'iframe')
    expect(frameId(req)).toBe('')
    req.headers.set('referer', site + '/dashboard?__phone=' + view.viewId)
    expect(frameId(req)).toBe(view.viewId)
    req.headers.set('referer', 'https://other.example/?__phone=' + view.viewId)
    expect(frameId(req)).toBe('')
  })
  it('checks the actual actor and target, then strips the parent login and signs the downstream scope', async () => {
    const { req, view } = request('/dashboard/storekeeper')
    const result = await phoneGate(req, view.viewId, admin)
    expect(result.status).toBe(200)
    expect(result.headers.get('x-middleware-request-cookie')).toBeNull()
    const value = result.headers.get('x-middleware-request-' + INTERNAL_HEADER)!
    expect(openContext(value, key)).toMatchObject({ actorId: admin, targetId: target, mode: 'read', canWrite: false, role: 'storekeeper' })
    expect(() => openContext(value + 'invalid', key)).toThrow()
    expect(readCapability(value, key, admin)).toBeNull()
  })
  it('denies stale views, revoked admins, pending targets and cross-origin writes', async () => {
    const { req, view } = request('/dashboard/riders/deliveries', 'POST', 'actions')
    expect((await phoneGate(req, 'invalid', admin)).status).toBe(409)
    expect((await phoneGate(req, view.viewId, target)).status).toBe(409)
    expect((await phoneGate(req, view.viewId, undefined)).status).toBe(409)
    req.headers.set('origin', 'https://attacker.invalid')
    expect((await phoneGate(req, view.viewId, admin)).status).toBe(403)
    expect(mock).not.toHaveBeenCalled()
    req.headers.set('origin', site)
    mock.mockResolvedValueOnce(Response.json([{ ...users[0], role: 'manager' }, users[1]]))
    expect((await phoneGate(req, view.viewId, admin)).status).toBe(403)
    mock.mockResolvedValueOnce(Response.json([users[0], { ...users[1], approved: false }]))
    expect((await phoneGate(req, view.viewId, admin)).status).toBe(403)
  })
  it('blocks writes in read mode before running handlers, including Next actions', async () => {
    for (const path of ['/dashboard/riders/deliveries', '/dashboard/storekeeper/payments', '/api/expenses', DATA_ROUTE]) {
      for (const method of ['POST','PUT','PATCH','DELETE']) {
        const { req, view } = request(path, method)
        expect((await phoneGate(req, view.viewId, admin)).status).toBe(403)
      }
    }
    expect(mock).not.toHaveBeenCalled()
  })
  it('permits only the fixed read handlers and keeps normal POSTs locked', async () => {
    for (const mode of ['read', 'actions'] as const) {
      const { req, view } = request(LOOKUP_ROUTE, 'POST', mode)
      const res = await phoneGate(req, view.viewId, admin)
      expect(res.status).toBe(200)
      expect(openContext(res.headers.get('x-middleware-request-' + INTERNAL_HEADER)!, key).canWrite).toBe(false)
    }
    const data = context(false)
    expect((await phoneFetch(data, db + '/rest/v1/rpc/get_agent_entries_for_day', { method: 'POST' })).status).toBe(200)
    expect((await phoneFetch(data, db + '/rest/v1/rpc/approve_stock_count', { method: 'POST' })).status).toBe(403)
    expect(allowedDataPath('/rest/v1/rpc/get_agent_entries_for_day','POST')).toBe(false)
  })
  it('allows operational actions after confirmation but browsing still cannot write', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    for (const method of ['GET','POST']) {
      const { req, view } = request('/dashboard/storekeeper/payments', method, 'actions')
      const result = await phoneGate(req, view.viewId, admin)
      expect(result.status).toBe(200)
      expect(openContext(result.headers.get('x-middleware-request-' + INTERNAL_HEADER)!, key).canWrite).toBe(method === 'POST')
    }
    expect(log).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actorId: admin, targetId: target }))
    log.mockRestore()
  })
  it('uses native mobile paths and refuses unrelated integrations', () => {
    expect(landingPage('rider')).toBe('/dashboard/riders')
    expect(landingPage('contractor')).toBe('/dashboard/contractors')
    expect(landingPage('storekeeper')).toBe('/dashboard/storekeeper')
    expect(landingPage('supplier')).toBe('/supplier')
    for (const role of ['admin','manager','marketing_agent','marketing_back_office','marketing_front_office'] as const) expect(landingPage(role)).toBe('/dashboard')
    for (const path of ['/api/cron/run','/api/account/linked','/auth/sign-out','/api/admin/account-panel','/api/extension','/api/webhooks/test']) {
      expect(allowedRequest(path,'POST',true)).toBe(false)
    }
    for (const path of ['https://other.invalid','/auth/v1/users','/rest/v1/rpc/run','/rest/v1/../profiles','/storage/v1/object/reels/../../auth']) expect(allowedDataPath(path,'POST')).toBe(false)
  })
})
describe('data boundary', () => {
  it('applies ordinary row permissions for the target and redacts private fields', async () => {
    const client = phoneClient(context(false))
    expect((await client.auth.getUser()).data.user?.id).toBe(target)
    mock.mockResolvedValueOnce(Response.json([{ id: target, password_plain: 'forbidden', child: { refresh_token: 'forbidden' } }]))
    const { data, error } = await client.from('profiles').select('*').eq('id', target)
    expect(error).toBeNull()
    expect(data).toEqual([{ id: target, child: {} }])
    const downstream = mock.mock.calls[0][0] as Request
    const token = downstream.headers.get('authorization')!
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
    expect(claims).toMatchObject({ sub: target, role: 'authenticated', app_metadata: { support_actor: admin } })
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(45)
  })
  it('protects privileged reads and forbids auth, credential and out-of-origin calls', async () => {
    state.headers.set(INTERNAL_HEADER, sealContext(context(false), key))
    expect((await guardServiceFetch(db + '/rest/v1/deliveries', { method: 'PATCH' })).status).toBe(403)
    expect((await phoneFetch(context(true), db + '/auth/v1/admin/users')).status).toBe(403)
    expect((await phoneFetch(context(true), 'https://external.invalid/rest/v1/deliveries')).status).toBe(403)
    expect((await phoneFetch(context(true), db + '/rest/v1/profiles?id=eq.' + target, { method: 'PATCH', body: JSON.stringify({ role: 'admin' }) })).status).toBe(403)
    expect(mock).not.toHaveBeenCalled()
  })
  it('enforces browser data access separately and never sends the admin cookie downstream', async () => {
    const { req } = request(DATA_ROUTE + '?resource=/rest/v1/deliveries', 'PATCH', 'actions')
    expect((await PATCH(req)).status).toBe(403)
    state.headers.set(INTERNAL_HEADER, sealContext(context(false), key))
    expect((await PATCH(req)).status).toBe(403)
    state.headers.set(INTERNAL_HEADER, sealContext(context(true), key))
    expect((await PATCH(req)).status).toBe(200)
    expect(mock.mock.calls[0][0].headers.has('cookie')).toBe(false)
    expect((await GET(request(DATA_ROUTE + '?resource=/auth/v1/users').req)).status).toBe(403)
  })
  it('limits the browser to delivery columns in shared settings, even in actions mode', async () => {
    state.headers.set(INTERNAL_HEADER, sealContext(context(true), key))
    const data = (query: string, table = 'extension_settings', method = 'GET') =>
      request(DATA_ROUTE + '?resource=/rest/v1/' + table + '&query=' + encodeURIComponent(query), method, 'actions').req
    for (const q of ['', 'select=*', 'select=holidays,ai_reply_prompt', 'select=purchaser_prompt',
      'select=holidays&select=*', 'select=holidays&ai_reply_prompt=not.is.null']) {
      expect((await GET(data(q))).status).toBe(403)
    }
    expect((await GET(data('select=id,settings:extension_settings(*)', 'profiles'))).status).toBe(403)
    expect((await PATCH(data('select=id', 'extension_settings', 'PATCH'))).status).toBe(403)
    expect(mock).not.toHaveBeenCalled()
    expect((await GET(data('select=holidays,cutoff_time&id=eq.1'))).status).toBe(200)
    expect(mock).toHaveBeenCalledOnce()
  })
  it('leaves ordinary unframed service calls unchanged', async () => {
    await guardServiceFetch(db + '/rest/v1/deliveries', { method: 'PATCH' })
    expect(mock).toHaveBeenCalledWith(db + '/rest/v1/deliveries', { method: 'PATCH' })
  })
})
