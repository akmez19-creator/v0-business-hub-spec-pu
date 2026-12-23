import { beforeEach, afterEach, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const state = vi.hoisted(() => ({ row: null as any, requests: [] as { path: string; body: any }[], campaign: null as any, creative: null as any, set: null as any, ads: [] as any[], fail: '', nestedFailure: false }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ from: () => {
  let action = 'select', value: any, conditions: [string, unknown][] = []
  const execute = () => {
    if (action === 'insert') {
      if (state.row) return { data: null, error: { code: '23505' } }
      state.row = { ...value, id: '11111111-1111-4111-8111-111111111111', status: 'preparing', campaign_id: null, adset_id: null, ad_ids: [], created_at: new Date().toISOString(), launched_at: null, end_at: null, error: null }
      return { data: structuredClone(state.row), error: null }
    }
    const matched = state.row && conditions.every(([key, val]) => state.row[key] === val)
    if (action === 'update') {
      if (!matched) return { data: [], error: null }
      Object.assign(state.row, value)
      return { data: [structuredClone(state.row)], error: null }
    }
    return { data: matched ? structuredClone(state.row) : null, error: null }
  }
  const query: any = {
    select: () => query, eq: (key: string, val: unknown) => { conditions.push([key, val]); return query },
    insert: (v: any) => { action = 'insert'; value = v; return query },
    update: (v: any) => { action = 'update'; value = v; return query },
    single: async () => execute(), maybeSingle: async () => execute(),
    then: (resolve: any, reject: any) => Promise.resolve(execute()).then(resolve, reject),
  }
  return query
} }) }))

import { checkCandidate, prepareTest, startTest, pauseTest } from '../lib/ads/purchase-tests-server'
const source = {
  id: '100000', name: 'Synthetic baseline', account_id: '2596965990491515', status: 'ACTIVE', effective_status: 'ACTIVE',
  objective: 'OUTCOME_ENGAGEMENT', special_ad_categories: [], bid_strategy: 'LOWEST_COST_WITHOUT_CAP', lifetime_budget: '50000',
  adsets: { data: [{ id: '110000', status: 'ACTIVE', effective_status: 'ACTIVE', optimization_goal: 'CONVERSATIONS', destination_type: 'MESSENGER', billing_event: 'IMPRESSIONS', targeting: { geo_locations: { countries: ['MU'] } }, promoted_object: { whatsapp_phone_number: '00000000000', page_id: '308584892331429' }, ads: { data: [{ id: '120000', status: 'ACTIVE', creative: { id: '130000', effective_object_story_id: '308584892331429_12345' } }] } }] },
}
const input = { campaignId: source.id, budgetMinor: 28000, days: 7, signalEvidence: 'Synthetic fixture reference, not a real purchase verification' }
const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
beforeEach(() => {
  Object.assign(state, { row: null, requests: [], campaign: null, creative: null, set: null, ads: [], fail: '', nestedFailure: false })
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'synthetic-test-token')
  vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
    const path = url.pathname.replace('/v21.0/', '')
    const body = Object.fromEntries(new URLSearchParams(options.body as string)) as any
    for (const [key, value] of Object.entries(body)) { try { body[key] = JSON.parse(value as string) } catch {} }
    state.requests.push({ path, body: options.method === 'POST' ? body : null })
    if (options.method !== 'POST') {
      if (path === '230000') return ok(state.creative)
      if (path === source.id) return ok(source)
      if (path === 'act_2596965990491515') return ok({ currency: 'USD', timezone_offset_hours_utc: 4 })
      if (path.endsWith('/minimum_budgets')) return ok({ data: [{ currency: 'USD', min_daily_budget_low_freq: 4000 }] })
      if (path === '200000') return ok({ ...state.campaign, adsets: { data: state.set ? [{ ...state.set, ads: { data: state.ads } }] : [] } })
      if (path === '210000') return ok(state.set)
      throw new Error(`Unexpected read ${path}`)
    }
    if (body.execution_options?.includes('validate_only')) {
      if (state.nestedFailure && body.campaign_spec) return ok({ error: { code: 2, message: 'Nested validation unavailable' } }, 400)
      return ok({ success: true })
    }
    if (path.endsWith('/adcreatives')) {
      state.creative = { id: '230000', effective_object_story_id: body.object_story_id, call_to_action_type: body.call_to_action.type }
      return ok({ id: state.creative.id })
    }
    if (path.endsWith('/campaigns')) { state.campaign = { ...body, id: '200000', account_id: source.account_id }; return ok({ id: '200000' }) }
    if (path.endsWith('/adsets')) { state.set = { ...body, id: '210000' }; return ok({ id: '210000' }) }
    if (path.endsWith('/ads')) {
      if (state.fail === 'ad-create') return ok({ error: { message: 'Creative rejected' } }, 400)
      const ad = { ...body, id: '220000', creative: { ...state.creative, id: body.creative.creative_id } }; state.ads.push(ad); return ok({ id: ad.id })
    }
    if (path === '200000') {
      if (state.fail === 'activate' && body.status === 'ACTIVE') return ok({ error: { message: 'Activation rejected' } }, 400)
      Object.assign(state.campaign, body); return ok({ success: true })
    }
    if (path === '210000') { Object.assign(state.set, body); return ok({ success: true }) }
    if (path === '220000') { Object.assign(state.ads[0], body); return ok({ success: true }) }
    throw new Error(`Unexpected write ${path}`)
  }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
