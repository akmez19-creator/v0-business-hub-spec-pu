import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requireIntelligenceAccess } from '../../lib/ad-intelligence/access'
import { canReadIntelligence, requireSameOrigin, validCronAuthorization } from '../../lib/ad-intelligence/guards'
import { GET as dashboard } from '../../app/api/ad-intelligence/route'
import { GET as history } from '../../app/api/ad-intelligence/history/route'
import { POST as refresh } from '../../app/api/ad-intelligence/refresh/route'
import { GET as cron } from '../../app/api/cron/ad-intelligence/route'

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), profile: vi.fn(), eq: vi.fn(), select: vi.fn(), from: vi.fn(), load: vi.fn(), history: vi.fn(), createStore: vi.fn(), tick: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }), createAdminClient: vi.fn() }))
vi.mock('@/lib/ad-intelligence/store', () => ({ loadDashboard: mocks.load, loadHistory: mocks.history, createCollectionStore: mocks.createStore }))
vi.mock('@/lib/ad-intelligence/ingestion', () => ({ runCollectionTick: mocks.tick }))
const secret = 'synthetic-cron-secret-at-least-32-characters'
const invalidOrigins: Record<string, string>[] = [{}, { origin: 'https://attacker.com' }, { origin: 'https://app.akmez.tech', 'sec-fetch-site': 'cross-site' }, { origin: 'https://app.akmez.tech', 'sec-fetch-site': 'same-site' }]
const request = (path = '/api/ad-intelligence', init?: RequestInit) => new Request(`https://app.akmez.tech${path}`, init)
const mutation = (headers: Record<string, string> = { origin: 'https://app.akmez.tech', 'sec-fetch-site': 'same-origin' }) => request('/api/ad-intelligence/refresh', { method: 'POST', headers })
function profile(role: string, approved: boolean | null = true) { mocks.profile.mockResolvedValue({ data: { role, approved }, error: null }) }

beforeEach(() => {
  vi.resetAllMocks()
  for (const [name, value] of Object.entries({ APIFY_API_TOKEN: 'synthetic-provider-key', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key', NEXT_PUBLIC_SUPABASE_URL: 'https://test-project.supabase.co', CRON_SECRET: secret, AD_INTELLIGENCE_ENABLED: 'false', AD_INTELLIGENCE_COLLECTION_APPROVED: 'false', AD_INTELLIGENCE_RECURRING_APPROVED: 'false' })) vi.stubEnv(name, value)
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'verified-user', user_metadata: { role: 'admin' } } }, error: null })
  mocks.from.mockReturnValue({ select: mocks.select })
  mocks.select.mockReturnValue({ eq: mocks.eq })
  mocks.eq.mockReturnValue({ maybeSingle: mocks.profile })
  profile('admin')
  mocks.load.mockResolvedValue({ ads: [], total: 0 })
  mocks.history.mockResolvedValue({ observations: [], total: 0 })
  mocks.createStore.mockReturnValue({})
  mocks.tick.mockResolvedValue({ status: 'submitted', message: 'Synthetic test only' })
})
afterEach(() => vi.unstubAllEnvs())

describe('verified authentication and real profile roles', () => {
  it.each([['admin', false, true], ['manager', true, true], ['manager', false, false], ['manager', null, false], ['marketing_agent', true, false], ['staff', true, false]])('role %s approved %s gives read access %s', (role, approved, allowed) => {
    expect(canReadIntelligence({ role: String(role), approved: approved as boolean | null })).toBe(allowed)
  })
  it('queries only the verified auth user and never trusts client metadata as a role', async () => {
    profile('marketing_agent')
    await expect(requireIntelligenceAccess()).rejects.toMatchObject({ status: 403 })
    expect(mocks.eq).toHaveBeenCalledWith('id', 'verified-user')
    expect(mocks.select).toHaveBeenCalledWith('role,approved')
  })
  it('requires actual admin role for mutations even for an approved manager', async () => {
    profile('manager')
    await expect(requireIntelligenceAccess(true)).rejects.toMatchObject({ status: 403 })
  })
  it('returns 401 before reading profile or data for unauthenticated requests', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null })
    expect((await dashboard(request())).status).toBe(401)
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.load).not.toHaveBeenCalled()
  })
  it('returns 503, not a logout or empty dashboard, when auth/profile verification is unavailable', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: { status: 503 } })
    expect((await dashboard(request())).status).toBe(503)
    mocks.profile.mockResolvedValueOnce({ data: null, error: { message: 'database unavailable' } })
    expect((await dashboard(request())).status).toBe(503)
    expect(mocks.load).not.toHaveBeenCalled()
  })
  it.each(['marketing_agent', 'driver', 'storekeeper'])('denies role %s access to dashboard and immutable history', async role => {
    profile(role)
    expect((await dashboard(request())).status).toBe(403)
    expect((await history(request('/api/ad-intelligence/history?adId=123'))).status).toBe(403)
    expect(mocks.load).not.toHaveBeenCalled()
    expect(mocks.history).not.toHaveBeenCalled()
  })
})

