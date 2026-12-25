// Offline. Keep the real queue, retry coordinator, transcript parser, gate and reply builder.
// From the repo root: node --input-type=module -e "import {startVitest} from 'vitest/node'; const ctx = await startVitest('test',['provider-recovery.test.ts'],{config:false,watch:false,cache:false},{resolve:{alias:{'@':process.cwd()}}}); await ctx.close()"
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AI_AGENT_BUSINESSES, defaultConfig } from './contract'
import { runAiAgentPass } from './runtime'
import { holdKey } from './provider-retry'

const io = vi.hoisted(() => ({
  record: vi.fn(), amend: vi.fn(), draft: vi.fn(), send: vi.fn(), settle: vi.fn(), claim: vi.fn(), waiting: vi.fn(),
  read: vi.fn(), markRead: vi.fn(), release: vi.fn(),
  forbidden: vi.fn(() => { throw new Error('No network, fresh orders or unrelated business operations in recovery checks') }),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/recruitment/lookup', () => ({ recruitmentSignal: async () => false }))
vi.mock('./identity', () => ({ ensureAiAgentUser: async () => ({ userId: 'agent', email: 'agent@example.invalid' }) }))
vi.mock('./session', () => ({ agentBaseUrl: () => 'https://example.invalid', mintAgentSession: async () => ({ cookieHeader: '' }) }))
vi.mock('@/lib/facebook/rate-pause', () => ({ metaRecentlyPaused: async () => false }))
vi.mock('@/lib/messenger/cache', () => ({
  listCachedMessages: io.read,
  findCachedCustomerConversations: async ({ psid }: { psid: string }) => turns.filter(t => t.psid === psid).map(t => t.row),
}))
vi.mock('@/lib/messenger/store', () => ({ markMessengerRead: io.markRead }))
vi.mock('@/lib/whatsapp/store', () => ({ listContactsForScopes: io.forbidden, listMessages: io.forbidden, markRead: io.forbidden }))
vi.mock('./sales-offers', () => ({ verifySalesOffer: io.forbidden }))
vi.mock('./followups', () => ({ updateFollowups: async () => 0 }))
vi.mock('@/lib/supabase/server', () => ({
  // Only the final reply audit lookup can access this stub.
  createAdminClient: () => ({
    from(table: string) {
      if (table !== 'inbox_reply_audits') return io.forbidden()
      const query = { select: () => query, eq: () => query, order: () => query, limit: () => query, maybeSingle: async () => ({ data: { id: 17 } }) }
      return query
    },
  }),
}))
vi.mock('./client', async importOriginal => ({
  ...await importOriginal<typeof import('./client')>(),
  fetchQueues: async () => ({
    payloads: { messenger: { conversations: turns.map(t => t.row) }, whatsapp: {}, comments: {}, marks: {}, stars: {} },
    errors: [],
  }),
  fetchExtensionSettings: async () => ({ ok: true, body: { regions: [] } }),
  requestAssist: io.draft, sendReply: io.send,
  amendOrder: io.amend, createOrder: io.forbidden, fetchCustomerRecord: io.record,
}))
vi.mock('./store', () => ({
  loadConfigs: async () => ({ MBM: { ...defaultConfig('MBM'), mode: live ? 'live' : 'off' }, DBM: defaultConfig('DBM') }),
  startRun: async () => 1, finishRun: async () => {}, failStaleClaims: async () => 0,
  releasedHolds: async () => [], expireReleases: async () => 0, spendReleases: async () => {},
  humanPresence: async () => new Map(), pausedThreadKeys: async () => new Set(),
  lastSentReplies: async () => new Map(), humanHolds: async () => false,
  countDrafts: async () => 0, mauritiusDayStartIso: () => '2026-12-20T20:00:00Z',
  decidedInboundIds: async () => new Set(turns.map(t => holdKey(t.hold.threadKey, t.hold.inboundMessageId))),
  providerHolds: async (keys: string[]) => turns.filter(t => t.provider && keys.includes(t.hold.threadKey)).map(t => t.hold),
  claimProviderRetry: io.claim, providerTurnStillWaiting: io.waiting, settleAction: io.settle, releaseClaim: io.release,
  claimInbound: io.forbidden, linkedOpenOrders: io.forbidden,
}))

const pageId = AI_AGENT_BUSINESSES.find(b => b.code === 'MBM')!.pageId
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
function customer(id: number, minutes = 30, provider = true) {
  const psid = String(90000000 + id)
  const inboundAt = ago(minutes)
  const text = 'Do you deliver on Saturdays?'
  const hold = {
    id, threadKey: `messenger:${pageId}:${psid}`, inboundMessageId: `in-${id}`,
    inboundAt, decidedAt: ago(minutes - 1), decision: 'held' as const, released: false,
  }
  const row = {
    id: `thread-${id}`, pageId, customer: { id: psid, name: 'Example Customer' },
    snippet: text, lastFromCustomer: true, updatedTime: inboundAt, messageCount: 1,
  }
  const messages = [{ id: hold.inboundMessageId, text, createdTime: inboundAt, fromPage: false }]
  return { psid, hold, row, messages, provider }
}

let turns: ReturnType<typeof customer>[]
let live: boolean
const response = (servedBy: string | null) => ({
  ok: true, status: 200, body: { success: true, servedBy, reply: 'Yes, we deliver on Saturdays.', salesScope: { kind: 'support' } },
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-21T05:00:00Z'))
  vi.resetAllMocks()
  vi.stubGlobal('fetch', io.forbidden)
  io.record.mockImplementation(io.forbidden)
  io.amend.mockImplementation(io.forbidden)
  live = true
  turns = [customer(1)]
  io.read.mockImplementation(async (_page: string, psid: string) => [...turns.find(t => t.psid === psid)!.messages])
  io.claim.mockResolvedValue(true)
  io.waiting.mockResolvedValue(true)
  io.draft.mockResolvedValue(response('openai'))
  io.send.mockResolvedValue({ ok: true, status: 200, body: { success: true, messageId: 'mock-reply' } })
  io.markRead.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  expect(io.forbidden).not.toHaveBeenCalled()
})

async function pass() {
  const summary = await runAiAgentPass('cron')
  expect(summary.businesses.MBM?.failed).toBe(0)
  return summary.businesses.MBM!
}

it('reaches a due provider hold behind more than 40 already-decided recent Messenger turns', async () => {
  const older = customer(100, 90)
  turns = [...Array.from({ length: 45 }, (_, i) => customer(i + 1, i + 2, false)), older]
  expect((await pass()).sent).toBe(1)
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.claim).toHaveBeenCalledWith(expect.objectContaining({ id: older.hold.id }))
  expect(io.send).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
    path: '/api/inbox/send', body: expect.objectContaining({ recipientId: older.psid }),
  }))
  expect(io.settle).toHaveBeenCalledExactlyOnceWith(older.hold.id, expect.objectContaining({ decision: 'sent' }))
})