function assertBaselineUntouched() {
  expect(state.requests.filter(r => r.body && [source.id, '110000', '120000', '130000'].includes(r.path))).toEqual([])
}
it('blocks a source without a WhatsApp number before any write', async () => {
  const promoted = source.adsets.data[0].promoted_object
  const number = promoted.whatsapp_phone_number
  try {
    promoted.whatsapp_phone_number = ''
    const result = await checkCandidate(source.id)
    expect(result.canPrepare).toBe(false)
    expect(result.reason).toContain('no WhatsApp number')
    expect(state.requests.filter(r => r.body)).toEqual([])
  } finally {
    promoted.whatsapp_phone_number = number
  }
})
it('checks the new Sales objective without creating any object', async () => {
  const result = await checkCandidate(source.id)
  expect(result.compatible).toBe(true)
  const writes = state.requests.filter(r => r.body)
  expect(writes).toHaveLength(1)
  expect(writes[0].body.campaign_spec.objective).toBe('OUTCOME_SALES')
  expect(writes[0].body.execution_options).toEqual(['validate_only'])
  expect(state.campaign).toBeNull()
})
it('distinguishes shell validation from actual purchase eligibility', async () => {
  state.nestedFailure = true
  const result = await checkCandidate(source.id)
  expect(result.canPrepare).toBe(true)
  expect(result.compatible).toBe(false)
  expect(state.requests.filter(r => r.body).every(r => r.body.execution_options?.includes('validate_only'))).toBe(true)
})
it('creates and verifies all layers paused, then makes repeat prepare idempotent', async () => {
  await prepareTest(input, 'test-user')
  expect(state.row.status).toBe('ready')
  expect(state.campaign.objective).toBe('OUTCOME_SALES')
  expect(state.campaign.lifetime_budget).toBe(28000)
  expect(state.set.optimization_goal).toBe('MESSAGING_PURCHASE_CONVERSION')
  expect(state.set.destination_type).toBe('WHATSAPP')
  expect(state.ads[0].creative).toMatchObject({ effective_object_story_id: '308584892331429_12345', call_to_action_type: 'WHATSAPP_MESSAGE' })
  expect([state.campaign.status, state.set.status, state.ads[0].status]).toEqual(['PAUSED', 'PAUSED', 'PAUSED'])
  const before = state.requests.length
  await prepareTest(input, 'test-user')
  expect(state.requests).toHaveLength(before)
  assertBaselineUntouched()
})
it('activates children first and the isolated campaign last, verifying end date and cap', async () => {
  await prepareTest(input, 'test-user')
  await startTest(state.row.id)
  expect(state.row.status).toBe('active')
  expect(state.row.launched_at).toBeTruthy()
  expect(state.row.end_at).toBeTruthy()
  const activated = state.requests.filter(r => r.body?.status === 'ACTIVE')
  expect(activated.map(r => r.path)).toEqual(['220000', '210000', '200000'])
  await startTest(state.row.id)
  expect(state.requests.filter(r => r.body?.status === 'ACTIVE')).toHaveLength(3)
  assertBaselineUntouched()
})
it('prevents two concurrent activation requests from activating twice', async () => {
  await prepareTest(input, 'test-user')
  await Promise.allSettled([startTest(state.row.id), startTest(state.row.id)])
  expect(state.requests.filter(r => r.path === '200000' && r.body?.status === 'ACTIVE')).toHaveLength(1)
  assertBaselineUntouched()
})
it('retains a failed partial draft and never starts or duplicates it', async () => {
  state.fail = 'ad-create'
  await expect(prepareTest(input, 'test-user')).rejects.toThrow('Creative rejected')
  expect(state.row.status).toBe('failed')
  expect(state.row.campaign_id).toBe('200000')
  expect(state.campaign.status).toBe('PAUSED')
  await expect(startTest(state.row.id)).rejects.toThrow('Only a fully prepared')
  await prepareTest(input, 'test-user')
  expect(state.requests.filter(r => r.path.endsWith('/campaigns') && !r.body.execution_options)).toHaveLength(1)
  assertBaselineUntouched()
})
it('confirms the emergency pause when activation fails', async () => {
  await prepareTest(input, 'test-user')
  state.fail = 'activate'
  await expect(startTest(state.row.id)).rejects.toThrow('confirmed paused')
  expect(state.row.status).toBe('failed')
  expect(state.campaign.status).toBe('PAUSED')
  assertBaselineUntouched()
})
it('rejects a budget changed outside the approved test before activation', async () => {
  await prepareTest(input, 'test-user')
  state.campaign.lifetime_budget = 50000
  await expect(startTest(state.row.id)).rejects.toThrow('approved budget')
  expect(state.requests.some(r => r.body?.status === 'ACTIVE')).toBe(false)
})
it('pauses only the new campaign', async () => {
  await prepareTest(input, 'test-user')
  await startTest(state.row.id)
  await pauseTest(state.row.id)
  expect(state.row.status).toBe('paused')
  expect(state.campaign.status).toBe('PAUSED')
  assertBaselineUntouched()
})
it.each([0, -100, 100.5, 500001])('rejects invalid budget %s before any Meta calls', async budgetMinor => {
  await expect(prepareTest({ ...input, budgetMinor }, 'test-user')).rejects.toThrow('Total budget')
  expect(state.requests).toEqual([])
})
