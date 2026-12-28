import 'server-only'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { latestRunRequestsCancellation } from '@/lib/inbox/cancellation-review'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { classifyReplyOrigin, type ReplyAudit } from '@/lib/inbox/reply-audit'
import { activeForHold, candidatePhrase, hasRecovery, type LiveRule } from '@/lib/mega-ai/live-wording'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { jobReply, salesView } from '@/lib/recruitment/sales-guard'
import type { Candidate } from './candidates'
import { sendReply, sendRequest, type AgentHttp, type AssistResponse } from './client'
import { AI_AGENT_EMAIL, businessOfThread, PRESENCE_WINDOW_MS } from './contract'
import { decide } from './gate'
import { eligibleProductQuestion, MISSING_PRODUCT, productQuestionDraft, QUESTION, quantityRequest } from './product-question'
import { privateProductOpening } from './product-proof'
import { checkSalesAction } from './sales-policy'
import { staffEvidence, staffQuestionCandidate } from './staff-question'

// Only the saved shape written by snapshotOf on a successful, ordinary
// sale. Reject extra indicators, partial records and prior recovery markers.
const snapshot = z.object({
  servedBy: z.enum(['openai', 'gateway']), intent: z.enum(['other', 'price_enquiry', 'ready_to_order']),
  readyToOrder: z.literal(false), afterSales: z.literal(false), specGap: z.literal(false),
  missing: z.array(z.enum(['name','phone','product','locality'])).max(4),
  unmatched: z.object({ product: z.null(), locality: z.null() }).strict().nullable(),
  error: z.null(), code: z.null(), notice: z.null(),
  order: z.object({
    customerName: z.string(), contact1: z.string(), contact2: z.literal(''), region: z.literal(''),
    productId: z.null(), productName: z.literal(''), amount: z.literal(0), qty: z.number().int().positive(),
    deliveryDate: z.string(), salesType: z.literal('sale'), notes: z.literal(''),
  }).strict(),
}).strict()

export function possibleClarification({thread}: Candidate, includeHeld = false) {
  const text = thread.snippet?.trim() ?? ''
  return thread.channel !== 'comment' && thread.stage === 'new' && thread.messageCount === 1 &&
    (quantityRequest(text) || staffQuestionCandidate(text) || (includeHeld && !!candidatePhrase('sales',thread.snippet ?? '')))
}

// Keep optional phrases out of the limited recovery queue unless at least
// one Sales recheck was requested. This never authorises a reply by itself.
export async function recoveryCandidates(candidates: Candidate[]) {
  if (!candidates.some(c => !possibleClarification(c))) return candidates
  const db = await connectInboxDatabase().catch(() => null)
  if (!db) return candidates.filter(c => possibleClarification(c))
  try {
    return await hasRecovery(db,'sales').catch(() => false) ? candidates : candidates.filter(c => possibleClarification(c))
  } finally { await db.end().catch(() => {}) }
}

// A held action stays unique by (thread_key,inbound_message_id). The release
// columns are a later addition to the agent schema. Require both to exist and
// be empty, including on installations missing that migration.
const unclaimed = `
  a.decision='held' and a.reason='sales_offer_unverified' and a.reason_detail=$9
  and a.thread_key=$5 and a.inbound_message_id=$3 and a.customer_text=btrim($4)
  and a.channel=$7 and a.business=$8 and a.inbound_at=$10::timestamptz
  and a.inbound_at>clock_timestamp()-interval '23 hours 59 minutes'
  and a.created_at>=a.inbound_at and a.decided_at between a.created_at and clock_timestamp()-interval '2 minutes'
  and a.followup is null and a.flagged_at is null and a.flagged_by is null and a.flag_note is null
  and a.delivery_id is null and a.audit_id is null and a.provider_message_id is null and a."order" is null
  and to_jsonb(a) @> '{"retry_requested_at":null,"retry_requested_by":null}'::jsonb
  and a.reply_text is not null and not (a.assist ? 'productClarification')`

type Recovery = {
  c: Candidate
  messages: LeadMessage[]
  expectedId: string
  http: AgentHttp
  identity: string
  today: string
}

