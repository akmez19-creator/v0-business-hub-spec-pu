import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_ACCOUNTS } from '@/lib/ads/purchase-tests'
import { POST } from './route'

const m = vi.hoisted(() => ({
  allowed: vi.fn(), graph: vi.fn(), paused: vi.fn(), note: vi.fn(), query: vi.fn(), connect: vi.fn(), end: vi.fn(),
}))
vi.mock('@/lib/ads/tv2-server', () => ({ canViewSalesTv: m.allowed }))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: m.connect }))
vi.mock('@/lib/facebook/rate-pause', () => ({
  isAppWideLimit: (code: number) => code === 4 || code === 17,
  metaPausedUntil: m.paused, noteMetaRateLimit: m.note,
}))

const campaignId = '120000000000000018'
const accountId = Object.keys(TEST_ACCOUNTS)[0]
const account = { id: 'act_' + accountId, currency: 'USD' }
const input = { campaignId, field: 'lifetime_budget', expectedCents: 1509, amountCents: 511 }
const base = { id: campaignId, account_id: accountId, lifetime_budget: '1509', daily_budget: '0', adsets: { data: [] } }
const saved = { ...base, lifetime_budget: '2020' }
const ok = (body: unknown, headers?: HeadersInit) => Response.json(body, { headers })
const writes = () => m.graph.mock.calls.filter(([,init]) => init.method === 'POST')