it('does not retry a provider decision still cooling down or one beyond the reply window', async () => {
  turns = [customer(1, 5), customer(2, 24 * 60 + 1)]
  await pass()
  expect(io.claim).not.toHaveBeenCalled()
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it('does not draft or overwrite a hold another worker has claimed', async () => {
  io.claim.mockResolvedValue(false)
  await pass()
  expect(io.claim).toHaveBeenCalledTimes(1)
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.settle).not.toHaveBeenCalled()
})

it('two overlapping passes with one successful claim produce just one answer', async () => {
  io.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  const results = await Promise.all([pass(), pass()])
  expect(results.map(result => result.sent).sort()).toEqual([0, 1])
  expect(io.claim).toHaveBeenCalledTimes(2)
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.send).toHaveBeenCalledTimes(1)
  expect(io.settle).toHaveBeenCalledTimes(1)
})

it('does not send if the final check finds an intervention outside the cached transcript', async () => {
  io.waiting.mockResolvedValue(false)
  await pass()
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.waiting).toHaveBeenCalledTimes(1)
  expect(io.waiting.mock.calls[0][0]).toBe(io.claim.mock.calls[0][0])
  expect(io.send).not.toHaveBeenCalled()
  expect(io.settle).not.toHaveBeenCalled()
})

it('does not draft for a human-answered thread still present in an older queue snapshot', async () => {
  turns[0].messages.push({ id: 'out', text: 'We do.', createdTime: ago(1), fromPage: true })
  await pass()
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it('respects a switch to Off while the recovery draft is in progress', async () => {
  io.draft.mockImplementationOnce(async () => {
    live = false
    return response('openai')
  })
  expect((await pass()).sent).toBe(0)
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.send).not.toHaveBeenCalled()
  expect(io.waiting).not.toHaveBeenCalled()
})

it.each([true, false])('rereads the transcript after drafting and suppresses stale replies (fromPage=%s)', async fromPage => {
  io.draft.mockImplementationOnce(async () => {
    turns[0].messages.push({ id: 'later', text: 'One more question.', createdTime: ago(1), fromPage })
    return response('openai')
  })
  expect((await pass()).sent).toBe(0)
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.send).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

it('probes once while the main provider is down and leaves the other holds untouched', async () => {
  turns = [customer(1), customer(2), customer(3)]
  io.draft.mockResolvedValue({ ok: false, status: 500, body: { success: false, error: 'Every provider failed' } })
  const result = await pass()
  expect(result.held).toBe(1)
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.claim).toHaveBeenCalledTimes(1)
  expect(io.waiting).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.settle).toHaveBeenCalledExactlyOnceWith(expect.any(Number), expect.objectContaining({ decision: 'held', reason: 'no_draft' }))
})

