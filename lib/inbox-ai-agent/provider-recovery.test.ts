// Offline. Keep the real queue, retry coordinator, transcript parser, gate and reply builder.
// From the repo root: node --input-type=module -e "import {startVitest} from 'vitest/node'; const ctx = await startVitest('test',['provider-recovery.test.ts'],{config:false,watch:false,cache:false},{resolve:{alias:{'@':process.cwd()}}}); await ctx.close()"
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AI_AGENT_BUSINESSES, defaultConfig } from './contract'
import { runAiAgentPass } from './runtime'
import { holdKey } from './provider-retry'

const io = vi.hoisted(() => ({
  heldThread:vi.fn(), comments:vi.fn(), record: vi.fn(), amend: vi.fn(), draft: vi.fn(), send: vi.fn(), settle: vi.fn(), claim: vi.fn(), waiting: vi.fn(),
  liveRule: vi.fn(), reserve: vi.fn(), verifyFirst: vi.fn(), heads: vi.fn(), fresh: vi.fn(), released: vi.fn(), manual: vi.fn(),
  deep: vi.fn(), whatsapp: vi.fn(), contacts: vi.fn(), read: vi.fn(), markRead: vi.fn(), release: vi.fn(),
  forbidden: vi.fn(() => { throw new Error('No network, fresh orders or unrelated business operations in recovery checks') }),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/recruitment/lookup', () => ({ recruitmentSignal: async () => false }))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: async () => ({query:io.verifyFirst,end:async()=>{}}) }))
vi.mock('./live-product-question',()=>({liveProductRule:io.liveRule,reserveLiveQuestion:io.reserve}))
vi.mock('@/lib/recruitment/comment-review',()=>({reviewJobComments:io.comments}))
vi.mock('./queue-heads', () => ({ readQueueHeads: io.heads }))
vi.mock('./identity', () => ({ ensureAiAgentUser: async () => ({ userId: 'agent', email: 'agent@example.invalid' }) }))
vi.mock('./session', () => ({ agentBaseUrl: () => 'https://example.invalid', mintAgentSession: async () => ({ userId: 'agent', cookieHeader: '' }) }))
vi.mock('@/lib/facebook/rate-pause', () => ({ metaRecentlyPaused: async () => false }))
vi.mock('@/lib/messenger/cache', () => ({
  findHeldMessengerConversation:io.heldThread, listCachedMessages: io.read, listSalesCachedMessages: io.deep,
  findCachedCustomerConversations: async ({ psid }: { psid: string }) => turns.filter(t => t.psid === psid).map(t => t.row),
}))
vi.mock('@/lib/messenger/store', () => ({ markMessengerRead: io.markRead }))
vi.mock('@/lib/whatsapp/store', () => ({ listContactsForScopes: io.forbidden, listMessages: io.forbidden, listSalesMessages: io.whatsapp, markRead: io.forbidden }))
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
    payloads: { messenger: { conversations: turns.map(t => t.row) }, whatsapp: { contacts:io.contacts() }, comments: {}, marks: {}, stars: {} },
    errors: [],
  }),
  fetchExtensionSettings: async () => ({ ok: true, body: { regions: [] } }),
  requestAssist: io.draft, sendReply: io.send,
  amendOrder: io.amend, createOrder: io.forbidden, fetchCustomerRecord: io.record,
}))
vi.mock('./store', () => ({
  loadConfigs: async () => ({ MBM: { ...defaultConfig('MBM'), mode: live ? 'live' : 'off' }, DBM: defaultConfig('DBM') }),
  startRun: async () => 1, finishRun: async () => {}, failStaleClaims: async () => 0,
  releasedHolds: io.released, expireReleases: async () => 0, claimReleasedRetry: io.manual,
  humanPresence: async () => new Map(), pausedThreadKeys: async () => new Set(),
  lastSentReplies: async () => new Map(), humanHolds: async () => false,
  countDrafts: async () => 0, mauritiusDayStartIso: () => '2026-12-20T20:00:00Z',
  decidedInboundIds: async () => new Set(turns.map(t => holdKey(t.hold.threadKey, t.hold.inboundMessageId))),
  providerHolds: async (keys: string[]) => turns.filter(t => t.provider && keys.includes(t.hold.threadKey)).map(t => t.hold),
  claimProviderRetry: io.claim, providerTurnStillWaiting: io.waiting, settleAction: io.settle, releaseClaim: io.release,
  claimInbound: io.fresh, linkedOpenOrders: io.forbidden,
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
  io.deep.mockImplementation(io.forbidden)
  io.whatsapp.mockImplementation(io.forbidden)
  io.contacts.mockReturnValue([])
  io.liveRule.mockResolvedValue(null)
  io.reserve.mockImplementation(io.forbidden)
  io.verifyFirst.mockImplementation(io.forbidden)
  io.fresh.mockImplementation(io.forbidden)
  io.released.mockResolvedValue([])
  io.manual.mockImplementation(io.forbidden)
  io.heads.mockImplementation(async () => new Map(turns.map(t => {
    const m = t.messages.at(-1)!
    return [t.hold.threadKey, { id: m.id, incoming: !m.fromPage, decided: m.id === t.hold.inboundMessageId }]
  })))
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
  vi.unstubAllEnvs()
  expect(io.forbidden).not.toHaveBeenCalled()
})

async function pass() {
  const summary = await runAiAgentPass('cron')
  expect(summary.businesses.MBM?.failed).toBe(0)
  return summary.businesses.MBM!
}

it.each(['I will not go ahead with the order\nThanks anyways','No im asking for the work application'])(
  'stops a draft if the original message changes in place to %s', async text => {
    io.read.mockResolvedValueOnce(turns[0].messages)
      .mockResolvedValueOnce([{ ...turns[0].messages[0], text }])
    const result=await pass()
    expect(result.sent).toBe(0)
    expect(io.draft).toHaveBeenCalledOnce()
    expect(io.release).toHaveBeenCalledOnce()
    expect(io.send).not.toHaveBeenCalled()
  })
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
  'No problem, we will change it to 1 offer at Rs 475, so you will get 2 rolls delivered to Example Town on Monday.',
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

it.each([10, 40])('reaches an older fresh turn behind 500 already-decided DMs at limit %i', async limit => {
  const waiting = customer(501, 550, false)
  // Another turn on the same thread, with exactly the same timestamp.
  waiting.messages[0].id = 'new-native-id'
  turns = [...Array.from({ length: 500 }, (_, i) => customer(i + 1, i + 1, false)), waiting]
  io.fresh.mockResolvedValue(502)
  const summary = await runAiAgentPass(limit === 10 ? 'webhook' : 'cron', { limit })
  expect(summary.businesses.MBM?.sent).toBe(1)
  expect(io.fresh).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ inboundMessageId: 'new-native-id' }))
  expect(io.read.mock.calls.every(([, psid]) => psid === waiting.psid)).toBe(true)
  expect(io.send).toHaveBeenCalledTimes(1)
})

