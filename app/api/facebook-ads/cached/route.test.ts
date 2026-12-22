import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET } from './route'

const db = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), phone: vi.fn() }))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: db.phone }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table: string) {
      if (table !== 'ads_cache') throw new Error('Unexpected table')
      return { select: () => ({ eq: () => ({ single: db.read }) }), upsert: db.save }
    },
  }),
}))

const accounts = [{ id: 'act_1', name: 'Shop' }, { id: 'act_2', name: 'Outlet' }]
const now = '2026-12-22T20:01:00.000Z' // 00:01 in Mauritius
const old = { id: 'old', accountId: 'act_2', spend: '9.00' }
const earlier = { accounts, campaigns: [old], account_spends: { act_2: 9 }, last_refresh: '2026-12-22T19:57:00.000Z' }
const partial = { partialAccounts: true, partialAccountIds: ['act_2'] }
const complete = { partialAccounts: false, partialAccountIds: [] }
let fail: string
const graph = vi.fn(async (url: string) => {
  const path = new URL(url).pathname.replace('/v21.0/', '')
  if (path === fail) return Response.json({ error: { message: 'Unavailable' } }, { status: 503 })
  if (path === 'me/adaccounts') return Response.json({ data: accounts })
  const [account, resource] = path.split('/')
  if (resource === 'insights') return Response.json({ data: [{ spend: '3.00' }] })
  if (resource === 'ads') return Response.json({ data: [{ id: 'ad-' + account, campaign_id: account }] })
  if (resource === 'campaigns') {
    const data = [{ id: account, name: 'Campaign ' + account, status: 'ACTIVE', insights: { data: [{ spend: '3.00' }] } }]
    const paging = account === 'act_2' && fail === 'act_2/page2' ? { next: 'https://offline.invalid/v21.0/act_2/page2' } : undefined
    return Response.json({ data, paging })
  }
  throw new Error('Unexpected URL')
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date(now))
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'offline')
  vi.stubGlobal('fetch', graph)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  db.phone.mockResolvedValue(null)
  db.read.mockResolvedValue({ data: earlier })
  fail = ''
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function read(force = true) {
  const response = await GET(new Request('https://offline.invalid/api/facebook-ads/cached' + (force ? '?forceRefresh=true' : '')))
  expect(response.status).toBe(200)
  return response.json()
}

it.each(['act_2/campaigns', 'act_2/page2'])('flags old rows carried across midnight after a failed %s, even on later cache hits', async path => {
  fail = path
  const fresh = await read()
  expect(fresh).toMatchObject({ ...partial, fromCache: false, lastRefresh: now })
  expect(fresh.campaigns).toEqual([old, expect.objectContaining({ id: 'act_1', spend: '3.00' })])
  expect(fresh.accounts).toEqual([accounts[0], { ...accounts[1], tvPartial: true }])
  const stored = db.save.mock.calls[0][0]
  expect(stored.accounts).toEqual(fresh.accounts)
  expect(stored.account_spends).toEqual({ act_1: 3, act_2: 3 })
  db.read.mockResolvedValue({ data: stored })
  graph.mockClear()
  expect(await read(false)).toMatchObject({ ...partial, fromCache: true, stale: false })
  expect(graph).not.toHaveBeenCalled()
  fail = 'me/adaccounts'
  expect(await read()).toMatchObject({ ...partial, fromCache: true, stale: true })
  expect(db.save).toHaveBeenCalledTimes(1)
  fail = ''
  expect(await read()).toMatchObject({ ...complete, accounts, fromCache: false })
  expect(db.save.mock.calls[1][0].accounts).toEqual(accounts)
})

it('marks an account with no prior campaign rows and keeps other accounts visible', async () => {
  db.read.mockResolvedValue({ data: null })
  fail = 'act_2/campaigns'
  const result = await read()
  expect(result).toMatchObject(partial)
  expect(result.campaigns).toEqual([expect.objectContaining({ id: 'act_1' })])
  expect(db.save.mock.calls[0][0].accounts[1].tvPartial).toBe(true)
})

it.each(['act_2/ads', 'act_2/insights'])('flags failed %s without dropping otherwise valid campaigns', async path => {
  fail = path
  const result = await read()
  expect(result).toMatchObject(partial)
  expect(result.campaigns.map((c: { id: string }) => c.id).sort()).toEqual(['act_1', 'act_2'])
})

it('keeps legacy cache rows readable and phone previews read-only', async () => {
  expect(await read(false)).toMatchObject({ ...complete, campaigns: [old], fromCache: true })
  expect(graph).not.toHaveBeenCalled()
  db.phone.mockResolvedValue({ mode: 'read' })
  fail = 'act_2/campaigns'
  expect(await read()).toMatchObject(partial)
  expect(db.save).not.toHaveBeenCalled()
})
