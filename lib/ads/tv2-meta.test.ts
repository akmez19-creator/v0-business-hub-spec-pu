import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TEST_ACCOUNTS } from './purchase-tests'

const { read, graph, usage } = vi.hoisted(() => ({ read: vi.fn(), graph: vi.fn(), usage: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/facebook/graph', () => ({ fbGet: graph, getAppUsage: usage }))
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }) }) }),
}))

const [mbm, dbm] = Object.keys(TEST_ACCOUNTS).map(key => 'act_' + key)
const today = '2026-12-22'
const yesterday = '2026-12-21'
const campaign = '120000000000000018'
const ad = '120000000000000012'
const insight = { ad_id: ad, campaign_id: campaign, campaign_name: 'Slicer', account_currency: 'USD', spend: '1.00' }
function snapshot() {
  return {
    last_refresh: '2026-12-21T20:02:00Z',
    accounts: [mbm, dbm].map(id => ({ id, currency: 'USD' })),
    account_spends: { [mbm]: 3, [dbm]: 0 },
    campaigns: [
      { id: campaign, name: 'Slicer', status: 'ACTIVE', accountId: mbm, spend: '3', messages: 0, results: 47, ads: [{ id: ad }] },
      { id: '7890123', name: 'Fan', status: 'PAUSED', accountId: dbm, spend: '0', messages: 0, ads: [{ id: '5678901' }] },
    ],
  }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-21T20:05:00Z'))
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'offline')
  vi.resetModules()
  vi.resetAllMocks()
  read.mockResolvedValue({ data: snapshot() })
  graph.mockRejectedValue(new Error('offline'))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

it('reads the Mauritius day, preserves long IDs and ignores non-message results', async () => {
  const { readTvMeta } = await import('./tv2-meta')
  const result = await readTvMeta(today, today)
  expect(result).toMatchObject({ source: 'cache', warning: null, campaigns: [
    { id: campaign, adIds: [ad], account: 'MBM', messages: 0, spendRs: 172.5, status: 'ACTIVE' },
    { account: 'DBM', spendRs: 0, adIds: ['5678901'] },
  ] })
  expect(graph).not.toHaveBeenCalled()
})

it('reports spending outside the configured accounts without adding it', async () => {
  const { readTvMeta } = await import('./tv2-meta')
  const data = snapshot()
  data.account_spends.act_999 = 50
  read.mockResolvedValue({ data })
  expect((await readTvMeta(today, today)).warning).toMatch(/Only MBM and DBM/)
  expect(graph).not.toHaveBeenCalled()
})

it('does not use yesterday’s totals just after midnight', async () => {
  const { readTvMeta } = await import('./tv2-meta')
  read.mockResolvedValue({ data: { ...snapshot(), last_refresh: '2026-12-21T19:59:00Z' } })
  await expect(readTvMeta(today, today)).rejects.toThrow(/unavailable/)
})

it('marks stale and inconsistent snapshots when protected reads fail', async () => {
  const { readTvMeta } = await import('./tv2-meta')
  const data = snapshot()
  data.account_spends[mbm] = 4
  read.mockResolvedValue({ data })
  vi.advanceTimersByTime(16 * 60_000)
  const result = await readTvMeta(today, today)
  expect(result.warning).toMatch(/MBM.*differs.*15 minutes/)
  expect(result.asOf).toBe('2026-12-21T20:02:00.000Z')
})

it('paginates exact dates, merges ad IDs and coalesces concurrent and repeated reads', async () => {
  const { readTvMeta } = await import('./tv2-meta')
  graph.mockImplementation(async (url: string) => {
    const request = new URL(url)
    expect(request.searchParams.get('level')).toBe('ad')
    expect(JSON.parse(request.searchParams.get('time_range')!)).toEqual({ since: yesterday, until: yesterday })
    if (request.pathname.includes(dbm)) return { data: [] }
    if (request.searchParams.has('after')) return { data: [{ ...insight, ad_id: '6789012', actions: [{ action_type: 'lead', value: '12' }] }] }
    return { data: [{ ...insight, actions: [
      { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '3' },
      { action_type: 'onsite_conversion.messaging_conversation_started', value: '3' },
    ] }], paging: { next: 'more', cursors: { after: 'page-two' } } }
  })
  const [result] = await Promise.all([readTvMeta(yesterday, yesterday), readTvMeta(yesterday, yesterday)])
  expect(result).toMatchObject({ source: 'meta', warning: null, campaigns: [
    { adIds: [ad, '6789012'], spendRs: 115, messages: 3, status: null },
    { adIds: ['5678901'], spendRs: 0, messages: 0, status: null },
  ] })
  await readTvMeta(yesterday, yesterday)
  expect(graph).toHaveBeenCalledTimes(3)
  vi.advanceTimersByTime(15 * 60_000)
  usage.mockReturnValue({ pct: 95, at: Date.now() })
  expect((await readTvMeta(yesterday, yesterday)).warning).toMatch(/older snapshot/)
  expect(graph).toHaveBeenCalledTimes(3)
})

it.each([
  { data: [insight], paging: { next: 'more' } },
  { data: [{ ...insight, account_currency: 'EUR' }] },
  { data: [{ ...insight, spend: 'unknown' }] },
  { data: [insight, insight] },
])('does not publish partial, duplicate or invalid insights', async page => {
  const { readTvMeta } = await import('./tv2-meta')
  graph.mockResolvedValue(page)
  await expect(readTvMeta(yesterday, yesterday)).rejects.toThrow(/unavailable/)
})