it('does not act when an inbound changed between scheduling and the transcript', async () => {
  io.heads.mockResolvedValue(new Map([[turns[0].hold.threadKey, { id: 'prior-id', incoming: true, decided: false }]]))
  expect((await pass()).skipped.context_changed).toBe(1)
  expect(io.claim).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it('uses the original transcript and conditional claim when scheduling metadata is unavailable', async () => {
  io.heads.mockRejectedValue(new Error('offline'))
  expect((await pass()).sent).toBe(1)
  expect(io.claim).toHaveBeenCalledTimes(1)
})

it('does not consume manual releases outside the time or count budget', async () => {
  turns = [customer(1), customer(2)]
  for (const t of turns) t.hold.released = true
  io.released.mockResolvedValue(turns.map(t => t.hold))
  io.manual.mockResolvedValue(true)
  await runAiAgentPass('cron', { budgetMs: -1 })
  expect(io.manual).not.toHaveBeenCalled()
  await runAiAgentPass('cron', { limit: 1 })
  expect(io.manual).toHaveBeenCalledTimes(1)
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.send).toHaveBeenCalledTimes(1)
})

it('requires the manual claim even when the same release is picked up by two passes', async () => {
  turns[0].hold.released = true
  io.released.mockResolvedValue([turns[0].hold])
  io.manual.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  await Promise.all([pass(), pass()])
  expect(io.manual).toHaveBeenCalledTimes(2)
  expect(io.draft).toHaveBeenCalledTimes(1)
  expect(io.send).toHaveBeenCalledTimes(1)
})

it('leaves a manual request untouched if staff has since answered', async () => {
  turns[0].hold.released = true
  io.released.mockResolvedValue([turns[0].hold])
  turns[0].messages.push({ id: 'staff-out', text: 'Already answered', fromPage: true, createdTime: ago(1) })
  await pass()
  expect(io.manual).not.toHaveBeenCalled()
  expect(io.read).not.toHaveBeenCalled()
  expect(io.draft).not.toHaveBeenCalled()
})

it('leaves an old manual release alone when a new turn is outside the ordinary queue', async () => {
  turns[0].hold.released = true
  io.released.mockResolvedValue([turns[0].hold])
  Object.assign(turns[0].row,{recruitment:true})
  turns[0].messages.push({ id: 'different', text: 'New question', fromPage: false, createdTime: ago(1) })
  await pass()
  expect(io.manual).not.toHaveBeenCalled()
  expect(io.read).not.toHaveBeenCalled()
  expect(io.fresh).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

function quantityOpening() {
  vi.stubEnv('BUILD_AT', ago(60))
  const item=customer(1,5,false)
  item.row.snippet = item.messages[0].text = 'I want 2'
  item.messages[0].id = 'unclaimed'
  turns = [item]
  io.verifyFirst.mockResolvedValue({ rows: [{ verified:true }] })
  io.fresh.mockResolvedValue(101)
  const draft = response('openai')
  io.draft.mockResolvedValue({ ...draft,body:{
    ...draft.body, reply:'Which product would you like to order?', intent:'ready_to_order',
    readyToOrder:false, missing:['product','phone','locality'],
    order:{ productId:null, productName:'', salesType:'sale', qty:2, amount:0, contact1:'', contact2:'', region:'', notes:'', sourceDeliveryId:null },
    salesScope:{kind:'review',detail:'No exact active-ad product could be identified for this enquiry.'},
  } })
  return item
}

it('asks for the product once via the ordinary sender on a verified first quantity enquiry, with no order', async () => {
  const item = quantityOpening()
  expect((await pass()).sent).toBe(1)
  expect(io.verifyFirst).toHaveBeenCalledTimes(1)
  expect(io.send).toHaveBeenCalledExactlyOnceWith(expect.anything(),expect.objectContaining({
    path:'/api/inbox/send', body:expect.objectContaining({recipientId:item.psid, text:'Which product would you like? You can send the name or a photo.'}),
  }))
  expect(io.settle).toHaveBeenCalledWith(101,expect.objectContaining({decision:'sent',order:null,deliveryId:null}))
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.record).not.toHaveBeenCalled()
})

it.each(['not original','prior build','unavailable','provider retry','unresolved label'])('retains a product review without a send on %s', async reason => {
  const item = quantityOpening()
  if (reason==='prior build') vi.stubEnv('BUILD_AT',ago(4))
  if (reason==='not original') io.verifyFirst.mockResolvedValue({ rows: [{ verified:false }] })
  if (reason==='unavailable') io.verifyFirst.mockRejectedValue(new Error('Unavailable'))
  if (reason==='provider retry') {
    item.hold.inboundMessageId='unclaimed'
    item.hold.decidedAt=ago(12)
    item.provider=true
  }
  if (reason==='unresolved label') Object.assign(item.row,{product:'Example item'})
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(expect.any(Number),expect.objectContaining({reason:'sales_offer_unverified'}))
  expect(io.send).not.toHaveBeenCalled()
  expect(io.amend).not.toHaveBeenCalled()
})

it('rechecks the sole message and current switches before asking a product question',async()=>{
  const item=quantityOpening()
  io.verifyFirst.mockImplementationOnce(async()=> {
    item.messages[0]={...item.messages[0],text:'Different content, same ID'}
    return {rows:[{verified:true}]}
  })
  await pass()
  expect(io.release).toHaveBeenCalledWith(101)
  quantityOpening()
  io.verifyFirst.mockImplementationOnce(async()=> {
    live=false
    return {rows:[{verified:true}]}
  })
  await pass()
  expect(io.release).toHaveBeenCalledTimes(2)
  expect(io.send).not.toHaveBeenCalled()
})

it('only considers a decided held question with opt-in, spare capacity and a production cron trigger',async()=>{
  const item=quantityOpening()
  item.hold.inboundMessageId=item.messages[0].id
  io.verifyFirst.mockResolvedValue({rows:[]})
  const options={recoverProductQuestions:true}
  vi.stubEnv('VERCEL_ENV','preview')
  await runAiAgentPass('cron',options)
  vi.stubEnv('VERCEL_ENV','production')
  await runAiAgentPass('webhook',options)
  await runAiAgentPass('manual',options)
  await runAiAgentPass('cron')
  await runAiAgentPass('cron',{...options,limit:0})
  expect(io.verifyFirst).not.toHaveBeenCalled()
  await runAiAgentPass('cron',options)
  expect(io.verifyFirst).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("a.reason='sales_offer_unverified'"),
    expect.arrayContaining([item.hold.threadKey,item.messages[0].id,item.messages[0].text]))
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.fresh).not.toHaveBeenCalled()
  expect(io.settle).not.toHaveBeenCalled()
})

