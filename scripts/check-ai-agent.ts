/**
 * Pinned behaviour of the AI Agent (lib/inbox-ai-agent).
 *
 * Run: pnpm exec tsx scripts/check-ai-agent.ts
 *
 * PARITY     compare byte-for-byte with the 11 Oct browser captures plus
 *            the customerId now sent by the composer (fetch stubbed, no sends).
 *            Check all three send routes against a stubbed sendLeadReply().
 * GATE       every hold reason the gate can produce, and the send cases.
 * QUEUE      the agent's candidates are the inbox's "needs reply · 24h" threads.
 * FOLLOW-UPS stepped-in / customer-replied measurement.
 * CONFIG     validateConfigPatch and the hold vocabulary.
 */

import { readFileSync } from 'node:fs'
import { assistBody, extensionBody, sendRequest, type AssistOrder, type AssistResponse } from '@/lib/inbox-ai-agent/client'
import { amendmentBody, describeAmendmentPlan, planAmendments, type OpenOrderRecord } from '@/lib/inbox-ai-agent/amendments'
import { assistContextChanged, assistUnreadable, decide, type GateInput } from '@/lib/inbox-ai-agent/gate'
import { queueThreads, selectCandidates, type Candidate } from '@/lib/inbox-ai-agent/candidates'
import { measure, type AuditLite } from '@/lib/inbox-ai-agent/followup-measure'
import {
  AI_AGENT_BUSINESSES, AI_FIRST_GRACE_MS, HOLD_LABELS, HOLD_REASONS, MAX_REPLY_CHARS, PRESENCE_WINDOW_MS, REPLY_WINDOW_MS,
  defaultConfig, validateConfigPatch, capRemaining, type ActionRow, type AgentConfig, type AiLiveMap, type BusinessCode, type HoldReason, type OrderPlan,
} from '@/lib/inbox-ai-agent/contract'
import { aiFirst, anyLive, type AiFirstInput } from '@/lib/inbox-ai-agent/ai-first'
import { awaitProbe, holdKey, isProviderHold, mayRetry, newProviderState, retryableHolds, servedByMainModel, takeProbe } from '@/lib/inbox-ai-agent/provider-retry'
import { isAiMessage } from '@/hooks/use-ai-agent-inbox'
import { sendLeadReply, type AssistTurn } from '@/lib/inbox/lead-actions'
import type { UnifiedThread } from '@/lib/inbox/unified'
import type { ReplyAudit } from '@/lib/inbox/reply-audit'

let failures = 0
let passes = 0
const check = (name: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) { passes++; return console.log(`  ok   ${name}`) }
  failures++
  console.log(`  FAIL ${name}\n       expected ${e}\n       actual   ${a}`)
}

const MBM = AI_AGENT_BUSINESSES.find((b) => b.code === 'MBM')!
const DBM = AI_AGENT_BUSINESSES.find((b) => b.code === 'DBM')!

