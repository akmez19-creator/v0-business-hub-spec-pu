// Offline. Run node_modules/.bin/vitest run --config scripts/vitest-provider-retry.config.mts
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import { claimProviderRetry, providerHolds, providerTurnStillWaiting } from '@/lib/inbox-ai-agent/store'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => db }))

const page = AI_AGENT_BUSINESSES[0]
const actions = 'inbox_ai_agent_actions'
const audits = 'inbox_reply_audits'
const key = 'whatsapp:' + page.phoneNumberId + ':23050000000'
const time = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString()
type Row = Record<string, unknown>
let tables: Record<string, Row[]>
let row: Row
let writes: Row[]
let failure: string
let beforeWrite: (() => void) | undefined

// Exercise the real Supabase client's filters and response decoding. Only the
// transport is synthetic. A PATCH tests all predicates before mutating the row.
const db = createClient('https://offline.invalid', 'offline-key', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: async (input, init) => {
    const url = new URL(String(input))
    const table = url.pathname.split('/').pop()!
    const params = url.searchParams
    const patch = init?.method === 'PATCH'
    if (failure === table || (patch && failure === 'write')) return Response.json({ message: 'offline failure' }, { status: 400 })
    if (patch) beforeWrite?.()
    const matched = tables[table].filter(item => {
      for (const [field, predicate] of params) {
        if (['select', 'limit', 'offset'].includes(field)) continue
        if (field === 'order') {
          if (predicate !== 'id.asc') throw new Error('Column order cannot be a top-level REST filter')
          continue
        }
        if (field === 'or') {
          if (predicate === '(order.is.null)') { if (item.order != null) return false }
          else if (predicate === '(reason.in.(standby_model,no_draft),retry_requested_at.not.is.null)') {
            if (!['standby_model', 'no_draft'].includes(String(item.reason)) && item.retry_requested_at == null) return false
          } else throw new Error('Unexpected or filter ' + predicate)
          continue
        }
        const [column, nested] = field.split('->>')
        const value = nested ? (item[column] as Row | null)?.[nested] : item[column]
        if (predicate === 'is.null') { if (value != null) return false }
        else if (predicate.startsWith('eq.')) { if (String(value) !== predicate.slice(3)) return false }
        else if (predicate.startsWith('gte.')) { if (!(String(value) >= predicate.slice(4))) return false }
        else if (predicate.startsWith('gt.')) { if (!(String(value) > predicate.slice(3))) return false }
        else if (predicate.startsWith('in.(')) { if (!predicate.slice(4, -1).split(',').includes(String(value))) return false }
        else throw new Error('Unexpected predicate ' + predicate)
      }
      return true
    }).slice(Number(params.get('offset') ?? 0), Number(params.get('offset') ?? 0) + Number(params.get('limit') ?? 1000))
    if (patch) for (const target of matched) {
      const payload = JSON.parse(String(init?.body))
      writes.push(payload)
      Object.assign(target, payload)
    }
    const columns = params.get('select')?.split(',')
    const result = matched.map(item => columns ? Object.fromEntries(columns.map(c => [c, item[c]])) : item)
    const single = new Headers(init?.headers).get('accept')?.includes('vnd.pgrst.object')
    return Response.json(single ? result[0] ?? null : result)
  } },
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-21T06:00:00Z'))
  vi.stubGlobal('fetch', () => { throw new Error('Network disabled') })
  writes = []
  failure = ''
  beforeWrite = undefined
  row = {
    id: 21, decision: 'held', reason: 'standby_model', reason_detail: 'standby', business: page.code, channel: 'whatsapp',
    thread_key: key, inbound_message_id: 'msg-A', inbound_at: time(22), decided_at: time(21),
    retry_requested_at: null, retry_requested_by: null, delivery_id: null, provider_message_id: null, audit_id: null,
    order: null, flagged_at: null, flagged_by: null, followup: { checkedAt: time(1), agentSteppedInAt: null, agentOrderAction: null },
    customer_text: 'How much?', reply_text: 'Draft', assist: { order: { qty: 1 } },
  }
  tables = { [actions]: [row], [audits]: [], inbox_ai_agent_thread_controls: [], inbox_ai_agent_presence: [],
    inbox_thread_stars: [], inbox_thread_marks: [], page_comments: [] }
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