it('runs the independent hold scan only on the opted-in production schedule',async()=>{
  turns=[]
  io.comments.mockResolvedValue([])
  io.verifyFirst.mockResolvedValue({rows:[]})
  const options={reviewHeld:true}
  vi.stubEnv('VERCEL_ENV','preview')
  await runAiAgentPass('cron',options)
  vi.stubEnv('VERCEL_ENV','production')
  await runAiAgentPass('manual',options)
  await runAiAgentPass('webhook',options)
  await runAiAgentPass('cron')
  expect(io.verifyFirst).not.toHaveBeenCalled()
  expect(io.comments).not.toHaveBeenCalled()
  await runAiAgentPass('cron',options)
  expect(io.verifyFirst).toHaveBeenCalledTimes(1)
  expect(io.comments).toHaveBeenCalledTimes(1)
  expect(io.send).not.toHaveBeenCalled()
  expect(io.draft).not.toHaveBeenCalled()
})

it('leaves provider recovery in charge of a due provider hold even with production cron opt-in',async()=>{
  const item=quantityOpening()
  item.hold.inboundMessageId=item.messages[0].id
  item.hold.decidedAt=ago(14)
  item.hold.inboundAt=ago(15)
  item.provider=true
  vi.stubEnv('VERCEL_ENV','production')
  await runAiAgentPass('cron',{recoverProductQuestions:true})
  expect(io.claim).toHaveBeenCalledTimes(1)
  expect(io.verifyFirst).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it.each([true,false])('requires a final reservation for an approved phrase, without order effects (%s)',async allowed=>{
  const item=quantityOpening()
  item.row.snippet=item.messages[0].text='Can I buy one?'
  io.liveRule.mockResolvedValue({id:'approval',phrase:'can i buy one',area:'sales',activatedAt:ago(10)})
  io.reserve.mockResolvedValue(allowed)
  const result=await pass()
  expect(io.reserve).toHaveBeenCalledTimes(1)
  expect(result.sent).toBe(allowed?1:0)
  expect(result.held).toBe(allowed?0:1)
  expect(io.record).not.toHaveBeenCalled()
  expect(io.amend).not.toHaveBeenCalled()
  if(allowed){
    expect(io.send).toHaveBeenCalledExactlyOnceWith(expect.anything(),expect.objectContaining({
      body:expect.objectContaining({text:'Which product would you like? You can send the name or a photo.',
        audit:expect.objectContaining({orderAction:'none',aiOrder:null,sentOrder:null})}),
    }))
    expect(io.settle).toHaveBeenCalledWith(101,expect.objectContaining({decision:'sent',order:null,deliveryId:null,
      assist:expect.objectContaining({liveWordingId:'approval'})}))
  } else {
    expect(io.send).not.toHaveBeenCalled()
    expect(io.settle).not.toHaveBeenCalled()
  }
})
it('never checks live wording for a provider retry',async()=>{
  const item=quantityOpening()
  item.row.snippet=item.messages[0].text='Can I buy one?'
  item.hold.inboundMessageId='unclaimed'
  item.hold.decidedAt=ago(12)
  item.provider=true
  expect((await pass()).held).toBe(1)
  expect(io.liveRule).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it('keeps the reservation as a visible hold when an approved reply has uncertain delivery',async()=>{
  const item=quantityOpening()
  item.row.snippet=item.messages[0].text='Can I buy one?'
  io.liveRule.mockResolvedValue({id:'approval',phrase:'can i buy one',area:'sales',activatedAt:ago(10)})
  io.reserve.mockResolvedValue(true)
  io.send.mockResolvedValue({ok:true,body:{success:true,savedLocally:false}})
  expect((await pass()).held).toBe(1)
  expect(io.send).toHaveBeenCalledTimes(1)
  expect(io.settle).not.toHaveBeenCalled()
  expect(io.release).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

function olderConversation(prefix:string) {
  const turn=turns[0]
  const previous=Array.from({length:499},(_,i)=>({id:'past-'+i,createdTime:ago(31),text:'Please',fromPage:false}))
  turn.messages=[...previous,...turn.messages]
  const first={id:'oldest',createdTime:ago(32),text:prefix,fromPage:false}
  return {messages:[first,...turn.messages],hasMore:false}
}

it('uses the extended Messenger check to protect a pending cancellation beyond the first 500',async()=>{
  io.deep.mockResolvedValue(olderConversation('Please cancel my order'))
  await pass()
  expect(io.deep).toHaveBeenCalledWith(pageId,turns[0].psid)
  expect(io.settle).toHaveBeenCalledWith(1,expect.objectContaining({decision:'held',reason:'complaint_or_after_sales'}))
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it('uses older history for safety only and stops on a changed earlier message before sending',async()=>{
  const first=olderConversation('Older instructions about my wallet')
  const second=structuredClone(first)
  second.messages[0].text='I would like to cancel my order'
  io.deep.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  await pass()
  expect(io.draft).toHaveBeenCalledOnce()
  expect(io.draft.mock.calls[0][1].messages).toHaveLength(500)
  expect(JSON.stringify(io.draft.mock.calls[0])).not.toContain('Older instructions')
  expect(io.release).toHaveBeenCalledOnce()
  expect(io.send).not.toHaveBeenCalled()
})

it('preserves a normal answer in a long conversation with unchanged context',async()=>{
  const transcript=olderConversation('Please')
  io.deep.mockResolvedValueOnce(transcript).mockResolvedValueOnce(structuredClone(transcript))
  expect((await pass()).sent).toBe(1)
  expect(io.markRead).toHaveBeenCalledOnce()
  expect(io.deep).toHaveBeenCalledTimes(2)
})

function whatsappHistory() {
  const phoneNumberId = AI_AGENT_BUSINESSES.find(b => b.code === 'MBM')!.phoneNumberId
  const waId='23050000000'
  const key='whatsapp:'+phoneNumberId+':'+waId
  const messages=Array.from({length:1000},(_,i)=>({
    id:'wa'+i,type:'text',direction:'in',createdAt:ago(32),body:'Please',
  }))
  const last=messages[999]
  last.createdAt=ago(30)
  last.body='Do you deliver on Saturdays?'
  turns=[]
  io.contacts.mockReturnValue([{waId,phoneNumberId,lastMessageAt:last.createdAt,lastFromCustomer:true,
    canSend:true,messageCount:1000,lastSnippet:last.body,unreadCount:1}])
  io.heads.mockResolvedValue(new Map([[key,{id:last.id,incoming:true,decided:false}]]))
  io.fresh.mockResolvedValue(9)
  return {waId,phoneNumberId,messages}
}

it('checks an unanswered cancellation before the newest 100 WhatsApp messages without calling the model',async()=>{
  const {waId,phoneNumberId,messages}=whatsappHistory()
  messages[0].body='Cancel my order'
  io.whatsapp.mockResolvedValue({messages,readVersion:'15'})
  await pass()
  expect(io.whatsapp).toHaveBeenCalledWith(waId,phoneNumberId)
  expect(io.settle).toHaveBeenCalledWith(9,expect.objectContaining({reason:'complaint_or_after_sales'}))
  expect(io.draft).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
})

it('releases a WhatsApp draft if an earlier message changed without a new latest message',async()=>{
  const {messages}=whatsappHistory()
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({readiness:{contextVersion:15}})))
  io.whatsapp.mockResolvedValueOnce({messages,readVersion:'15'}).mockResolvedValueOnce({messages,readVersion:'16'})
  await pass()
  expect(io.draft).toHaveBeenCalledOnce()
  expect(io.draft.mock.calls[0][1]).not.toHaveProperty('messages')
  expect(io.release).toHaveBeenCalledOnce()
  expect(io.send).not.toHaveBeenCalled()
})

it('checks held leads before a saturated cron batch and returns unused slots to drafts',async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  turns=Array.from({length:45},(_,n)=>customer(n+1,15+n))
  io.verifyFirst.mockResolvedValue({rows:[]})
  const result=await runAiAgentPass('cron',{reviewHeld:true})
  expect(io.verifyFirst).toHaveBeenCalledOnce()
  expect(io.verifyFirst.mock.invocationCallOrder[0]).toBeLessThan(io.draft.mock.invocationCallOrder[0])
  expect(result.businesses.MBM?.sent).toBe(40)
  expect(io.send).toHaveBeenCalledTimes(40)
})

it('shares a busy pass with a verified held customer without exceeding its reply limit',async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  const held=customer(50,20,false)
  const text='How much?'
  held.messages[0].text=held.row.snippet=text
  turns=[held,...Array.from({length:45},(_,n)=>customer(n+1,15+n))]
  io.verifyFirst.mockResolvedValueOnce({rows:[{
    id:'50',business:'MBM',channel:'messenger',thread_key:held.hold.threadKey,
    inbound_message_id:held.hold.inboundMessageId,customer_text:text,reason:'sales_offer_unverified',
    inbound_at:new Date(held.hold.inboundAt),assist:{afterSales:false,readyToOrder:false},version:'1',guarded:false,newer:null,
  }]}).mockResolvedValue({rows:[{id:'50'}]})
  const result=await runAiAgentPass('cron',{reviewHeld:true})
  expect(io.send.mock.calls[0][1].body).toMatchObject({recipientId:held.psid,text:'Which product are you asking about?'})
  expect(result.businesses.MBM?.sent).toBe(40)
  expect(io.draft).toHaveBeenCalledTimes(39)
  expect(io.send).toHaveBeenCalledTimes(40)
})

it.each(['503', 'malformed', 'timeout', 'proposal', 'unstamped', 'undated'])('holds an amendment before sending when the open day cannot be verified (%s)', async problem => {
  const draft = response('openai')
  const order = {
    customerName: 'Example', contact1: '57000000', contact2: '', productId: 'p1', productName: 'Camping Lamp',
    amount: 875, qty: 1, deliveryDate: '2026-12-22', region: 'Phoenix', salesType: 'sale', notes: '',
  }
  io.draft.mockResolvedValueOnce({ ...draft, body: { ...draft.body, reply: 'We will deliver on Tuesday.', order } })
  if (problem === '503') io.record.mockResolvedValueOnce({ ok: false, status: 503, body: { error: 'Dates unavailable' } })
  else if (problem === 'malformed') io.record.mockResolvedValueOnce({ ok: true, body: {} })
  else if (problem === 'timeout') io.record.mockRejectedValueOnce(new Error('timed out'))
  else io.record.mockResolvedValueOnce({ ok: true, body: { openOrders: [{
    id: 'lamp', products: order.productName, qty: 1, business: 'MBM', locality: order.region, notes: '',
    deliveryDate: problem === 'undated' ? null : '2026-11-02', createdAt: ago(120), parentDeliveryId: null,
    requestedDeliveryDate: problem === 'proposal' ? order.deliveryDate : null, awaitingDateValidation: problem === 'unstamped',
  }] } })
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ decision: 'held', reason: 'open_order_change', replyText: null }))
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

it('uses scoped click hydration for a held Messenger turn outside the Lead Desk page',async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  const held=customer(50,20,false)
  turns=[]
  io.heldThread.mockResolvedValue({...held.row, adId:'999', product:'Lamp', productId:'123',
    adClickedAt:held.row.updatedTime, adHistory:[{adId:'999',adName:'Lamp',clickedAt:held.row.updatedTime}]})
  io.read.mockResolvedValueOnce(held.messages)
  io.verifyFirst.mockResolvedValueOnce({rows:[{
    id:'50',business:'MBM',channel:'messenger',thread_key:held.hold.threadKey,
    inbound_message_id:held.hold.inboundMessageId,customer_text:held.row.snippet,reason:'sales_offer_unverified',
    inbound_at:new Date(held.hold.inboundAt),assist:{afterSales:false,readyToOrder:false},version:'1',guarded:false,newer:null,
  }]}).mockResolvedValue({rows:[]})
  io.comments.mockResolvedValue([])
  await runAiAgentPass('cron',{reviewHeld:true})
  expect(io.heldThread).toHaveBeenCalledWith(pageId,held.psid)
  // The ad, page and catalogue id identify the row. A display label by
  // itself is insufficient and the missing row here must stop the reply.
  expect(io.verifyFirst).toHaveBeenCalledWith(expect.stringContaining('from public.products'),['999',pageId,'123'])
  expect(io.send).not.toHaveBeenCalled()
})

it('retains addition and pin review flags without copying the raw pin into the hold',async()=>{
  const draft=response('openai')
  io.draft.mockResolvedValueOnce({...draft,body:{...draft.body,addition:true,deliveryPinCheck:{state:'review',detail:'Check',coordinates:[1,2]}}})
  await pass()
  const assist=io.settle.mock.calls[0][1].assist
  expect(assist.addition).toBe(true)
  expect(assist.deliveryPinCheck).toEqual({state:'review'})
  expect(io.send).not.toHaveBeenCalled()
})

it.each([
  { saved: 2, requested: 1, reply: 'No problem, we will change it to 1 offer at Rs 475, so you will get 2 rolls delivered to Example Town on Monday.' },
  { saved: 1, requested: 2, reply: 'We’ll change it to 2 paid offers, so you will receive 4 rolls.' },
  { saved: 2, requested: 2, reply: 'We will change it to one paid offer.' },
])('holds unsupported paid-offer promises without a send or an amendment ($saved, $requested)', async ({ saved, requested, reply }) => {
  const draft = response('openai')
  const order = {
    customerName: 'Example', contact1: '57000000', contact2: '', productId: 'p1', productName: 'Example Tape - B1G1',
    amount: 475 * requested, qty: requested, deliveryDate: '2026-12-28', region: 'Example Town', salesType: 'sale', notes: '',
  }
  io.draft.mockResolvedValueOnce({ ...draft, body: { ...draft.body, reply, order } })
  io.record.mockResolvedValueOnce({ ok: true, body: { openOrders: [{
    id: 'tape', products: order.productName, qty: saved, business: 'MBM', locality: order.region, notes: '',
    deliveryDate: order.deliveryDate, createdAt: ago(120), parentDeliveryId: null,
  }] } })
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ decision: 'held', reason: 'open_order_change', replyText: null }))
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

const alternateArea = 'Noted, delivery will be at The Vale instead on Monday. Any special instructions for the rider?'
const replacementTown = 'Noted, we’ll deliver to Mer Rouge instead on Monday 4 January 2027.'

function localityDraft(reply: string, region: string, saved: string | null, verified = true) {
  const draft = response('openai')
  const order = {
    customerName: 'Example Customer', contact1: '57000000', contact2: '', productId: 'p1', productName: 'Example Lamp',
    amount: 875, qty: 1, deliveryDate: '2027-01-04', region, salesType: 'sale', notes: '',
  }
  const addressReview = { locality: region, status: 'verified', source: verified ? 'customer' : 'history' }
  io.draft.mockResolvedValueOnce({ ...draft, body: { ...draft.body, reply, order, addressReview } })
  const target = {
    id: 'lamp', products: order.productName, qty: 1, business: 'MBM', locality: saved, notes: '',
    deliveryDate: order.deliveryDate, createdAt: ago(120), parentDeliveryId: null,
  }
  io.record.mockResolvedValueOnce({ ok: true, body: { openOrders: saved === null ? [] : [target] } })
  return target
}

it.each([alternateArea, replacementTown])('holds definite destination changes without an order even if the next sentence asks a question: %s', async reply => {
  const draft = response('openai')
  io.draft.mockResolvedValueOnce({ ...draft, body: { ...draft.body, reply } })
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ reason: 'open_order_change', replyText: null }))
  expect(io.send).not.toHaveBeenCalled()
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

