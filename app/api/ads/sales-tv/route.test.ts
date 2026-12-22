import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({
  phoneContext: vi.fn(), getUser: vi.fn(), profile: vi.fn(), eq: vi.fn(),
  connect: vi.fn(), query: vi.fn(), end: vi.fn(), meta: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: mocks.phoneContext }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: mocks.getUser },
    from: (table: string) => {
      if (table !== 'profiles') throw new Error('Unexpected table')
      return { select: () => ({ eq: mocks.eq }) }
    },
  }),
}))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: mocks.connect }))
vi.mock('@/lib/ads/tv2-meta', () => ({ readTvMeta: mocks.meta }))

const now = '2026-12-21T20:34:00.000Z' // 00:34 on the 22nd in Mauritius
const sale = {
  day: '2026-12-22', minute: 14, status: 'delivered', client: 'opaque-client-key',
  booked: 475, paid: 475, productId: 'p', product: 'Kit', ad: '123456', rider: 'Team A', area: null,
}

function snapshot(sql: string) {
  if (sql.includes('from public.deliveries')) return { rows: [sale] }
  if (sql.includes('from public.products')) return { rows: [{ id: 'p', name: 'Kit', image: null }] }
  if (sql.includes('from public.campaign_product_links')) return { rows: [{ campaign_id: 'c', product_id: 'p' }] }
  return { rows: [] }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date(now))
  mocks.phoneContext.mockResolvedValue(null)
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'staff' } }, error: null })
  mocks.eq.mockReturnValue({ maybeSingle: mocks.profile })
  mocks.profile.mockResolvedValue({ data: { role: 'admin', approved: true } })
  mocks.connect.mockResolvedValue({ query: mocks.query, end: mocks.end })
  mocks.query.mockImplementation(async (sql: string) => snapshot(sql))
  mocks.end.mockResolvedValue(undefined)
  mocks.meta.mockResolvedValue({
    asOf: now, source: 'cache', warning: null,
    campaigns: [{ id: 'c', name: 'Launch', account: 'Shop', spendRs: 50, adIds: ['123456'], messages: 3, status: 'ACTIVE' }],
  })
})
afterEach(() => { vi.useRealTimers() })

async function request(status: number, period?: string) {
  const url = new URL('https://example.test/api/ads/sales-tv')
  if (period !== undefined) url.searchParams.set('period', period)
  const response = await GET(new Request(url))
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  if (status === 403 || status === 400) {
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(mocks.meta).not.toHaveBeenCalled()
  }
  return response.json()
}

describe('Sales TV 2.0 access and reporting', () => {
  it('blocks the account phone panel before looking up the admin behind it', async () => {
    mocks.phoneContext.mockResolvedValue({ mode: 'read' })
    await request(403)
    expect(mocks.getUser).not.toHaveBeenCalled()
  })

  it('requires a verified user and a profile', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null })
    await request(403)
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: 'staff' } }, error: new Error('Expired') })
    await request(403)
    expect(mocks.profile).not.toHaveBeenCalled()
    mocks.profile.mockResolvedValue({ data: null })
    await request(403)
  })

  it.each(['rider', 'storekeeper', 'contractor', 'supplier', 'marketing_agent', 'marketing_back_office', 'marketing_front_office'])(
    'denies an approved %s before reading any sales or ads', async role => {
      mocks.profile.mockResolvedValue({ data: { role, approved: true } })
      await request(403)
    })

  it.each([false, null])('denies a manager when approval is %s', async approved => {
    mocks.profile.mockResolvedValue({ data: { role: 'manager', approved } })
    await request(403)
  })

  it.each(['', 'all', '2026-11-31', '2026-11-02', '2026-12-23'])('rejects invalid or out-of-range period "%s"', async period => {
    await request(400, period)
  })

  it('serves an approved manager one read-only snapshot using the Mauritius date, with only aggregates', async () => {
    mocks.profile.mockResolvedValue({ data: { role: 'manager', approved: true } })
    const report = await request(200)
    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('id', 'staff')
    expect(mocks.meta).toHaveBeenCalledExactlyOnceWith('2026-12-22', '2026-12-22')
    expect(mocks.connect).toHaveBeenCalledTimes(1)
    const statements = mocks.query.mock.calls.map(([sql]) => sql.trim().toLowerCase())
    expect(statements[0]).toBe('begin isolation level repeatable read read only')
    expect(statements.at(-1)).toBe('commit')
    expect(statements.join(' ')).not.toMatch(/\b(insert|update|delete|merge|truncate|alter|drop|create)\b/)
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('from public.deliveries'), ['2026-12-21', '2026-12-22'])
    expect(mocks.end).toHaveBeenCalledTimes(1)
    expect(report).toMatchObject({
      dates: { since: '2026-12-22', until: '2026-12-22', minute: 34 },
      totals: { clients: 1, booked: 475, paid: 475 },
      ads: { linksLoaded: true, campaigns: [{ link: 'linked', product: 'Kit', booked: 475, spend: 50 }] },
    })
    expect(JSON.stringify(report)).not.toContain(sale.client)
  })

  it('still returns admin sales when Meta fails, without reporting zero spend', async () => {
    mocks.meta.mockRejectedValue(new Error('Offline'))
    const report = await request(200)
    expect(report).toMatchObject({ totals: { booked: 475 }, ads: null, products: [{ spend: null }] })
  })

  it('bounds the wait for an unresponsive Meta feed', async () => {
    mocks.meta.mockReturnValue(new Promise(() => {}))
    const response = request(200)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await response).toMatchObject({ totals: { booked: 475 }, ads: null })
  })

  it('recovers the snapshot if campaign links fail and distinguishes unknown from unlinked', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('campaign_product_links')) throw new Error('Links unavailable')
      return snapshot(sql)
    })
    const report = await request(200)
    expect(report).toMatchObject({
      ads: { linksLoaded: false, spend: 50, campaigns: [{ link: 'unknown', booked: 475 }] },
      products: [{ spend: null }],
    })
    expect(mocks.query.mock.calls.slice(-2)).toEqual([['rollback to savepoint before_links'], ['commit']])
    expect(mocks.end).toHaveBeenCalledTimes(1)
  })

  it('rolls back, closes the connection and hides database details when the snapshot fails', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('from public.products')) throw new Error('Private database details')
      return snapshot(sql)
    })
    expect(await request(503)).toEqual({ error: 'Sales could not be refreshed.' })
    expect(mocks.query).toHaveBeenLastCalledWith('rollback')
    expect(mocks.query).not.toHaveBeenCalledWith('commit')
    expect(mocks.end).toHaveBeenCalledTimes(1)
  })
})