describe('read routes and validation fail closed', () => {
  it('serves a private, uncacheable dashboard to approved managers', async () => {
    profile('manager')
    const response = await dashboard(request())
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(mocks.load).toHaveBeenCalledTimes(1)
  })
  it('returns 400 for decimal ages before calling SQL', async () => {
    expect((await dashboard(request('/api/ad-intelligence?minAge=1.5'))).status).toBe(400)
    expect(mocks.load).not.toHaveBeenCalled()
  })
  it('validates stable history IDs and bounded pagination', async () => {
    expect((await history(request('/api/ad-intelligence/history?adId=bad'))).status).toBe(400)
    expect((await history(request('/api/ad-intelligence/history?adId=123&pageSize=101'))).status).toBe(400)
    expect(mocks.history).not.toHaveBeenCalled()
    expect((await history(request('/api/ad-intelligence/history?adId=123&page=2&pageSize=10'))).status).toBe(200)
    expect(mocks.history).toHaveBeenCalledWith('123', 2, 10)
  })
  it('redacts internal errors rather than returning provider or database details', async () => {
    mocks.load.mockRejectedValue(new Error('private database URL and secret'))
    const response = await dashboard(request())
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('15')
    expect(await response.text()).not.toContain('private database')
  })
})

describe('same-origin admin collection and independent cron gates', () => {
  it.each(invalidOrigins)('rejects invalid mutation origin headers: %j', async headers => {
    expect(() => requireSameOrigin(mutation(headers))).toThrow()
    expect((await refresh(mutation(headers))).status).toBe(403)
    expect(mocks.tick).not.toHaveBeenCalled()
  })
  it('returns 403 for a same-origin approved manager mutation', async () => {
    profile('manager')
    expect((await refresh(mutation())).status).toBe(403)
    expect(mocks.createStore).not.toHaveBeenCalled()
  })
  it('makes no reservations while disabled or lacking explicit budget approval', async () => {
    expect((await refresh(mutation())).status).toBe(409)
    vi.stubEnv('AD_INTELLIGENCE_ENABLED', 'true')
    expect((await refresh(mutation())).status).toBe(409)
    expect(mocks.createStore).not.toHaveBeenCalled()
    expect(mocks.tick).not.toHaveBeenCalled()
  })
  it('permits only the configured same-origin admin step after every test gate', async () => {
    vi.stubEnv('AD_INTELLIGENCE_ENABLED', 'true')
    vi.stubEnv('AD_INTELLIGENCE_COLLECTION_APPROVED', 'true')
    expect((await refresh(mutation())).status).toBe(200)
    expect(mocks.tick).toHaveBeenCalledWith(expect.objectContaining({ mode: 'test', recurringApproved: false, maxTotalChargeUsd: 0.5 }), expect.any(Object))
  })
  it.each([null, '', `bearer ${secret}`, 'Bearer wrong-secret'])('rejects invalid cron authorization: %s', async authorization => {
    expect(validCronAuthorization(authorization, secret)).toBe(false)
    const response = await cron(request('/api/cron/ad-intelligence', { headers: authorization ? { authorization } : {} }))
    expect(response.status).toBe(401)
    expect(mocks.tick).not.toHaveBeenCalled()
  })
  it('requires a nonshort configured cron secret and an exact bearer match', () => {
    expect(validCronAuthorization('Bearer short', 'short')).toBe(false)
    expect(validCronAuthorization(`Bearer ${secret}`, undefined)).toBe(false)
    expect(validCronAuthorization(`Bearer ${secret}`, secret)).toBe(true)
  })
  it('never starts or advances a one-off test from cron', async () => {
    vi.stubEnv('AD_INTELLIGENCE_ENABLED', 'true')
    vi.stubEnv('AD_INTELLIGENCE_COLLECTION_APPROVED', 'true')
    const response = await cron(request('/api/cron/ad-intelligence', { headers: { authorization: `Bearer ${secret}` } }))
    expect(await response.json()).toMatchObject({ status: 'disabled' })
    expect(mocks.createStore).not.toHaveBeenCalled()
    expect(mocks.tick).not.toHaveBeenCalled()
  })
})