it.each([null, 'gemini'])('a canned or standby reply (%s) cannot unlock recovery even without a warning', async tier => {
  turns = [customer(1), customer(2), customer(3)]
  io.draft.mockResolvedValue(response(tier))
  await pass()
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.send).not.toHaveBeenCalled()
  expect(io.waiting).not.toHaveBeenCalled()
})

it.each(['openai', 'gateway'])('a confirmed %s answer releases parallel retries once per turn', async tier => {
  turns = [customer(1), customer(2), customer(3)]
  io.draft.mockResolvedValue(response(tier))
  expect((await pass()).sent).toBe(3)
  expect(io.draft).toHaveBeenCalledTimes(3)
  expect(io.claim).toHaveBeenCalledTimes(3)
  expect(io.waiting).toHaveBeenCalledTimes(3)
  expect(io.send).toHaveBeenCalledTimes(3)
  expect(io.settle.mock.calls.map(([id]) => id).sort()).toEqual([1, 2, 3])
  expect(io.send.mock.calls.map(([, request]) => request.body.recipientId).sort()).toEqual(turns.map(t => t.psid))
})

it('hands an unanswered cancellation to staff before redrafting, even with a second customer message', async () => {
  turns[0].messages.unshift({ id: 'earlier', text: 'Please do not deliver.', createdTime: ago(31), fromPage: false })
  turns[0].messages[1].text = 'Thank you'
  const result = await pass()
  expect(result.held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ decision: 'held', reason: 'complaint_or_after_sales' }))
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

it.each(['Hello wanted to be your contractor for delivery', 'Interested for contractor', 'Need to apply for contractor'])('hands a contractor application to Recruitment before any product draft, order or retry: %s', async text => {
  turns[0].messages[0].text=text
  Object.assign(turns[0].row,{snippet:text,adName:'MBM - Nail Free Glue - B1G1 - 3',product:'Nail Free Glue',adClickedAt:ago(30)})
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1,expect.objectContaining({decision:'held',reason:'agent_has_it'}))
  for (const operation of [io.draft,io.send,io.record,io.amend,io.markRead]) expect(operation).not.toHaveBeenCalled()
})