async function oneHold() {
  const holds = await providerHolds([String(row.thread_key), String(row.thread_key)])
  expect(holds).toHaveLength(1)
  return holds[0]
}

it('leases once across overlapping passes and consumes that exact lease just once before sending', async () => {
  const before = structuredClone(row)
  const a = await oneHold()
  const b = { ...a }
  expect(a.decidedAt).toBe(time(21))
  const winners = await Promise.all([claimProviderRetry(a), claimProviderRetry(b)])
  expect(winners.filter(Boolean)).toHaveLength(1)
  expect(writes).toEqual([{ decided_at: time(0) }])
  expect(row).toEqual({ ...before, decided_at: time(0) })
  const [winner, loser] = winners[0] ? [a, b] : [b, a]
  expect(await providerTurnStillWaiting(loser)).toBe(false)
  expect(await claimProviderRetry({ ...winner })).toBe(false)
  expect(await claimProviderRetry(await oneHold())).toBe(false)
  const live = await Promise.all([providerTurnStillWaiting(winner), providerTurnStillWaiting(winner)])
  expect(live.filter(Boolean)).toHaveLength(1)
  expect(writes).toHaveLength(2)
  expect(row).toMatchObject({ decision: 'held', reason: 'send_unavailable', reason_detail: 'Recovery started. Verify the conversation and orders before retrying if this does not finish.' })
  vi.setSystemTime(Date.now() + 20 * 60000)
  expect(await providerHolds([key])).toEqual([])
  expect(await claimProviderRetry(a)).toBe(false)
})
it('permits a failed no-credit draft, but rejects a superseded lease', async () => {
  Object.assign(row, { decision: 'failed', reason: 'no_draft', reason_detail: 'The provider reports no credits left.' })
  const first = await oneHold()
  expect(await claimProviderRetry(first)).toBe(true)
  vi.setSystemTime(Date.now() + 11 * 60000)
  const next = await oneHold()
  expect(await claimProviderRetry(next)).toBe(true)
  expect(await providerTurnStillWaiting(first)).toBe(false)
  expect(await providerTurnStillWaiting(next)).toBe(true)
  expect(row.decision).toBe('held')
})
it('keeps manually released business holds separate', async () => {
  Object.assign(row, { reason: 'product_unmatched', retry_requested_at: time(1), retry_requested_by: 'agent' })
  const explicit = await oneHold()
  expect(explicit.released).toBe(true)
  expect(await claimProviderRetry(explicit)).toBe(false)
  expect(writes).toEqual([])
})
it('blocks a provider hold with an unexpected manual release marker', async () => {
  Object.assign(row, { retry_requested_at: time(1), retry_requested_by: 'agent' })
  expect(await providerHolds([key])).toEqual([])
})
it('isolates an unavailable action lookup unless a one-shot release could be lost', async () => {
  failure = actions
  expect(await providerHolds([key])).toEqual([])
  await expect(providerHolds([key], true)).rejects.toThrow('Released action lookup unavailable')
  expect(writes).toEqual([])
})
it('leaves automatic holds alone on audit discovery failure and preserves valid manual releases', async () => {
  tables[actions].push({ ...row, id: 22, inbound_message_id: 'msg-B', reason: 'product_unmatched',
    retry_requested_at: time(1), retry_requested_by: 'agent' })
  failure = audits
  expect(await oneHold()).toMatchObject({ id: 22, released: true })
  expect(writes).toEqual([])
})
it('never reuses a final check after a failed verification', async () => {
  const hold = await oneHold()
  expect(await claimProviderRetry(hold)).toBe(true)
  failure = audits
  expect(await providerTurnStillWaiting(hold)).toBe(false)
  failure = ''
  expect(await providerTurnStillWaiting(hold)).toBe(false)
  expect(writes).toHaveLength(1)
})
it.each([
  { delivery_id: 'd' }, { audit_id: 10 }, { provider_message_id: 'msg-sent' }, { order: { product: 'booked' } },
  { flagged_at: 'flagged' }, { flagged_by: 'staff' }, { followup: { agentSteppedInAt: 'recent' } },
  { followup: { customerRepliedAt: 'recent' } }, { followup: { agentOrder: { qty: 1 } } },
  { decision: 'sent' }, { reason: 'locality_unmatched' }, { inbound_at: '2026-12-18T04:00:00Z' }, { decided_at: null },
])('excludes an unsafe automatic hold %o', async change => {
  const hold = await oneHold()
  Object.assign(row, change)
  expect(await providerHolds([key])).toEqual([])
  expect(await claimProviderRetry(hold)).toBe(false)
  expect(writes).toEqual([])
})
it.each([{ retry_requested_at: 'released' }, { flagged_at: 'just flagged' }, { audit_id: 9 }, { decision: 'sent' },
  { order: { qty: 1 } }, { reason: 'sales_offer_unverified' }, { followup: { agentText: 'Answered' } }])('prevents a read/write race %o', async change => {
  const hold = await oneHold()
  beforeWrite = () => Object.assign(row, change)
  expect(await claimProviderRetry(hold)).toBe(false)
  expect(writes).toEqual([])
})
it('allows an earlier audit and expired mark but excludes any later audit before or during drafting', async () => {
  tables[audits].push({ id: 2, thread_key: key, created_at: time(23) })
  tables.inbox_thread_marks.push({ thread_key: key, marked_at: time(25) })
  const hold = await oneHold()
  expect(await claimProviderRetry(hold)).toBe(true)
  tables[audits].push({ id: 3, thread_key: key, created_at: time(1) })
  expect(await providerHolds([key])).toEqual([])
  expect(await providerTurnStillWaiting(hold)).toBe(false)
  expect(writes).toHaveLength(1)
})
it.each(['inbox_thread_stars', 'inbox_thread_marks', 'inbox_ai_agent_thread_controls', 'inbox_ai_agent_presence', actions])('rechecks %s immediately before acting', async table => {
  const hold = await oneHold()
  expect(await claimProviderRetry(hold)).toBe(true)
  tables[table].push({ thread_key: key, paused: true, seen_at: time(0), marked_at: time(0), inbound_at: time(0) })
  expect(await providerTurnStillWaiting(hold)).toBe(false)
  expect(writes).toHaveLength(1)
})
it.each([actions, audits, 'inbox_thread_marks', 'inbox_thread_stars', 'inbox_ai_agent_thread_controls', 'inbox_ai_agent_presence', 'write'])('fails closed on a %s error', async table => {
  const hold = await oneHold()
  failure = table
  expect(await claimProviderRetry(hold)).toBe(false)
  expect(writes).toEqual([])
})
it.each(['is_hidden', 'is_deleted', 'from_page', 'replied_at', 'page_reply', 'missing', 'lookup_failure'])('rechecks a comment for %s', async field => {
  const id = '123_456'
  Object.assign(row, { thread_key: 'comment:' + id, channel: 'comment', inbound_message_id: id })
  const comment: Row = { comment_id: id, page_id: page.pageId, parent_id: null, is_hidden: false, is_deleted: false, from_page: false, replied_at: null }
  tables.page_comments.push(comment)
  const hold = await oneHold()
  expect(await claimProviderRetry(hold)).toBe(true)
  if (field === 'page_reply') tables.page_comments.push({ comment_id: 'reply', parent_id: id, from_page: true })
  else if (field === 'missing') tables.page_comments = []
  else if (field === 'lookup_failure') failure = 'page_comments'
  else comment[field] = field === 'replied_at' ? time(0) : true
  expect(await providerTurnStillWaiting(hold)).toBe(false)
  expect(writes).toHaveLength(1)
})