it.each([
  { region: 'Mer Rouge', saved: null },
  { region: 'Phoenix', saved: 'Phoenix' },
  { region: 'Mer', saved: 'Phoenix' },
  { region: 'Mer Rouge', saved: 'Phoenix', verified: false },
])('requires an exact saved or verified planned destination before a change ($region, $saved, $verified)', async ({ region, saved, verified }) => {
  localityDraft(replacementTown, region, saved, verified)
  expect((await pass()).held).toBe(1)
  expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ reason: 'open_order_change' }))
  expect(io.send).not.toHaveBeenCalled()
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.markRead).not.toHaveBeenCalled()
})

it('can confirm a destination already saved on the matching order without a second write', async () => {
  localityDraft(alternateArea, 'The Vale', 'The Vale')
  expect((await pass()).sent).toBe(1)
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.send).toHaveBeenCalledTimes(1)
})

it.each(['saved', 'stale', 'other order', 'unavailable'])('checks the amended destination on the same order before sending (%s)', async status => {
  const target = localityDraft(replacementTown, 'Mer Rouge', 'Phoenix')
  io.amend.mockResolvedValueOnce({ ok: true, body: { success: true, changed: ['locality to Mer Rouge'] } })
  const row = { ...target, id: status === 'other order' ? 'other' : target.id, locality: status === 'stale' ? 'Phoenix' : 'Mer Rouge' }
  io.record.mockResolvedValueOnce({ ok: status !== 'unavailable', body: { openOrders: [row] } })
  const result = await pass()
  expect(io.amend).toHaveBeenCalledWith(expect.anything(), { id: 'lamp', contact1: '57000000', region: 'Mer Rouge' })
  expect(io.record).toHaveBeenCalledTimes(2)
  expect(io.amend.mock.invocationCallOrder[0]).toBeLessThan(io.record.mock.invocationCallOrder[1])
  expect(io.send).toHaveBeenCalledTimes(Number(status === 'saved'))
  if (status === 'saved') {
    expect(result.sent).toBe(1)
    expect(io.record.mock.invocationCallOrder[1]).toBeLessThan(io.send.mock.invocationCallOrder[0])
  } else {
    expect(result.held).toBe(1)
    expect(io.settle).toHaveBeenCalledWith(1, expect.objectContaining({ reason: 'order_amend_failed', replyText: null, deliveryId: 'lamp' }))
    expect(io.markRead).not.toHaveBeenCalled()
  }
})