it('does not turn an interview acceptance into a sale on retry', async () => {
  turns[0].messages.unshift({ id: 'invite', text: 'You are kindly requested to attend a recruitment interview at our office.', createdTime: ago(65), fromPage: true })
  turns[0].messages[1].text = 'I will be present'
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ decision: 'held', reason: 'agent_has_it' }))
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it('keeps job requests and contact details out of sales on provider recovery', async () => {
  turns[0].messages.unshift({ id: 'job', text: 'Are you hiring riders?', createdTime: ago(31), fromPage: false })
  turns[0].messages[1].text = 'Phoenix 50000000'
  expect((await pass()).held).toBe(1)
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.amend).not.toHaveBeenCalled()
})

it('preserves order cancellation review even if the previous message was about recruitment', async () => {
  turns[0].messages.unshift({ id: 'invite', text: 'Can you attend a job interview?', createdTime: ago(65), fromPage: true })
  turns[0].messages[1].text = 'Cancel my order please'
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ reason: 'complaint_or_after_sales' }))
  expect(io.draft).not.toHaveBeenCalled()
})

it('a later explicit sales question runs normally, without application details in the model request', async () => {
  turns[0].messages.unshift({ id: 'job', text: 'Are you hiring riders? My phone is 50000000.', createdTime: ago(66), fromPage: false },
    { id: 'invite', text: 'Can you attend a job interview?', createdTime: ago(65), fromPage: true })
  expect((await pass()).sent).toBe(1)
  expect(io.draft).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
    messages: [expect.objectContaining({ text: 'Do you deliver on Saturdays?' })],
  }))
})

it('holds a cancellation claim that the AI invents on a normal question', async () => {
  const draft = response('openai')
  draft.body.reply = 'Order cancelled as requested.'
  io.draft.mockResolvedValueOnce(draft)
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ decision: 'held', reason: 'complaint_or_after_sales', replyText: null }))
  expect(io.send).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

it.each([
  'Noted, we will change your order to 1 Multi-Function Camping Lamp.',
  "Noted, 6 Hair Towels all in Nude Pink. We'll update your order accordingly.",
])('holds an unsupported quantity promise before any write or send: %s', async reply => {
  const draft = response('openai')
  draft.body.reply = reply
  io.draft.mockResolvedValueOnce(draft)
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ reason: 'open_order_change', replyText: null }))
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

function draftReduction(reply: string) {
  const draft = response('openai')
  const order = {
    customerName: 'Example', contact1: '57000000', contact2: '', productId: 'p1', productName: 'Camping Lamp',
    amount: 875, qty: 1, deliveryDate: '2026-12-22', region: 'Phoenix', salesType: 'sale', notes: '',
  }
  io.draft.mockResolvedValueOnce({ ...draft, body: { ...draft.body, reply, order } })
  io.record.mockResolvedValueOnce({ ok: true, body: { openOrders: [{
    id: 'lamp', products: order.productName, qty: 2, business: 'MBM', locality: order.region, notes: '',
    deliveryDate: order.deliveryDate, createdAt: ago(120), parentDeliveryId: null,
  }] } })
}

it('leaves an unconfirmed proposed quantity alone, even with an open order', async () => {
  draftReduction('We will change your order to 1 Camping Lamp.')
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ reason: 'open_order_change' }))
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it.each([true, false])('only sends after the amendment reports the actual quantity change (saved=%s)', async saved => {
  draftReduction('We will change your order to 1 x Camping Lamp.')
  io.amend.mockResolvedValueOnce({ ok: true, body: { success: true, changed: saved ? ['quantity to 1'] : ['notes to "red"'] } })
  const result = await pass()
  expect(io.amend).toHaveBeenCalledWith(expect.anything(), { id: 'lamp', contact1: '57000000', qty: 1 })
  expect(result.sent).toBe(Number(saved))
  expect(io.send).toHaveBeenCalledTimes(Number(saved))
  if (saved) expect(io.amend.mock.invocationCallOrder[0]).toBeLessThan(io.send.mock.invocationCallOrder[0])
  else expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ reason: 'order_amend_failed', replyText: null }))
})