async function send(overrides = {}, status = 200, code?: string) {
  const res = await POST(new Request('https://offline.test/api/ads/sales-tv/budget', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, ...overrides }),
  }))
  expect(res.status).toBe(status)
  expect(res.headers.get('cache-control')).toContain('no-store')
  const result = await res.json()
  if (code) expect(result).toMatchObject({ code, error: expect.any(String) })
  if (status !== 200 && code !== 'verify_budget' && code !== 'rejected') expect(writes()).toHaveLength(0)
  return result
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'test-only')
  vi.stubGlobal('fetch', m.graph)
  m.allowed.mockResolvedValue(true)
  m.paused.mockResolvedValue(null)
  m.connect.mockResolvedValue({ query: m.query, end: m.end })
  m.end.mockResolvedValue(undefined)
  m.query.mockResolvedValue({ rows: [{ acquired: true }] })
  m.graph.mockRejectedValue(new Error('Unexpected request'))
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('Sales TV 2.0 exact budget addition', () => {
  it('uses the server permission check before opening any connection', async () => {
    m.allowed.mockResolvedValue(false)
    await send({}, 403, 'forbidden')
    expect(m.connect).not.toHaveBeenCalled()
    expect(m.graph).not.toHaveBeenCalled()
  })
  it.each([
    { campaignId: '0' }, { campaignId: '123/ads' }, { campaignId: 123 }, { field: 'status' }, { expectedCents: 0 },
    { expectedCents: '1509' }, { amountCents: 0 }, { amountCents: -1 }, { amountCents: 0.5 }, { amountCents: '20' },
    { amountCents: Number.MAX_SAFE_INTEGER }, { force: 'true' }, { end_time: '2030-01-01' }, { status: 'ACTIVE' },
  ])('refuses invalid or unrelated input %o', async patch => {
    await send(patch, 400, 'invalid_budget')
    expect(m.connect).not.toHaveBeenCalled()
    expect(m.graph).not.toHaveBeenCalled()
  })

  it.each(['lifetime_budget','daily_budget'] as const)('writes only the absolute %s and verifies exact cents', async field => {
    const current = { ...base, lifetime_budget: '0', [field]: '1509' }
    m.graph.mockResolvedValueOnce(ok(current)).mockResolvedValueOnce(ok(account))
      .mockResolvedValueOnce(ok({ success: true })).mockResolvedValueOnce(ok({ ...current, [field]: '2020' }))
    expect(await send({ field })).toEqual({ success: true, field, nextCents: 2020 })
    expect(writes()).toHaveLength(1)
    const [[url,init]] = writes()
    expect(String(url)).toBe('https://graph.facebook.com/v21.0/' + campaignId)
    expect([...init.body.entries()]).toEqual([[field, '2020']])
    expect(m.graph.mock.calls.map(([url,init]) => [new URL(url).pathname, init.method, init.cache])).toEqual([
      ['/v21.0/' + campaignId, 'GET', 'no-store'], ['/v21.0/' + account.id, 'GET', 'no-store'],
      ['/v21.0/' + campaignId, 'POST', 'no-store'], ['/v21.0/' + campaignId, 'GET', 'no-store'],
    ])
    expect(m.query).toHaveBeenLastCalledWith('rollback')
    expect(m.end).toHaveBeenCalledOnce()
  })

  it('rejects an identical replay even with force', async () => {
    m.graph.mockResolvedValueOnce(ok(base)).mockResolvedValueOnce(ok(account))
      .mockResolvedValueOnce(ok({ success: true })).mockResolvedValueOnce(ok(saved))
    await send()
    m.graph.mockClear()
    m.graph.mockResolvedValueOnce(ok(saved))
    await send({ force: true }, 409, 'budget_changed')
    expect(m.graph).toHaveBeenCalledOnce()
  })
  it('refuses overlapping submissions across instances before calling Meta', async () => {
    m.query.mockResolvedValue({ rows: [{ acquired: false }] })
    await send({}, 409, 'budget_changed')
    expect(m.graph).not.toHaveBeenCalled()
    expect(m.end).toHaveBeenCalledOnce()
  })
  it.each([{ lifetime_budget: '123abc' }, { daily_budget: '1' }, { lifetime_budget: '0', daily_budget: '1509' }])(
    'refuses changed, malformed or ambiguous budgets %o', async patch => {
      m.graph.mockResolvedValueOnce(ok({ ...base, ...patch }))
      await send({ force: true }, 409, 'budget_changed')
    })
  it('checks the campaign owner, account identity and currency', async () => {
    m.graph.mockResolvedValueOnce(ok({ ...base, account_id: '999' }))
    await send({}, 403, 'forbidden')
    for (const patch of [{ id: 'act_999' }, { currency: 'MUR' }]) {
      m.graph.mockResolvedValueOnce(ok(base)).mockResolvedValueOnce(ok({ ...account, ...patch }))
      await send({ force: true }, 409, 'unsupported_currency')
    }
  })
  it('requires explicit confirmation for a recent edit and reports the settling time', async () => {
    const last = Math.floor(Date.now() / 1000) - 3600
    const row = { ...base, adsets: { data: [{}, { learning_stage_info: { last_sig_edit_ts: last } }] } }
    m.graph.mockResolvedValueOnce(ok(row))
    expect((await send({}, 409, 'still_learning')).settlesAt).toBe(new Date((last + 86400) * 1000).toISOString())
    m.graph.mockResolvedValueOnce(ok(row)).mockResolvedValueOnce(ok(account))
      .mockResolvedValueOnce(ok({ success: true })).mockResolvedValueOnce(ok(saved))
    await send({ force: true })
    expect(writes()).toHaveLength(1)
  })
  it('fails closed on incomplete ad sets or a preflight read error', async () => {
    m.graph.mockResolvedValueOnce(ok({ ...base, adsets: { data: [], paging: { next: 'more' } } }))
    await send({ force: true }, 503, 'unavailable')
    await send({}, 503, 'unavailable')
  })
  it('respects account and app throttles even when forced', async () => {
    m.paused.mockResolvedValueOnce(Date.now() + 60_000)
    await send({ force: true }, 429, 'account_paused')
    expect(m.graph).not.toHaveBeenCalled()
    m.graph.mockResolvedValueOnce(ok(base, { 'x-ad-account-usage': '{"acc_id_util_pct":101,"reset_time_duration":90}' }))
    await send({ force: true }, 429, 'account_paused')
    m.graph.mockResolvedValueOnce(Response.json({ error: { code: 4 } }, { status: 400 }))
    await send({}, 429, 'account_paused')
    expect(m.note).toHaveBeenCalledOnce()
  })
  it.each(['lost','invalid','readback','wrong','server','ambiguous'])('never repeats an uncertain write (%s)', async issue => {
    m.graph.mockResolvedValueOnce(ok(base)).mockResolvedValueOnce(ok(account))
    if (issue === 'lost') m.graph.mockRejectedValueOnce(new Error('network'))
    else if (issue === 'invalid') m.graph.mockResolvedValueOnce(new Response('invalid json'))
    else if (issue === 'server') m.graph.mockResolvedValueOnce(Response.json({ error: { code: 2 } }, { status: 502 }))
    else if (issue === 'ambiguous') m.graph.mockResolvedValueOnce(ok({}))
    else {
      m.graph.mockResolvedValueOnce(ok({ success: true }))
      if (issue === 'wrong') m.graph.mockResolvedValueOnce(ok(base))
    }
    await send({}, 502, 'verify_budget')
    expect(writes()).toHaveLength(1)
    expect(m.end).toHaveBeenCalledOnce()
  })
})