async function main() {

const thread = (over: Partial<UnifiedThread> = {}): UnifiedThread => ({
  key: 'messenger:308584892331429:29044940628479077', channel: 'messenger', nativeId: 't_1', name: 'Ravi Ramkissoon', snippet: '',
  updatedAt: '2026-10-11T16:53:00.000Z', unreadCount: 0, outsideWindow: false, source: 'Made By Moris', pageId: MBM.pageId,
  recipientId: '29044940628479077', adId: '120250189514410621', adName: 'MBM - 500G Waterproof Sealer - 2', product: '500G Waterproof Sealer',
  productId: null, productCategory: null, productSource: 'ad', campaignId: null, campaignName: null, campaignActive: false, messageCount: 8, stage: 'active',
  ...over,
} as UnifiedThread)

// ---- PARITY -------------------------------------------------------------------------

console.log('\nPARITY - request bodies byte-equal to the current composer payloads')
type Fixture = { body: Record<string, unknown> }
const fixtures = JSON.parse(readFileSync('lib/inbox-ai-agent/fixtures/composer-requests.json', 'utf8')) as { assist: Fixture; send: Fixture; extension: Fixture }
{
  // The capture predates customerId. Use the recipient in the corresponding
  // send capture, in runAssist's field order, independently of assistBody.
  const { business, attachmentsReviewed, ...captured } = fixtures.assist.body
  const f: Fixture['body'] = { ...captured, customerId: fixtures.send.body.recipientId, business, attachmentsReviewed }
  const t = thread({ name: f.customerName as string, source: f.pageName as string, pageId: f.pageId as string, product: f.productHint as string, adName: f.adName as string, adId: f.adId as string })
  check('ai-assist (Messenger, Draft with AI)', JSON.stringify(assistBody(t, f.messages as AssistTurn[], f.business as string, true)), JSON.stringify(f))
  // The composer waives unreadable media; the agent never does. That one flag is the only permitted difference.
  const waived = assistBody(t, f.messages as AssistTurn[], 'MBM', false)
  check('ai-assist: attachmentsReviewed is the only field the agent sets differently', { ...waived, attachmentsReviewed: true }, f)
  // leads-channel.tsx runAssist(), WhatsApp branch, key for key.
  const wa = thread({ channel: 'whatsapp', key: `whatsapp:${MBM.phoneNumberId}:23057381465`, nativeId: '23057381465', recipientId: '23057381465', phoneNumberId: MBM.phoneNumberId, canSend: true, pageId: null, name: 'Ravi', source: 'Made By Moris · +230 5000 0000' })
  check('ai-assist (WhatsApp) matches the composer\'s WhatsApp body', JSON.stringify(assistBody(wa, [], 'MBM', true)),
    JSON.stringify({ channel: 'whatsapp', phoneNumberId: MBM.phoneNumberId, waId: '23057381465', customerName: 'Ravi', pageName: 'Made By Moris · +230 5000 0000', productHint: '500G Waterproof Sealer', adName: 'MBM - 500G Waterproof Sealer - 2', adId: '120250189514410621', customerId: wa.recipientId, business: 'MBM', attachmentsReviewed: true }))
  check('ai-assist (WhatsApp): a wa id as the profile name is not a customer name', (assistBody(thread({ channel: 'whatsapp', recipientId: '23057381465', phoneNumberId: MBM.phoneNumberId, name: '23057381465' }), [], null, true) as { customerName: string }).customerName, '')
  check('ai-assist (Messenger): "Facebook user" is not a customer name', (assistBody(thread({ name: 'Facebook user' }), [], null, true) as { customerName: string }).customerName, '')
}
{
  const f = fixtures.send.body
  const t = thread({ recipientId: f.recipientId as string, pageId: f.pageId as string })
  const ours = sendRequest(t, f.text as string, f.audit as ReplyAudit)
  check('send (Messenger) path', 'path' in ours ? ours.path : ours, '/api/inbox/send')
  check('send (Messenger) body', 'body' in ours ? JSON.stringify(ours.body) : ours, JSON.stringify(f))
}
{
  const f = fixtures.extension.body
  const plan: OrderPlan = { customerName: f.customerName as string, contact1: f.contact1 as string, contact2: f.contact2 as string, region: f.region as string, productId: 'f5b6368a-ba54-4843-a18e-2d491a8c19fc', products: f.products as string, qty: f.qty as number, amount: f.amount as number, deliveryDate: f.deliveryDate as string, notes: f.notes as string, pageCode: f.pageCode as BusinessCode, adId: f.adId as string }
  check('extension (Create order) body', JSON.stringify(extensionBody(plan, { adId: plan.adId })), JSON.stringify(f))
  check('extension: no ad id -> adId left out', 'adId' in JSON.parse(JSON.stringify(extensionBody(plan, { adId: null }))), false)
  const scope = { waId: '23050000000', phoneNumberId: MBM.phoneNumberId, contextVersion: 7, since: 1797577000000 }
  check('extension: new WhatsApp order carries scope, not coordinates', extensionBody(plan, { adId: null }, scope).whatsappOrderContext, scope)
  check('extension: add-ons keep the existing order flow', extensionBody({ ...plan, parentDeliveryId: 'existing' }, { adId: null }, scope).whatsappOrderContext, undefined)
}

console.log('\nPARITY - sendRequest() against lead-actions.ts sendLeadReply() under a stubbed fetch')
const audit = fixtures.send.body.audit as ReplyAudit
const sendCases: [string, UnifiedThread][] = [
  ['messenger', thread()],
  ['whatsapp', thread({ channel: 'whatsapp', key: `whatsapp:${MBM.phoneNumberId}:23057381465`, nativeId: '23057381465', recipientId: '23057381465', phoneNumberId: MBM.phoneNumberId, canSend: true, pageId: null })],
  ['comment', thread({ channel: 'comment', key: 'comment:9001_1', nativeId: '9001_1', recipientId: '9001_1', adId: null, adName: null, productSource: 'comment' })],
]
const realFetch = globalThis.fetch
for (const [label, t] of sendCases) {
  const captured: { url: string; body: string }[] = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    captured.push({ url: String(url), body: String(init?.body) })
    return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  await sendLeadReply(t, 'Hello from the parity check', null, audit)
  globalThis.fetch = realFetch
  const ours = sendRequest(t, 'Hello from the parity check', audit)
  check(`${label}: same route`, 'path' in ours ? ours.path : ours, captured[0]?.url)
  check(`${label}: same body`, 'body' in ours ? JSON.stringify(ours.body) : ours, captured[0]?.body)
}
check('whatsapp with canSend unknown is refused before any request', sendRequest(thread({ channel: 'whatsapp', recipientId: '23057381465', phoneNumberId: MBM.phoneNumberId }), 'x', audit), { error: 'Sending availability is not confirmed. Refresh this conversation before replying.' })
check('comment without a Page is refused', sendRequest(thread({ channel: 'comment', recipientId: '9001_1', pageId: null }), 'x', audit), { error: 'This comment has no Page attached.' })
check('empty text is refused', sendRequest(thread(), '   ', audit), { error: 'Message is empty' })

// ---- GATE ---------------------------------------------------------------------------

console.log('\nGATE - holds')
const CONFIRMATION = '2 x 500G Waterproof Sealer - Rs 575\n🎉 Order Confirmation 🎉\nYour order has been confirmed!\n\n📦 Delivery Date:\n✔️ Delivery is scheduled on Tuesday 13 October 2026\n\n💳 Payment Options:\n-On Delivery: Cash / MCB Juice\n-Before Delivery: MCB Juice / Bank Transfer\n\n📌 Delivery Free\n\n⏰ Delivery Time:\nOur rider will call to confirm the delivery time and location.\nTime depends on the rider’s route for the day.\n\nThank you for ordering with us!'
const ANSWER = 'Yes, delivery is free anywhere in Mauritius. Would you like to order?'
const order: AssistOrder = { customerName: 'Ravi Ramkissoon', contact1: '57381465', contact2: '', region: 'Saint Pierre', productId: 'f5b6368a-ba54-4843-a18e-2d491a8c19fc', productName: '500G Waterproof Sealer', qty: 2, amount: 575, notes: '', deliveryDate: '2026-10-13', salesType: 'sale', sourceDeliveryId: null }
const assist = (over: Partial<AssistResponse> = {}): AssistResponse => ({ success: true, reply: ANSWER, readyToOrder: false, missing: [], afterSales: false, unmatched: null, notice: null, intent: 'question', ...over })
const confirming = (over: Partial<AssistOrder> = {}, more: Partial<AssistResponse> = {}): AssistResponse => assist({ reply: CONFIRMATION, readyToOrder: true, intent: 'order', order: { ...order, ...over }, ...more })
const input = (over: Partial<GateInput> = {}): GateInput => ({
  channel: 'messenger', business: 'MBM', ordersEnabled: true, assist: assist(),
  thread: { outsideWindow: false, canSend: true, adId: '120250189514410621' }, openOrders: 0, previousOutbound: null, today: '2026-10-11', ...over,
})
const seen = new Set<HoldReason>()
const hold = (name: string, i: GateInput, reason: HoldReason, detail?: string | null) => {
  const v = decide(i)
  if (v.kind === 'hold') seen.add(v.reason)
  check(name, v.kind === 'hold' ? (detail === undefined ? v.reason : [v.reason, v.detail]) : v, detail === undefined ? reason : [reason, detail])
}
const sends = (name: string, i: GateInput, expected: { reply?: string; order: OrderPlan | null }) => {
  const v = decide(i)
  check(name, v.kind === 'send' ? { reply: v.reply, order: v.order } : v, { reply: expected.reply ?? i.assist.reply, order: expected.order })
}

hold('route refused the thread by code: attachment unread', input({ assist: { success: false, code: 'ATTACHMENT_UNREAD', error: 'A voice note could not be opened by the AI.' } }), 'attachment_unread', 'A voice note could not be opened by the AI.')
hold('route refused the thread by words: "cannot be read by the AI"', input({ assist: { success: false, error: 'This photo cannot be read by the AI.' } }), 'attachment_unread')
hold('route refused WhatsApp context: CONTEXT_INCOMPLETE', input({ channel: 'whatsapp', assist: { success: false, code: 'CONTEXT_INCOMPLETE', error: 'Conversation history incomplete.' } }), 'attachment_unread')
hold('route failed: no draft', input({ assist: { success: false, error: 'Failed to analyse conversation.' } }), 'no_draft', 'Failed to analyse conversation.')
hold('route failed without words: no draft', input({ assist: { success: false } }), 'no_draft', 'The draft route answered without a reply.')
hold('empty reply: no draft', input({ assist: assist({ reply: '   ' }) }), 'no_draft', 'Empty draft.')
hold('a notice nobody can act on: no draft', input({ assist: assist({ notice: 'Stock data unavailable right now.' }) }), 'no_draft', 'Stock data unavailable right now.')
hold('notice: product has no selling price', input({ assist: assist({ notice: 'Sun Protection Sleeve has no selling price set - price not stated.' }) }), 'unpriced')
hold('notice: PRICE NOT SET wording', input({ assist: assist({ notice: 'PRICE NOT SET for Baking mat' }) }), 'unpriced')
hold('notice: drafted by the standby model', input({ assist: assist({ notice: 'Drafted by the standby model (gateway) - check wording.' }) }), 'standby_model')
hold('notice: Gemini fallback', input({ assist: assist({ notice: 'Gemini answered this one.' }) }), 'standby_model')
hold('specification question the file cannot answer', input({ assist: assist({ specGap: { kind: 'size' } }) }), 'spec_question')
hold('product unmatched', input({ assist: assist({ unmatched: { product: 'Mirrors', locality: null } }) }), 'product_unmatched', '"Mirrors" matched no catalogue product')
hold('locality unmatched', input({ assist: assist({ unmatched: { product: null, locality: 'Tribecca' } }) }), 'locality_unmatched', '"Tribecca" matched no locality')
hold('pin conflict is held for a person', input({ channel: 'whatsapp', assist: confirming({}, { deliveryPinCheck: { state: 'review', detail: 'Check the pin and delivery area.' } }) }), 'locality_unmatched', 'Check the pin and delivery area.')
hold('a pin without a named locality cannot confirm, even from a ready draft', input({ channel: 'whatsapp', assist: confirming({}, { deliveryPinCheck: { state: 'needs_locality' } }) }), 'confirmation_incomplete')
sends('pin-only clarification can send without creating an order', input({ channel: 'whatsapp', assist: assist({ reply: 'Which village or neighbourhood should we deliver to?', deliveryPinCheck: { state: 'needs_locality' } }) }), { order: null })
hold('product beats locality when both are unmatched', input({ assist: assist({ unmatched: { product: 'Mirrors', locality: 'Tribecca' } }) }), 'product_unmatched')
hold('after-sales flagged by the route', input({ assist: assist({ afterSales: true }) }), 'complaint_or_after_sales', null)
hold('complaint intent', input({ assist: assist({ intent: 'complaint' }) }), 'complaint_or_after_sales')
hold('exchange prefilled by the route', input({ assist: confirming({ salesType: 'exchange' }) }), 'complaint_or_after_sales', 'exchange prefilled')
hold('trade-in prefilled by the route', input({ assist: confirming({ salesType: 'trade_in' }) }), 'complaint_or_after_sales', 'trade_in prefilled')
hold('exchange template in the reply text', input({ assist: assist({ reply: '🎉 Exchange Confirmation 🎉\nExchange Date: Monday' }) }), 'complaint_or_after_sales')
hold('WhatsApp number not confirmed able to send', input({ channel: 'whatsapp', thread: { outsideWindow: false, canSend: undefined, adId: null } }), 'send_unavailable')
hold('WhatsApp number read-only', input({ channel: 'whatsapp', thread: { outsideWindow: false, canSend: false, adId: null } }), 'send_unavailable')
hold('Messenger 24h window closed', input({ thread: { outsideWindow: true, canSend: true, adId: null } }), 'window_closed', 'Only a human may send under the human-agent tag.')
hold('reply over the length limit', input({ assist: assist({ reply: 'x'.repeat(MAX_REPLY_CHARS + 1) }) }), 'reply_rejected', `${MAX_REPLY_CHARS + 1} characters`)
hold('unfilled [placeholder]', input({ assist: assist({ reply: 'Hello [name], delivery is free.' }) }), 'reply_rejected', 'unfilled placeholder in the draft')
hold('unfilled {{placeholder}}', input({ assist: assist({ reply: 'Delivery on {{date}}.' }) }), 'reply_rejected', 'unfilled placeholder in the draft')
hold('identical to our previous message', input({ previousOutbound: 'Yes,  delivery is FREE anywhere in Mauritius. Would you like to order?' }), 'reply_rejected', 'identical to our previous message on this thread')
hold('confirmation with orders switched off', input({ ordersEnabled: false, assist: confirming() }), 'orders_off', null)
hold('confirmation the route does not call ready', input({ assist: confirming({}, { readyToOrder: false, missing: ['phone'] }) }), 'confirmation_incomplete', 'phone missing')
hold('confirmation with no order at all', input({ assist: assist({ reply: CONFIRMATION, readyToOrder: true }) }), 'confirmation_incomplete', 'the draft is not ready to order')
  hold('confirmation: phone is neither a mobile nor a fixed line', input({ assist: confirming({ contact1: '1234567' }) }), 'confirmation_incomplete', 'phone missing')
  hold('confirmation: a foreign number is not a contact', input({ assist: confirming({ contact1: '+91 97591 23456' }) }), 'confirmation_incomplete', 'phone missing')
hold('confirmation: no locality', input({ assist: confirming({ region: ' ' }) }), 'confirmation_incomplete', 'locality missing')
hold('confirmation: delivery date in the past', input({ assist: confirming({ deliveryDate: '2026-10-10' }) }), 'confirmation_incomplete', 'delivery date missing')
hold('confirmation: delivery date malformed', input({ assist: confirming({ deliveryDate: '13/10/2026' }) }), 'confirmation_incomplete', 'delivery date missing')
hold('confirmation: Rs 0', input({ assist: confirming({ amount: 0 }) }), 'confirmation_incomplete', 'amount missing')
hold('confirmation: quantity 0', input({ assist: confirming({ qty: 0 }) }), 'confirmation_incomplete', 'quantity missing')
hold('confirmation: no catalogue product', input({ assist: confirming({ productId: null }) }), 'confirmation_incomplete', 'product missing')
hold('confirmation: several gaps listed together', input({ assist: confirming({ contact1: '', region: '', amount: 0 }) }), 'confirmation_incomplete', 'phone, locality, amount missing')
hold('confirmation while an open order is live on the number', input({ openOrders: 1, assist: confirming() }), 'open_order_change', '1 open order on this number - additions and changes stay with the team')
hold('confirmation while two open orders are live', input({ openOrders: 2, assist: confirming() }), 'open_order_change', '2 open orders on this number - additions and changes stay with the team')
hold('after-sales wins over an unmatched product', input({ assist: assist({ afterSales: true, unmatched: { product: 'Mirrors', locality: null } }) }), 'product_unmatched')
hold('unreadable attachment wins over everything', input({ assist: { success: false, code: 'ATTACHMENT_UNREAD', error: 'x', reply: CONFIRMATION } }), 'attachment_unread')

console.log('\nGATE - sends')
const plan: OrderPlan = { customerName: 'Ravi Ramkissoon', contact1: '57381465', contact2: '', region: 'Saint Pierre', productId: 'f5b6368a-ba54-4843-a18e-2d491a8c19fc', products: '500G Waterproof Sealer', qty: 2, amount: 575, deliveryDate: '2026-10-13', notes: '', pageCode: 'MBM', adId: '120250189514410621' }
sends('plain answer on Messenger', input(), { order: null })
sends('plain answer on WhatsApp with a confirmed number', input({ channel: 'whatsapp' }), { order: null })
sends('plain answer on a comment', input({ channel: 'comment' }), { order: null })
sends('WhatsApp ignores outsideWindow (the route decides)', input({ channel: 'whatsapp', thread: { outsideWindow: true, canSend: true, adId: null } }), { order: null })
sends('comment ignores outsideWindow', input({ channel: 'comment', thread: { outsideWindow: true, adId: null } }), { order: null })
sends('reply exactly at the length limit', input({ assist: assist({ reply: 'y'.repeat(MAX_REPLY_CHARS) }) }), { order: null })
sends('a different previous message does not block', input({ previousOutbound: 'Hello, which product are you interested in please?' }), { order: null })
sends('reply is trimmed', input({ assist: assist({ reply: `  ${ANSWER}\n` }) }), { reply: ANSWER, order: null })
hold('any bracketed token is held, even a short one (the model never needs brackets)', input({ assist: assist({ reply: 'Rs 475 for the set[1]' }) }), 'reply_rejected')
sends('parentheses are fine', input({ assist: assist({ reply: 'Rs 475 for the set (3 pairs).' }) }), { order: null })
sends('complete confirmation -> order plan for the business and ad', input({ assist: confirming() }), { order: plan })
sends('confirmation on DBM carries pageCode DBM', input({ business: 'DBM', assist: confirming() }), { order: { ...plan, pageCode: 'DBM' } })
sends('confirmation without an ad -> adId null', input({ thread: { outsideWindow: false, canSend: true, adId: null }, assist: confirming() }), { order: { ...plan, adId: null } })
sends('confirmation today', input({ assist: confirming({ deliveryDate: '2026-10-11' }) }), { order: { ...plan, deliveryDate: '2026-10-11' } })
  sends('phone with spaces still counts as 8 digits', input({ assist: confirming({ contact1: '5738 1465' }) }), { order: { ...plan, contact1: '5738 1465' } })
  sends('a fixed line is a contact number (Geraldine, 12 Oct: 6868850 Floreal)', input({ assist: confirming({ contact1: '6868850' }) }), { order: { ...plan, contact1: '6868850' } })
  sends('a fixed line with the +230 prefix', input({ assist: confirming({ contact1: '+230 686 8850' }) }), { order: { ...plan, contact1: '+230 686 8850' } })
sends('contact2 and notes ride along untouched', input({ assist: confirming({ contact2: '59990000', notes: 'Colour: black' }) }), { order: { ...plan, contact2: '59990000', notes: 'Colour: black' } })
sends('open orders are only consulted for confirmations', input({ openOrders: 3 }), { order: null })
sends('orders off only matters for confirmations', input({ ordersEnabled: false }), { order: null })
sends('short confirmation wording ("Confirmed ... Rs ... delivery") also needs the order', input({ assist: confirming({}, { reply: 'Confirmed: 2 x 500G Waterproof Sealer - Rs 575, delivery Tuesday 13 October 2026.' }) }), { order: plan })
check('the short confirmation wording without an order is held', decide(input({ assist: assist({ reply: 'Confirmed: 2 x 500G Waterproof Sealer - Rs 575, delivery Tuesday 13 October 2026.' }) })).kind, 'hold')
check('a price + day that ASKS for the number is a plain answer, not a confirmation', decide(input({ assist: assist({ reply: 'Rs 475, delivered Wednesday. Contact number please to confirm your order?' }) })).kind, 'send')

console.log('\nGATE - context changed mid-draft is a skip, not a verdict')
check('CONTEXT_CHANGED code', assistContextChanged({ success: false, code: 'CONTEXT_CHANGED' }), true)
check('"conversation changed" words (WhatsAppDraftBlocked carries no code)', assistContextChanged({ success: false, error: 'A new message changed this conversation while drafting.' }), true)
check('a success is never "changed"', assistContextChanged({ success: true, code: 'CONTEXT_CHANGED' }), false)
check('other failures are not "changed"', assistContextChanged({ success: false, error: 'Failed to analyse conversation.' }), false)
check('assistUnreadable: false on success', assistUnreadable({ success: true }), false)

const runtimeOnly: HoldReason[] = ['agent_has_it', 'order_create_failed', 'order_amend_failed', 'paused_by_agent', 'sales_offer_unverified']
check('every gate reason is reachable in the fixtures above', HOLD_REASONS.filter((r) => !runtimeOnly.includes(r) && !seen.has(r)), [])
check('every hold reason has a label for the team', HOLD_REASONS.filter((r) => !HOLD_LABELS[r]), [])

// ---- OPEN ORDER AMENDMENTS (the panel's rules without a hand) ----------------------------
// Joelle Vencatasamy, 11 Oct 18:07: confirmed at 17:59 (1 set, Tyack, Tue 13), then "2 black
// and 1 grey". The agent sent "Noted ... 2 Black and 1 Grey" and the order's notes stayed empty.
{
  const joelleOrder: OpenOrderRecord = {
    id: '6f1b2c3d-0000-4000-8000-000000000001', products: 'Sun Protection Sleeve', qty: 1, amount: 475, deliveryDate: '2026-10-13',
    createdAt: '2026-10-11T17:59:59Z', locality: 'Tyack', notes: null, business: 'MBM', parentDeliveryId: null,
  }
  const joelleAi: AssistOrder = {
    customerName: 'Joelle Vencatasamy', contact1: '54216281', contact2: '', region: 'Tyack', productId: 'c15ff04e-6af8-48e4-a7cd-0c8e465added',
    productName: 'Sun Protection Sleeve', qty: 1, amount: 475, notes: 'Colours: 2 Black, 1 Grey', deliveryDate: '2026-10-13', salesType: 'sale', sourceDeliveryId: null,
  }
  const joelleReply = "Noted, Joelle! We'll pack 2 Black and 1 Grey sun protection sleeves for you. See you on Tuesday 13 October in Tyack!"
  const regions = ['Tyack', 'Rose Hill', 'Ebene']
  const plan = planAmendments({ openOrders: [joelleOrder], order: joelleAi, reply: joelleReply, business: 'MBM', today: '2026-10-11', regions })
  check('Joelle: the open order is the one this reply is about', plan.target?.id, joelleOrder.id)
  check('Joelle: the colours the reply states are written to the order', plan.apply.map((a) => [a.field, a.value]), [['notes', 'Colours: 2 Black, 1 Grey']])
  check('Joelle: nothing else moves (one set, same day, same place)', plan.unstated, [])
  check('Joelle: the amendment body is the panel\'s, key for key', amendmentBody(plan.target!, joelleAi.contact1, plan.apply), { id: joelleOrder.id, contact1: '54216281', notes: 'Colours: 2 Black, 1 Grey' })
  check('Joelle: the feed line', describeAmendmentPlan(plan, true), 'Order updated: notes (none) to Colours: 2 Black, 1 Grey')

  // The model's default day drifted from the order's day and the reply says nothing about a day:
  // the panel would show it unticked; the agent leaves it alone and says so.
  const drifted = planAmendments({ openOrders: [joelleOrder], order: { ...joelleAi, deliveryDate: '2026-10-12' }, reply: "Noted, Joelle! We'll pack 2 Black and 1 Grey sun protection sleeves for you.", business: 'MBM', today: '2026-10-11', regions })
  check('a day the reply does not state is not applied', drifted.apply.map((a) => a.field), ['notes'])
  check('...and is reported, not hidden', drifted.unstated.map((a) => a.field), ['deliveryDate'])
  check('...on the feed line', describeAmendmentPlan(drifted, false), 'Would update the order: notes (none) to Colours: 2 Black, 1 Grey · Left as is (the reply does not state it): delivery date 2026-10-13 to 2026-10-12')

  // A day the reply DOES promise moves the order (and its add-ons, server side), as the panel does.
  const moved = planAmendments({ openOrders: [joelleOrder], order: { ...joelleAi, notes: '', deliveryDate: '2026-10-14' }, reply: 'No problem, Joelle - we will deliver on Wednesday 14 October instead.', business: 'MBM', today: '2026-10-11', regions })
  check('a day the reply promises is applied', moved.apply.map((a) => [a.field, a.value]), [['deliveryDate', '2026-10-14']])

  // Notes already on the order are merged, never overwritten.
  const merged = planAmendments({ openOrders: [{ ...joelleOrder, notes: 'Call before 4pm' }], order: joelleAi, reply: joelleReply, business: 'MBM', today: '2026-10-11', regions })
  check('a rider instruction already on the order survives the colour note', merged.apply.map((a) => a.value), ['Call before 4pm | Colours: 2 Black, 1 Grey'])

  check('nothing to change -> no plan', planAmendments({ openOrders: [{ ...joelleOrder, notes: 'Colours: 2 Black, 1 Grey' }], order: joelleAi, reply: joelleReply, business: 'MBM', today: '2026-10-11', regions }).apply, [])
  check('an order weeks past its day is not the one this chat changes', planAmendments({ openOrders: [{ ...joelleOrder, deliveryDate: '2026-08-31' }], order: joelleAi, reply: joelleReply, business: 'MBM', today: '2026-10-11', regions }).target, null)
  check('the other business\'s order is not this chat\'s', planAmendments({ openOrders: [{ ...joelleOrder, products: 'Spatula Tongs', business: 'DBM' }], order: joelleAi, reply: joelleReply, business: 'MBM', today: '2026-10-11', regions }).target, null)
  check('two live root orders and no product match -> no single target', planAmendments({ openOrders: [{ ...joelleOrder, products: 'Spatula Tongs' }, { ...joelleOrder, id: '6f1b2c3d-0000-4000-8000-000000000002', products: 'Baking Mat' }], order: { ...joelleAi, productId: null, productName: '' }, reply: joelleReply, business: 'MBM', today: '2026-10-11', regions }).target, null)
  // A DIFFERENT product while one order is live is a second item riding with it: its quantity and
  // name are not written onto the open row (the add-on path), only a stated day or address would be.
  const secondItem = planAmendments({ openOrders: [joelleOrder], order: { ...joelleAi, productId: 'p2', productName: 'Baking Mat', qty: 2, notes: '' }, reply: 'Sure! 2 x Baking Mat added to your delivery on Tuesday.', business: 'MBM', today: '2026-10-11', regions })
  check('a second item does not rewrite the open row\'s quantity or product', secondItem.apply.concat(secondItem.unstated).map((a) => a.field), [])

  // Gina Sonoo, 11 Oct 19:42: confirmed at 19:39 (1 set, Morcellement St Andre, Tue 13), then
  // "Ph after 2 pm as busy wt exams." The agent replied "Noted Gina! We'll make sure the rider
  // calls after 2pm for delivery since you're busy with exams" and LEFT THE NOTE UNWRITTEN:
  // a free-text note had to appear verbatim. The rider would never have known.
  const ginaOrder: OpenOrderRecord = { ...joelleOrder, id: '6f1b2c3d-0000-4000-8000-000000000003', locality: 'Morcellement St Andre', createdAt: '2026-10-11T19:39:18Z' }
  const ginaAi: AssistOrder = { ...joelleAi, customerName: 'Gina Sonoo', contact1: '59140501', region: 'Morcellement St Andre', notes: 'Rider to call after 2pm as customer is busy with exams.' }
  const ginaReply = "Noted Gina! We'll make sure the rider calls after 2pm for delivery since you're busy with exams. If you have any other instructions, just let us know. Good luck with your exams!"
  // Her thread as the agent reads it: the confirmation at 19:39 created the order, her instruction came at 19:40.
  const ginaThread = (last: string) => [
    { fromBusiness: false, text: 'Morcellement St Andre', createdAt: '2026-10-11T19:39:11Z' },
    { fromBusiness: true, text: '1 x Sun Protection Sleeve - Set of 3 - Rs 475 ...', createdAt: '2026-10-11T19:39:18Z' },
    { fromBusiness: false, text: last, createdAt: '2026-10-11T19:40:25Z' },
  ]
  const gina = planAmendments({ openOrders: [ginaOrder], order: ginaAi, reply: ginaReply, business: 'MBM', today: '2026-10-11', regions, customerMessages: ginaThread('Ph after 2 pm as busy wt exams.') })
  check('Gina: the rider instruction the reply acknowledges is written to the order', gina.apply.map((a) => [a.field, a.value]), [['notes', 'Rider to call after 2pm as customer is busy with exams.']])
  check('Gina: the feed line', describeAmendmentPlan(gina, true), 'Order updated: notes (none) to Rider to call after 2pm as customer is busy with exams.')
  // Her own words are enough when the reply only says "Noted" - the note records what SHE asked.
  const ginaNoted = planAmendments({ openOrders: [ginaOrder], order: ginaAi, reply: 'Noted Gina, thank you!', business: 'MBM', today: '2026-10-11', regions, customerMessages: ginaThread('Ph after 2 pm as busy wt exams.') })
  check('Gina: her own words state the note when the reply only says Noted', ginaNoted.apply.map((a) => a.field), ['notes'])
  // A note neither side said (the model carrying an old guess) stays off the order.
  const ginaGuess = planAmendments({ openOrders: [ginaOrder], order: ginaAi, reply: 'Yes Gina, your order is confirmed for Tuesday.', business: 'MBM', today: '2026-10-11', regions, customerMessages: ginaThread('ok thanks') })
  check('Gina: a note the reply and the customer do not state is left as is', [ginaGuess.apply, ginaGuess.unstated.map((a) => a.field)], [[], ['notes']])
  // Words from BEFORE the order existed were the confirmation's to save; they do not re-state a note now.
  const ginaEarlier = planAmendments({ openOrders: [ginaOrder], order: ginaAi, reply: 'Yes Gina, your order is confirmed for Tuesday.', business: 'MBM', today: '2026-10-11', regions,
    customerMessages: [{ fromBusiness: false, text: 'Ph after 2 pm as busy wt exams.', createdAt: '2026-10-11T19:30:00Z' }, ...ginaThread('ok thanks')] })
  check('Gina: her words from before the order was created do not count', ginaEarlier.apply, [])
}

// ---- QUEUE --------------------------------------------------------------------------

console.log('\nQUEUE - candidates are the inbox\'s own needs-reply threads')
// The inbox also checks wall-clock freshness. Keep every age relative to the same run.
const now = Date.now()
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
const messengerRow = (over: Record<string, unknown> = {}) => ({ id: 't_a', updatedTime: ago(30), snippet: 'Need 2 box please', customer: { id: 'psid_a', name: 'Ravi' }, pageId: MBM.pageId, pageName: 'Made By Moris', lastFromCustomer: true, messageCount: 3, product: '500G Waterproof Sealer', ...over })
const payloads = (over: Partial<Parameters<typeof queueThreads>[0]> = {}) => ({ messenger: { conversations: [] }, whatsapp: { contacts: [] }, comments: { comments: [] }, marks: { marks: [] }, stars: { stars: {} }, ...over })
const keys = (list: Candidate[]) => list.map((c) => c.key)

check('customer waiting 30 min on our Page -> candidate, keyed like the inbox', keys(queueThreads(payloads({ messenger: { conversations: [messengerRow()] } }), now)), [`messenger:${MBM.pageId}:psid_a`])
check('business of a Messenger thread = its Page', queueThreads(payloads({ messenger: { conversations: [messengerRow()] } }), now)[0]?.business.code, 'MBM')
check('we spoke last -> not a candidate', keys(queueThreads(payloads({ messenger: { conversations: [messengerRow({ lastFromCustomer: false })] } }), now)), [])
check('customer waiting 25h -> outside the queue window', keys(queueThreads(payloads({ messenger: { conversations: [messengerRow({ updatedTime: ago(25 * 60) })] } }), now)), [])
check('customer waiting 23h -> still in', keys(queueThreads(payloads({ messenger: { conversations: [messengerRow({ updatedTime: ago(23 * 60) })] } }), now)).length, 1)
check('a Page that is not ours -> dropped', keys(queueThreads(payloads({ messenger: { conversations: [messengerRow({ pageId: '999' })] } }), now)), [])
check('a done (Business Suite) thread -> not a candidate', keys(queueThreads(payloads({ messenger: { conversations: [messengerRow({ doneAt: ago(5) })] } }), now)), [])
check('a thread marked replied in the inbox -> not a candidate', keys(queueThreads(payloads({ messenger: { conversations: [messengerRow()] }, marks: { marks: [{ key: `messenger:${MBM.pageId}:psid_a`, state: 'replied', at: ago(1), updatedAt: ago(1), threadUpdatedAt: ago(30) }] } }), now)), [])
check('WhatsApp on our number -> candidate under the WhatsApp key', keys(queueThreads(payloads({ whatsapp: { contacts: [{ waId: '23057381465', phoneNumberId: MBM.phoneNumberId, lastMessageAt: ago(10), lastFromCustomer: true, messageCount: 2, profileName: 'Ravi', canSend: true }] } }), now)), [`whatsapp:${MBM.phoneNumberId}:23057381465`])
check('WhatsApp on a number that is not ours -> dropped', keys(queueThreads(payloads({ whatsapp: { contacts: [{ waId: '23057381465', phoneNumberId: '1', lastMessageAt: ago(10), lastFromCustomer: true, messageCount: 2 }] } }), now)), [])
check('comment needing a reply on our Page -> candidate', keys(queueThreads(payloads({ comments: { comments: [{ id: '9001_1', message: 'Price?', from: { name: 'Zee' }, createdTime: ago(5), pageId: DBM.pageId, pageName: 'Destockage By Moris', needsReply: true, replies: [] }] } }), now)), ['comment:9001_1'])
check('comment business = its Page (DBM)', queueThreads(payloads({ comments: { comments: [{ id: '9001_1', message: 'Price?', createdTime: ago(5), pageId: DBM.pageId, needsReply: true, replies: [] }] } }), now)[0]?.business.code, 'DBM')
check('our own comment -> dropped', keys(queueThreads(payloads({ comments: { comments: [{ id: '9001_2', message: 'Thanks!', createdTime: ago(5), pageId: DBM.pageId, needsReply: true, fromPage: true, replies: [] }] } }), now)), [])
check('hidden comment -> dropped', keys(queueThreads(payloads({ comments: { comments: [{ id: '9001_3', message: 'spam', createdTime: ago(5), pageId: DBM.pageId, needsReply: true, hidden: true, replies: [] }] } }), now)), [])
check('newest customer message first', keys(queueThreads(payloads({ messenger: { conversations: [messengerRow({ id: 't_old', customer: { id: 'p_old' }, updatedTime: ago(120) }), messengerRow({ id: 't_new', customer: { id: 'p_new' }, updatedTime: ago(2) })] } }), now)), [`messenger:${MBM.pageId}:p_new`, `messenger:${MBM.pageId}:p_old`])
check('queue window constant is the inbox\'s 24h', REPLY_WINDOW_MS, 24 * 60 * 60_000)

console.log('\nQUEUE - selection per pass')
const cand = (key: string, over: Partial<UnifiedThread> = {}, business = MBM): Candidate => ({ key, business, thread: thread({ key, ...over }) })
const live: AgentConfig = { ...defaultConfig('MBM'), mode: 'live' }
const configs = (mbm: Partial<AgentConfig> = {}, dbm: Partial<AgentConfig> = {}): Record<BusinessCode, AgentConfig> => ({ MBM: { ...live, ...mbm }, DBM: { ...defaultConfig('DBM'), ...dbm } })
const select = (candidates: Candidate[], over: Partial<Parameters<typeof selectCandidates>[0]> = {}) => selectCandidates({ candidates, configs: configs(), pausedKeys: new Set(), presence: new Map(), decided: new Set(), inboundIdOf: () => null, limit: 10, ...over })
const pick = (s: ReturnType<typeof selectCandidates>) => ({ draft: keys(s.draft), paused: keys(s.paused), skipped: s.skipped })

check('live business, nothing in the way -> drafted', pick(select([cand('a')])), { draft: ['a'], paused: [], skipped: {} })
check('business off -> silently left alone (no row, no skip count)', pick(select([cand('a')], { configs: configs({ mode: 'off' }) })), { draft: [], paused: [], skipped: {} })
check('watch mode still selects (the runtime records instead of sending)', pick(select([cand('a')], { configs: configs({ mode: 'watch' }) })), { draft: ['a'], paused: [], skipped: {} })
check('channel switched off for the business -> left alone', pick(select([cand('a')], { configs: configs({ channels: { messenger: false, whatsapp: true, comment: true } }) })), { draft: [], paused: [], skipped: {} })
check('other business reads its own config (DBM off by default)', pick(select([cand('d', { pageId: DBM.pageId }, DBM)])), { draft: [], paused: [], skipped: {} })
check('agent has the thread open -> agent_present, next pass', pick(select([cand('a')], { presence: new Map([['a', ago(1)]]) })), { draft: [], paused: [], skipped: { agent_present: 1 } })
check('starred (escalated) thread -> escalated, never drafted', pick(select([cand('a', { star: { threadKey: 'a', note: 'needs the owner', starredBy: 'x', starredByName: 'Munsah', starredAt: ago(5) } })])), { draft: [], paused: [], skipped: { escalated: 1 } })
check('paused by an agent -> paused list (a verdict row), not drafted', pick(select([cand('a')], { pausedKeys: new Set(['a']) })), { draft: [], paused: ['a'], skipped: {} })
check('ad clicked but product not resolved yet -> ad_pending', pick(select([cand('a', { adId: 'ad', product: null })])), { draft: [], paused: [], skipped: { ad_pending: 1 } })
check('comment product comes from the post, no ad wait', pick(select([cand('c', { channel: 'comment', adId: 'ad', product: null, productSource: 'comment' })])), { draft: ['c'], paused: [], skipped: {} })
check('this customer turn already decided -> left alone', pick(select([cand('a')], { decided: new Set(['a\u0000m1']), inboundIdOf: () => 'm1' })), { draft: [], paused: [], skipped: {} })
check('a NEW turn on a decided thread is drafted again', pick(select([cand('a')], { decided: new Set(['a\u0000m1']), inboundIdOf: () => 'm2' })), { draft: ['a'], paused: [], skipped: {} })
check('limit bounds the pass, newest first', pick(select([cand('a'), cand('b'), cand('c')], { limit: 2 })), { draft: ['a', 'b'], paused: [], skipped: {} })
check('presence window is 2 minutes', PRESENCE_WINDOW_MS, 120_000)

// ---- FOLLOW-UPS ---------------------------------------------------------------------

console.log('\nFOLLOW-UPS - what happened after each decision')
const action = (over: Partial<ActionRow> = {}): ActionRow => ({
  id: 1, createdAt: ago(60), decidedAt: ago(60), business: 'MBM', channel: 'messenger', threadKey: 'a', customerName: 'Ravi', inboundMessageId: 'm1', inboundAt: ago(61),
  customerText: 'Need 2 box', decision: 'sent', reason: null, reasonDetail: null, replyText: ANSWER, assist: null, order: null, deliveryId: null, providerMessageId: 'mid', auditId: 5,
  followup: null, flaggedAt: null, flaggedBy: null, flagNote: null, ...over,
})
const human = (minutesAgo: number, text: string, over: Partial<AuditLite> = {}): AuditLite => ({ id: 9, threadKey: 'a', createdAt: ago(minutesAgo), userId: 'u1', sentText: text, orderAction: null, sentOrder: null, agentName: 'Munsah', ...over })
const at = new Date(now)
const shape = (f: ReturnType<typeof measure>) => f && { customerRepliedAt: f.customerRepliedAt, agentSteppedInAt: f.agentSteppedInAt, agentName: f.agentName, sameAsAi: f.sameAsAi, agentOrderAction: f.agentOrderAction }

check('nothing happened -> null (no write)', measure(action(), [], [], null, at), null)
check('customer replied (newer inbound) -> recorded', shape(measure(action(), [], [ago(30)], null, at)), { customerRepliedAt: ago(30), agentSteppedInAt: null, agentName: null, sameAsAi: null, agentOrderAction: null })
check('customer replied seen only through the queue timestamp', shape(measure(action(), [], [], ago(20), at)), { customerRepliedAt: ago(20), agentSteppedInAt: null, agentName: null, sameAsAi: null, agentOrderAction: null })
check('an inbound OLDER than the action is not a reply', measure(action(), [], [ago(90)], null, at), null)
check('earliest later inbound wins', measure(action(), [], [ago(10), ago(40)], ago(5), at)?.customerRepliedAt, ago(40))
check('held: a human send after the hold = stepped in, with word overlap', shape(measure(action({ decision: 'held', reason: 'spec_question' }), [human(30, ANSWER)], [], null, at)), { customerRepliedAt: null, agentSteppedInAt: ago(30), agentName: 'Munsah', sameAsAi: true, agentOrderAction: null })
check('held: the human said something else -> sameAsAi false', measure(action({ decision: 'held' }), [human(30, 'We only deliver on weekdays, sorry.')], [], null, at)?.sameAsAi, false)
check('held: no AI reply text -> similarity null', shape(measure(action({ decision: 'held', replyText: null }), [human(30, ANSWER)], [], null, at))?.sameAsAi, null)
check('sent: human spoke BEFORE the customer came back -> stepped in', shape(measure(action(), [human(45, 'Correction: Rs 575 for two.')], [ago(30)], null, at))?.agentSteppedInAt, ago(45))
check('sent: human answered the customer\'s NEXT message -> not stepped in', shape(measure(action(), [human(20, 'Noted, thanks!')], [ago(30)], null, at)), { customerRepliedAt: ago(30), agentSteppedInAt: null, agentName: null, sameAsAi: null, agentOrderAction: null })
check('a human send before the action does not count', measure(action({ decision: 'held' }), [human(90, 'earlier')], [], null, at), null)
check('first human send is the one kept', measure(action({ decision: 'held' }), [human(10, 'second'), human(40, 'first')], [], null, at)?.agentText, 'first')
check('human order action rides along', measure(action({ decision: 'held' }), [human(30, CONFIRMATION, { orderAction: 'created' })], [], null, at)?.agentOrderAction, 'created')
check('already measured, nothing new -> null', measure(action({ followup: { checkedAt: ago(1), customerRepliedAt: ago(30), agentSteppedInAt: null, agentName: null, agentText: null, similarity: null, sameAsAi: null, agentOrderAction: null, agentOrder: null } }), [], [ago(30)], null, at), null)
check('already measured, customer now replied -> rewritten', measure(action({ followup: { checkedAt: ago(1), customerRepliedAt: null, agentSteppedInAt: null, agentName: null, agentText: null, similarity: null, sameAsAi: null, agentOrderAction: null, agentOrder: null } }), [], [ago(3)], null, at)?.customerRepliedAt, ago(3))
check('the earlier reply time is kept when the inbound list is empty this pass', measure(action({ decision: 'held', followup: { checkedAt: ago(1), customerRepliedAt: ago(30), agentSteppedInAt: null, agentName: null, agentText: null, similarity: null, sameAsAi: null, agentOrderAction: null, agentOrder: null } }), [human(5, 'hello')], [], null, at)?.customerRepliedAt, ago(30))

// ---- INBOX SIGNALS ------------------------------------------------------------------

console.log('\nINBOX - which bubble was the AI\'s')
const sent = [{ id: 1, at: ago(10), providerMessageId: 'mid_1', text: ANSWER }]
check('matched by provider message id', isAiMessage({ id: 'mid_1', text: 'whatever', createdAt: ago(10), fromBusiness: true }, new Set(['mid_1']), sent), true)
check('matched by same text within two minutes', isAiMessage({ id: 'other', text: `${ANSWER} `, createdAt: ago(11), fromBusiness: true }, new Set(), sent), true)
check('same text five minutes apart is a human repeat', isAiMessage({ id: 'other', text: ANSWER, createdAt: ago(15), fromBusiness: true }, new Set(), sent), false)
check('a customer bubble is never the AI', isAiMessage({ id: 'mid_1', text: ANSWER, createdAt: ago(10), fromBusiness: false }, new Set(['mid_1']), sent), false)
check('no timestamp and no id -> not claimed', isAiMessage({ id: 'x', text: ANSWER, createdAt: null, fromBusiness: true }, new Set(), sent), false)

// ---- CONFIG -------------------------------------------------------------------------

console.log('\nCONFIG - validateConfigPatch')
const rejects = (name: string, patch: unknown, code: string) => {
  try { validateConfigPatch(patch); check(name, 'accepted', code) } catch (e) { check(name, (e as { code?: string }).code ?? String(e), code) }
}
check('mode watch', validateConfigPatch({ mode: 'watch' }), { mode: 'watch' })
check('channels all three', validateConfigPatch({ channels: { messenger: true, whatsapp: false, comment: true } }), { channels: { messenger: true, whatsapp: false, comment: true } })
check('orders + limits', validateConfigPatch({ orders: true, maxPerHour: 60, maxPerDay: 400, handsOffMinutes: 0 }), { orders: true, maxPerHour: 60, maxPerDay: 400, handsOffMinutes: 0 })
rejects('unknown mode', { mode: 'auto' }, 'invalid_mode')
rejects('unknown key', { killedAt: null }, 'invalid_config_patch')
rejects('a string', 'live', 'invalid_config_patch')
rejects('channels missing one', { channels: { messenger: true } }, 'invalid_channels')
  check('maxPerHour 0 = unlimited is accepted', validateConfigPatch({ maxPerHour: 0, maxPerDay: 0 }), { maxPerHour: 0, maxPerDay: 0 })
  rejects('maxPerHour negative', { maxPerHour: -1 }, 'invalid_maxPerHour')
  check('capRemaining unlimited', capRemaining(0, 1_112), Number.POSITIVE_INFINITY)
  check('capRemaining at cap', capRemaining(1000, 1_112), 0)
  check('capRemaining under cap', capRemaining(1000, 990), 10)
rejects('maxPerDay fractional', { maxPerDay: 10.5 }, 'invalid_maxPerDay')
rejects('handsOffMinutes over 4h', { handsOffMinutes: 241 }, 'invalid_handsOffMinutes')
rejects('orders as a string', { orders: 'yes' }, 'invalid_orders')
check('default config is OFF with orders off', (({ mode, orders, maxPerHour, maxPerDay, handsOffMinutes }) => ({ mode, orders, maxPerHour, maxPerDay, handsOffMinutes }))(defaultConfig('MBM')), { mode: 'off', orders: false, maxPerHour: 60, maxPerDay: 400, handsOffMinutes: 10 })

// ---- AI FIRST -----------------------------------------------------------------------

console.log('\nAI FIRST - a fresh message is the AI\'s where it is live; the team gets what it holds')
{
  const T0 = Date.parse('2026-10-12T10:00:00.000Z')
  const mbm = AI_AGENT_BUSINESSES.find((b) => b.code === 'MBM')!
  const dbm = AI_AGENT_BUSINESSES.find((b) => b.code === 'DBM')!
  const allOn = { messenger: true, whatsapp: true, comment: true }
  const live: AiLiveMap = { MBM: { channels: allOn, handsOffMs: 0 }, DBM: { channels: { ...allOn, whatsapp: false }, handsOffMs: 10 * 60_000 } }
  const fresh = (over: Partial<AiFirstInput['thread']> = {}): AiFirstInput['thread'] => ({ channel: 'messenger', pageId: mbm.pageId, phoneNumberId: null, updatedAt: new Date(T0 - 20_000).toISOString(), ...over })
  const base: AiFirstInput = { thread: fresh(), waiting: true, live, lastPassAt: new Date(T0 - 30_000).toISOString(), held: false, takenOver: false, now: T0 }
  const verdict = (over: Partial<AiFirstInput>) => aiFirst({ ...base, ...over })

  check('live channel, fresh message, AI ran 30s ago -> answering', verdict({}), 'answering')
  check('customer is not waiting -> not_waiting', verdict({ waiting: false }), 'not_waiting')
  check('channel off for that business (DBM WhatsApp) -> not_live', verdict({ thread: fresh({ channel: 'whatsapp', pageId: null, phoneNumberId: dbm.phoneNumberId }) }), 'not_live')
  check('same channel live on the other business -> answering', verdict({ thread: fresh({ channel: 'whatsapp', pageId: null, phoneNumberId: mbm.phoneNumberId }) }), 'answering')
  check('a page the AI does not serve -> not_live', verdict({ thread: fresh({ pageId: 'some-other-page' }) }), 'not_live')
  check('nothing live anywhere -> not_live', verdict({ live: { MBM: { channels: { messenger: false, whatsapp: false, comment: false }, handsOffMs: 0 }, DBM: { channels: { messenger: false, whatsapp: false, comment: false }, handsOffMs: 0 } } }), 'not_live')
  check('no payload yet -> not_live (the inbox behaves as before)', verdict({ live: null }), 'not_live')
  check('the AI held this message -> held (team queue)', verdict({ held: true }), 'held')
  check('starred by a teammate -> starred (team queue)', verdict({ thread: fresh({ star: { note: 'x' } }) }), 'starred')
  check('this person took it over -> taken_over', verdict({ takenOver: true }), 'taken_over')
  check('own reply 2 min ago inside a 10-min hands-off (DBM) -> hands_off', verdict({ thread: fresh({ pageId: dbm.pageId }), lastHumanSendAt: T0 - 2 * 60_000 }), 'hands_off')
  check('own reply 2 min ago but hands-off is 0 (MBM, live config) -> answering', verdict({ lastHumanSendAt: T0 - 2 * 60_000 }), 'answering')
  check('own reply 11 min ago with a 10-min hands-off -> answering', verdict({ thread: fresh({ pageId: dbm.pageId }), lastHumanSendAt: T0 - 11 * 60_000 }), 'answering')
  check('AI never ran -> ai_down (team queue)', verdict({ lastPassAt: null }), 'ai_down')
  check('last pass over the grace period ago -> ai_down', verdict({ lastPassAt: new Date(T0 - AI_FIRST_GRACE_MS - 1_000).toISOString() }), 'ai_down')
  check('last pass exactly at the grace edge -> still answering', verdict({ lastPassAt: new Date(T0 - AI_FIRST_GRACE_MS).toISOString() }), 'answering')
  check('message waiting longer than the grace period -> late (team queue)', verdict({ thread: fresh({ updatedAt: new Date(T0 - AI_FIRST_GRACE_MS - 1_000).toISOString() }) }), 'late')
  check('message with no time -> late', verdict({ thread: fresh({ updatedAt: null }) }), 'late')
  check('hold beats star beats take-over in the reason given', [verdict({ held: true, takenOver: true, thread: fresh({ star: {} }) }), verdict({ takenOver: true, thread: fresh({ star: {} }) })], ['held', 'starred'])
  check('grace period is 3 minutes', AI_FIRST_GRACE_MS, 180_000)
  // 15 Oct: MBM at 1,112/1,000 drafts, 20 leads sat under "AI answering" while the AI skipped them all.
  const capped: AiLiveMap = { ...live, MBM: { ...live.MBM, capped: true } }
  check('business at its draft cap -> capped (team queue, at once)', verdict({ live: capped }), 'capped')
  check('cap on MBM leaves DBM Messenger answering', verdict({ live: capped, thread: fresh({ pageId: dbm.pageId }) }), 'answering')
  check('capped business still reports a hold as held', verdict({ live: capped, held: true }), 'held')
  check('anyLive: one channel on one business is enough', [anyLive(live), anyLive({ MBM: { channels: { messenger: false, whatsapp: false, comment: false }, handsOffMs: 0 }, DBM: { channels: { messenger: false, whatsapp: false, comment: false }, handsOffMs: 0 } }), anyLive(null)], [true, false, false])
}

console.log('\nPROVIDER RETRY - a hold caused by the provider is drafted again once the main model is back')
{
  const standby = 'Drafted by the standby model (Gemini) because the main AI is at its limit - read it closely before sending.'
  check('standby draft held -> provider hold', isProviderHold({ decision: 'held', reason: 'standby_model', reasonDetail: standby }), true)
  check('every provider failed -> provider hold', isProviderHold({ decision: 'held', reason: 'no_draft', reasonDetail: 'AI drafting is unavailable - every provider failed. OpenAI: out of credits · Vercel AI Gateway: out of credits' }), true)
  check('all providers at their limit (failed row) -> provider hold', isProviderHold({ decision: 'failed', reason: 'no_draft', reasonDetail: 'All AI providers are at their limit right now (main, Gateway and standby). Retry in a few seconds.' }), true)
  check('no_draft for a malformed reply is NOT a provider hold', isProviderHold({ decision: 'held', reason: 'no_draft', reasonDetail: 'The AI reply did not come back in the expected shape. Retry AI assistance once; if it repeats, reply manually.' }), false)
  check('an unread attachment is NOT a provider hold', isProviderHold({ decision: 'held', reason: 'attachment_unread', reasonDetail: null }), false)
  check('a sent row is never a provider hold', isProviderHold({ decision: 'sent', reason: 'standby_model', reasonDetail: standby }), false)

  const now = Date.parse('2026-10-24T17:00:00Z')
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString()
  const holds = [
    { id: 3, threadKey: 'c', inboundMessageId: 'm3', decidedAt: at(2) },
    { id: 1, threadKey: 'a', inboundMessageId: 'm1', decidedAt: at(400) },
    { id: 2, threadKey: 'b', inboundMessageId: 'm2', decidedAt: at(30) },
    { id: 4, threadKey: 'd', inboundMessageId: 'm4', decidedAt: null },
  ]
  check('retryable: older than 10 min, oldest first, undecided-at counts as oldest', retryableHolds(holds, now).map((h) => h.id), [4, 1, 2])
  check('retryable: a hold from 2 min ago waits (one probe per pass is enough)', retryableHolds(holds, now).some((h) => h.id === 3), false)
  check('holdKey matches the decided-set key shape', holdKey('t', 'm'), 't\u0000m')
  check('mayRetry: first probe allowed while the main model is unknown', mayRetry({ mainModelUp: false, probesUsed: 0 }), true)
  check('mayRetry: second retry refused until the main model answered', mayRetry({ mainModelUp: false, probesUsed: 1 }), false)
  check('mayRetry: free once the main model answered', mayRetry({ mainModelUp: true, probesUsed: 5 }), true)
  check('servedByMainModel: plain success', servedByMainModel({ success: true, servedBy: 'openai', reply: 'Rs 475. Where to deliver?', notice: null }), true)
  check('servedByMainModel: a fixed template proves nothing', servedByMainModel({ success: true, servedBy: null, reply: 'Thanks!' }), false)
  check('servedByMainModel: Gemini without a notice is still standby', servedByMainModel({ success: true, servedBy: 'gemini', reply: 'Hello' }), false)
  check('servedByMainModel: standby notice is not the main model', servedByMainModel({ success: true, reply: 'x', notice: standby }), false)
  check('servedByMainModel: an unpriced notice still came from the main model', servedByMainModel({ success: true, servedBy: 'gateway', reply: 'x', notice: '"Sleeve" has no selling price in the catalogue (Rs 0)' }), true)
  check('servedByMainModel: a failure is not', servedByMainModel({ success: false, reply: null, notice: null }), false)

  // Parallel workers: the first retry probes, the others wait for its verdict.
  const up = newProviderState()
  check('takeProbe: first retry takes the probe slot', takeProbe(up), true)
  check('takeProbe: second retry does not get a slot while the probe is in flight', takeProbe(up), false)
  const waiting = awaitProbe(up)
  up.mainModelUp = true; up.settleProbe()
  check('awaitProbe: released and allowed once the probe came back from the main model', await waiting, true)
  check('takeProbe: free for everyone after the main model answered', takeProbe(up), true)
  const down = newProviderState()
  takeProbe(down)
  const waitingDown = awaitProbe(down)
  down.settleProbe()
  check('awaitProbe: released and refused when the probe was still standby', await waitingDown, false)
}

console.log(`\n${passes} ok, ${failures} failed`)
process.exit(failures ? 1 : 0)
}

main().catch((error) => { console.error(error); process.exit(1) })