it.each([
  'Should we deliver to Mer Rouge instead?', 'We can deliver to The Vale instead if you prefer.',
  'We’ll deliver to Mer Rouge instead if you confirm.', 'Delivery will be at 2 PM instead.',
  'We will deliver to Phoenix on Monday instead.', 'Yes, we deliver to The Vale.',
])('leaves ordinary options, time changes and questions alone: %s', async reply => {
  const draft = response('openai')
  io.draft.mockResolvedValueOnce({ ...draft, body: { ...draft.body, reply } })
  expect((await pass()).sent).toBe(1)
  expect(io.amend).not.toHaveBeenCalled()
  expect(io.send).toHaveBeenCalledTimes(1)
})

it.each(['default', 'changed', 'later option', 'ready', 'source'])('retains only an unchanged default for held quotes (%s)', async mode => {
  const draft = response('openai')
  const day = '2026-12-22'
  const order = { customerName: 'Example', contact1: '', contact2: '', region: '', productId: 'p1', productName: 'Lamp',
    qty: 2, amount: 950, notes: '', salesType: 'sale', deliveryDate: day, sourceDeliveryId: mode === 'source' ? 'id' : null }
  io.draft.mockResolvedValueOnce({ ...draft, body: { ...draft.body, salesScope: { kind: 'review', detail: 'Check the quote.' }, order, quoteDefaultDate: mode === 'changed' ? '2026-12-23' : day,
    deliveryOptions: mode === 'later option' ? ['2026-12-21', day] : [day], afterSales: false, readyToOrder: mode === 'ready' } })
  await pass()
  expect(io.settle.mock.calls[0][1].assist.quoteDefaultDate).toBe(mode === 'default' ? day : undefined)
  expect(io.send).not.toHaveBeenCalled()
})