// No release, order, amendment or provider retry. Commit the one-time
// reservation BEFORE the ordinary private sender. Losing the HTTP response,
// failing to save the audit or crashing at any later step cannot re-arm it.
export async function recoverProductQuestion({c, messages, expectedId, http, identity, today}: Recovery): Promise<'skip'|'sent'|'uncertain'> {
  const {thread, key, business} = c
  const {channel, recipientId} = thread
  const wa = channel === 'whatsapp'
  const owner = wa ? thread.phoneNumberId : thread.pageId
  const m = messages[0]
  if (channel === 'comment' || !possibleClarification(c,true) || !owner || !recipientId || !/^\d{5,30}$/.test(recipientId) ||
      key !== [channel,owner,recipientId].join(':') || businessOfThread(thread)?.code !== business.code ||
      messages.length !== 1 || !m?.id || m.id !== expectedId || /^local[:-]/i.test(m.id) || !m.createdAt ||
      m.fromBusiness || m.text !== thread.snippet || latestRunRequestsCancellation(messages) ||
      salesView(messages).held || await jobReply({ channel, text: m.text, inboundId: m.id, outboundId: null })) return 'skip'

  const db = await connectInboxDatabase()
  try {
    // Static requests keep their existing recovery path. Only a separate,
    // explicit opt-in can extend recovery to an exact new phrase.
    const text = m.text.trim()
    let approval: LiveRule | null = null
    if (!quantityRequest(text) && !staffQuestionCandidate(text)) {
      const phrase = candidatePhrase('sales',m.text)
      if (!phrase || candidatePhrase('rider',m.text)) return 'skip'
      approval = await activeForHold(db,'sales',m.text,new Date(m.createdAt))
      if (!approval?.id || approval.includeHeld !== true || approval.revokedAt || approval.area !== 'sales' ||
          approval.phrase !== phrase || !(Date.parse(m.createdAt) < Date.parse(approval.activatedAt))) return 'skip'
    }
    // Keep full PostgreSQL precision on decided_at. Bind the same exact row,
    // text and snapshot again in the conditional UPDATE below.
    const saved = await db.query(`select a.id::text, a.decided_at::text, a.reply_text, a.assist-'heldReview' as assist
      from public.inbox_ai_agent_actions a
      where a.thread_key=$1 and a.inbound_message_id=$2 and a.decision='held'
        and a.reason='sales_offer_unverified' and a.reason_detail=$3 and a.customer_text=$4
        and a.inbound_at=$5::timestamptz and a.channel=$6 and a.business=$7
        and ($8::timestamptz is null or a.decided_at < $8::timestamptz)`,
      [key, m.id, MISSING_PRODUCT, text, m.createdAt, channel, business.code, approval?.activatedAt ?? null])
    const row = saved.rows[0]
    if (saved.rows.length !== 1 || !row || typeof row.reply_text !== 'string') return 'skip'
    const parsed = snapshot.safeParse(row.assist)
    if (!parsed.success) return 'skip'
    const assist: AssistResponse = {
      ...parsed.data, success: true, reply: row.reply_text, order: {...parsed.data.order, sourceDeliveryId: null},
      code: undefined, error: undefined, salesScope: {kind:'review', detail:MISSING_PRODUCT},
    }
    if (approval) {
      if (!productQuestionDraft(c,messages,assist)) return 'skip'
    } else if (!await eligibleProductQuestion(c, messages, assist)) return 'skip'
    const gate = { channel, business: business.code, ordersEnabled: false, thread, openOrders: 0, previousOutbound: null, today }
    const original = decide({...gate, assist})
    const support: AssistResponse = {...assist, reply: QUESTION, order: undefined, salesScope: {kind:'support'}}
    const fixed = decide({...gate, assist: support})
    if (original.kind !== 'send' || original.order || fixed.kind !== 'send' || fixed.order || fixed.reply !== QUESTION ||
        await checkSalesAction(support.salesScope, null, false, async () => 'Offer blocked')) return 'skip'
    const audit: ReplyAudit = {
      customerName: null, customerText: m.text.trim(), business: business.code, aiDraft: QUESTION, aiNotice: null, aiError: null,
      ...classifyReplyOrigin({draftOrigin:'ai', aiDraft:QUESTION, sentText:QUESTION}),
      orderAction:'none', salesType:null, aiOrder:null, sentOrder:null, touchedFields:[], amendments:null, hasAttachment:false,
    }
    const request = sendRequest(thread, QUESTION, audit)
    if ('error' in request) return 'skip'
    const claim = randomUUID()
    const args = [owner, recipientId, m.id, m.text, key, row.id, channel, business.code, MISSING_PRODUCT, m.createdAt]
    const reserve = () => db.query(`
      update public.inbox_ai_agent_actions a set reason='send_unavailable',
        reason_detail='Product clarification reserved. Check delivery before sending again.',
        assist=a.assist || jsonb_build_object('productClarification',jsonb_build_object(
          'claimId',$14::text,'claimedAt',clock_timestamp(),'originalReason',a.reason,
          'originalReasonDetail',a.reason_detail,'originalDecidedAt',a.decided_at))
          || case when $18::text is null then '{}'::jsonb else jsonb_build_object('liveWordingId',$18::text) end
      where a.id=$6 and ${unclaimed} and a.decided_at=$11::timestamptz and a.reply_text=$12 and a.assist-'heldReview'=$13::jsonb
        and ($18::text is null or (a.decided_at < $19::timestamptz
          and a.inbound_at>clock_timestamp()-interval '23 hours 50 minutes'))
        and ${privateProductOpening(wa)}
        and exists (select 1 from public.profiles where id=$16 and approved is true and email=$17 and role='marketing_agent')
        and not exists (select 1 from public.inbox_ai_agent_presence where thread_key=$5 and seen_at>=clock_timestamp()-$15::int*interval '1 millisecond')
      returning a.id`, [...args, row.decided_at, row.reply_text, JSON.stringify(row.assist), claim, PRESENCE_WINDOW_MS, identity, AI_AGENT_EMAIL,
        approval?.id ?? null, approval?.activatedAt ?? null])
    if (approval) {
      // Use the same lock as Undo. Never adopt a different activation or
      // hold a transaction open across the private sender.
      await db.query('begin')
      try {
        await db.query("set local lock_timeout='2s'")
        const current = await activeForHold(db,'sales',m.text,new Date(m.createdAt),true)
        if (current?.id !== approval.id || current.area !== 'sales' || current.phrase !== approval.phrase ||
            current.includeHeld !== true || current.revokedAt || current.activatedAt !== approval.activatedAt ||
            !(await staffEvidence(db,business.code,channel,current.phrase)).ready || (await reserve()).rows.length !== 1) {
          await db.query('rollback')
          return 'skip'
        }
        await db.query('commit')
      } catch {
        await db.query('rollback').catch(() => {})
        return 'skip'
      }
    } else if ((await reserve()).rows.length !== 1) return 'skip'
    try {
      const sent = await sendReply(http, request)
      const body = sent.body
      if (!sent.ok || body?.success !== true || body.error || body.warning || body.viaPrivateReply ||
          body.usedHumanAgentTag || body.savedLocally === false) return 'uncertain'
      const done = await db.query(`
        update public.inbox_ai_agent_actions a set decision='sent', reason=null, reason_detail=null,
          reply_text=$3, provider_message_id=$4, audit_id=r.id, decided_at=clock_timestamp()
        from public.inbox_reply_audits r
        where a.id=$1 and a.decision='held' and a.reason='send_unavailable' and a.assist#>>'{productClarification,claimId}'=$2
          and r.user_id=$5 and r.thread_key=a.thread_key and r.business=a.business and r.channel=a.channel
          and r.customer_text=a.customer_text and r.sent_text=$3 and r.order_action='none' and r.origin='ai'
          and r.created_at>=(a.assist#>>'{productClarification,claimedAt}')::timestamptz
        returning a.id`, [row.id, claim, QUESTION, body.messageId ?? body.id ?? null, identity])
      return done.rows.length === 1 ? 'sent' : 'uncertain'
    } catch { return 'uncertain' }
  } finally { await db.end().catch(() => {}) }
}
