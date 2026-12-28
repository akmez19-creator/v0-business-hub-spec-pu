import 'server-only'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { latestRunRequestsCancellation } from '@/lib/inbox/cancellation-review'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { classifyReplyOrigin, type ReplyAudit } from '@/lib/inbox/reply-audit'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { jobReply, salesView } from '@/lib/recruitment/sales-guard'
import type { Candidate } from './candidates'
import { sendReply, sendRequest, type AgentHttp, type AssistResponse } from './client'
import { AI_AGENT_EMAIL, businessOfThread, PRESENCE_WINDOW_MS } from './contract'
import { decide } from './gate'
import { eligibleProductQuestion, MISSING_PRODUCT, openingProof, QUESTION, quantityRequest } from './product-question'
import { checkSalesAction } from './sales-policy'
import { staffQuestionCandidate } from './staff-question'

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

export function possibleClarification({thread}: Candidate) {
  const text = thread.snippet?.trim() ?? ''
  return thread.channel !== 'comment' && thread.stage === 'new' && thread.messageCount === 1 &&
    (quantityRequest(text) || staffQuestionCandidate(text))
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

const waProof = `
  and c.last_inbound_at=m.created_at and c.first_ad_headline is null and c.first_ad_source_url is null
  and c.first_ad_name is null and c.first_ad_at is null and c.latest_ad_name is null and c.latest_ad_at is null
  and m.status is null and m.ad_headline is null and to_jsonb(m)->>'error' is null
  and to_jsonb(m)->>'media_mime' is null and to_jsonb(m)->>'ad_source_type' is null
  and to_jsonb(m)->>'ad_source_url' is null and to_jsonb(m)->>'ctwa_clid' is null
  and to_jsonb(m)->>'ad_media_type' is null and to_jsonb(m)->>'ad_thumbnail_url' is null
  and m.raw->'text'=jsonb_build_object('body',m.body)
  and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
  and m.raw->'_inbox'='{"contentSource":"webhook","receiptOnly":false,"provisionalTimestamp":false}'::jsonb
  and m.raw-array['id','type','timestamp','from','from_user_id','text','_inbox']='{}'::jsonb
  and exists (select 1 from public.whatsapp_inbox_numbers where phone_number_id=$1 and can_send and can_read)
  and not exists (select 1 from public.inbox_autopilot_green_sends where phone_number_id=$1 and wa_id=$2)
  and not exists (select 1 from public.inbox_autopilot_green_jobs where phone_number_id=$1 and wa_id=$2)
  and not exists (select 1 from public.whatsapp_green_messages where phone_number_id=$1 and wa_id=$2)`
const messengerProof = `
  and c.last_from_customer and c.message_count=1 and c.ad_name is null and c.campaign_id is null and c.campaign_name is null
  and not m.is_echo and m.app_id is null and m.raw-array['sender','recipient','timestamp','message']='{}'::jsonb
  and m.raw->'message'=jsonb_build_object('mid',m.mid,'text',m.body)
  and m.raw->>'timestamp'=floor(extract(epoch from m.created_at)*1000)::bigint::text`
const noAutopilot = ['controls','jobs','handoff_events','staff_tasks','followups'].map(table =>
  `and not exists (select 1 from public.inbox_autopilot_${table} where business_code=$8 and channel=$7 and owner_id=$1 and customer_id=$2)`).join('\n')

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
  if (!possibleClarification(c) || !owner || !recipientId || !/^\d{5,30}$/.test(recipientId) ||
      key !== [channel,owner,recipientId].join(':') || businessOfThread(thread)?.code !== business.code ||
      messages.length !== 1 || !m?.id || m.id !== expectedId || /^local[:-]/i.test(m.id) || !m.createdAt ||
      m.fromBusiness || m.text !== thread.snippet || latestRunRequestsCancellation(messages) ||
      salesView(messages).held || await jobReply({ channel, text: m.text, inboundId: m.id, outboundId: null })) return 'skip'

  const db = await connectInboxDatabase()
  try {
    // Keep full PostgreSQL precision on decided_at. Bind the same exact row,
    // text and snapshot again in the conditional UPDATE below.
    const saved = await db.query(`select a.id::text, a.decided_at::text, a.reply_text, a.assist
      from public.inbox_ai_agent_actions a
      where a.thread_key=$1 and a.inbound_message_id=$2 and a.decision='held'
        and a.reason='sales_offer_unverified' and a.reason_detail=$3 and a.customer_text=$4
        and a.inbound_at=$5::timestamptz and a.channel=$6 and a.business=$7`,
      [key, m.id, MISSING_PRODUCT, m.text.trim(), m.createdAt, channel, business.code])
    const row = saved.rows[0]
    if (saved.rows.length !== 1 || !row || typeof row.reply_text !== 'string') return 'skip'
    const parsed = snapshot.safeParse(row.assist)
    if (!parsed.success) return 'skip'
    const assist: AssistResponse = {
      ...parsed.data, success: true, reply: row.reply_text, order: {...parsed.data.order, sourceDeliveryId: null},
      code: undefined, error: undefined, salesScope: {kind:'review', detail:MISSING_PRODUCT},
    }
    if (!await eligibleProductQuestion(c, messages, assist)) return 'skip'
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
    const proof = openingProof(wa, `and m.created_at=$10::timestamptz and c.last_message_at=m.created_at and c.last_snippet=m.body ${wa ? waProof : messengerProof}`)
    const claim = randomUUID()
    const args = [owner, recipientId, m.id, m.text, key, row.id, channel, business.code, MISSING_PRODUCT, m.createdAt]
    const reserved = await db.query(`
      update public.inbox_ai_agent_actions a set reason='send_unavailable',
        reason_detail='Product clarification reserved. Check delivery before sending again.',
        assist=a.assist || jsonb_build_object('productClarification',jsonb_build_object(
          'claimId',$14::text,'claimedAt',clock_timestamp(),'originalReason',a.reason,
          'originalReasonDetail',a.reason_detail,'originalDecidedAt',a.decided_at))
      where a.id=$6 and ${unclaimed} and a.decided_at=$11::timestamptz and a.reply_text=$12 and a.assist=$13::jsonb
        and ${proof}
        and exists (select 1 from public.profiles where id=$16 and approved is true and email=$17 and role='marketing_agent')
        and exists (select 1 from public.inbox_ai_agent_config where business=$8 and mode='live' and killed_at is null
          and channels->$7::text='true'::jsonb and updated_at<=a.created_at)
        and not exists (select 1 from public.inbox_ai_agent_presence where thread_key=$5 and seen_at>=clock_timestamp()-$15::int*interval '1 millisecond')
        and not exists (select 1 from public.inbox_call_outcomes where thread_key=$5)
        and not exists (select 1 from public.inbox_autopilot_config where business_code=$8 and enabled)
        ${noAutopilot}
      returning a.id`, [...args, row.decided_at, row.reply_text, JSON.stringify(row.assist), claim, PRESENCE_WINDOW_MS, identity, AI_AGENT_EMAIL])
    if (reserved.rows.length !== 1) return 'skip'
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
