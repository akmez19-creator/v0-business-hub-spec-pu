import 'server-only'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { localContactDigits } from '@/lib/orders/quick-order'
import { newRoutingTurn } from '@/lib/recruitment/rider-intent'
import type { Candidate } from './candidates'
import type { AssistResponse } from './client'
import { REPLY_WINDOW_MS } from './contract'
import { servedByMainModel } from './provider-retry'
import { staffProductQuestion, staffQuestionCandidate } from './staff-question'

export const QUESTION = 'Which product would you like? You can send the name or a photo.'
export const MISSING_PRODUCT = 'No exact active-ad product could be identified for this enquiry.'

// Require a first, unquoted, original text. A bare snippet cannot tell us
// about replies to photos, ad referrals, edits or imported messages. Check
// after drafting, returning only a boolean, and fail closed on missing data.
const messenger = `
  select 1 from public.messenger_messages m
  join public.messenger_conversations c using (page_id, psid)
  where m.page_id=$1 and m.psid=$2 and m.mid=$3 and m.direction='in' and m.body=$4
    and m.raw#>>'{sender,id}'=$2 and m.raw#>>'{recipient,id}'=$1
    and m.raw#>>'{message,mid}'=$3 and m.raw#>>'{message,text}'=$4
    and not (m.raw ?| array['referral','postback','reaction','message_edit','message_reaction','imported'])
    and not ((m.raw->'message') ?| array['attachments','reply_to','referral','edit','is_edited','is_echo','is_deleted','quick_reply','reaction'])
    and (m.attachments is null or m.attachments in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb))
    and c.done_at is null and c.ad_id is null and c.product_id is null and c.product is null
    and not exists (select 1 from public.messenger_messages where page_id=$1 and psid=$2 and mid<>$3)
    and not exists (select 1 from public.messenger_ad_refs where page_id=$1 and sender_id=$2)
    and not exists (select 1 from public.inbox_ad_clicks where channel='messenger' and page_id=$1 and customer_id=$2)`

const whatsapp = `
  select 1 from public.whatsapp_messages m
  join public.whatsapp_conversations c using (phone_number_id, wa_id)
  where m.phone_number_id=$1 and m.wa_id=$2 and m.id=$3 and m.direction='in' and m.body=$4
    and m.type='text' and m.media_id is null and m.ad_id is null
    and m.raw->>'type'='text' and m.raw->>'from'=$2 and m.raw->>'id'=$3 and m.raw#>>'{text,body}'=$4
    and m.raw#>>'{_inbox,contentSource}'='webhook'
    and coalesce(m.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
    and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
    and not (m.raw ?| array['imported','context','referral','audio','image','video','document','contacts','location',
      'sticker','revoke','reaction','edit','interactive','button','errors','unsupported','forwarded'])
    and c.first_ad_id is null and c.latest_ad_id is null
    and not exists (select 1 from public.whatsapp_messages where phone_number_id=$1 and wa_id=$2 and id<>$3)
    and not exists (select 1 from public.inbox_ad_clicks where channel='whatsapp' and phone_number_id=$1 and customer_id=$2)
    and not exists (select 1 from public.deliveries where status in ('pending','assigned')
      and (public.normalize_mru_phone(contact_1)=public.normalize_mru_phone($2)
        or public.normalize_mru_phone(contact_2)=public.normalize_mru_phone($2)))`

// Shared by the pending check and the atomic recovery claim. The optional
// extra predicate is code-owned SQL and uses the same native row aliases.
export function openingProof(wa: boolean, extraChecks = '') {
  return `exists (${wa ? whatsapp : messenger} ${extraChecks})
        and not exists (select 1 from public.inbox_ai_agent_actions where thread_key=$5 and id<>$6)
        and not exists (select 1 from public.inbox_reply_audits where thread_key=$5)
        and not exists (select 1 from public.inbox_ai_agent_thread_controls where thread_key=$5 and paused)
        and not exists (select 1 from public.inbox_thread_stars where thread_key=$5)
        and not exists (select 1 from public.inbox_thread_marks where thread_key=$5)
        and not exists (select 1 from recruitment.turns where channel=$7 and inbound_id=$3)
        and not exists (select 1 from recruitment.applicants where channel=$7 and business=$8 and contact=$2)`
}

async function originalOpening(c: Candidate, message: LeadMessage, actionId: number) {
  const {thread, key, business} = c
  const wa = thread.channel === 'whatsapp'
  const owner = wa ? thread.phoneNumberId : thread.pageId
  if (!owner || owner !== (wa ? business.phoneNumberId : business.pageId) ||
      !thread.recipientId || key !== [thread.channel,owner,thread.recipientId].join(':')) return false
  const db = await connectInboxDatabase()
  try {
    const { rows } = await db.query(`
      select ${openingProof(wa)}
        and exists (select 1 from public.inbox_ai_agent_actions
          where thread_key=$5 and inbound_message_id=$3 and id=$6 and decision='pending')
        as verified`, [owner,thread.recipientId,message.id,message.text,key,actionId,thread.channel,business.code])
    return rows[0]?.verified === true
  } finally {
    await db.end().catch(() => {})
  }
}

// The model must already be asking for the missing product. Never turn an
// unverified offer into a support answer or copy text from another chat.
export function productQuestionDraft(c: Candidate, messages: LeadMessage[], assist: AssistResponse): boolean {
  const { thread } = c
  const { channel } = thread
  const message = messages[0]
  const order = assist.order
  if (channel === 'comment' || thread.stage !== 'new' || thread.messageCount !== 1 || messages.length !== 1 ||
      !message?.id || message.fromBusiness || message.deleted || message.reaction || message.unavailable || message.edited ||
      message.attachments.length || message.text !== thread.snippet || !message.createdAt ||
      Date.parse(message.createdAt) > Date.now() || Date.parse(message.createdAt) !== Date.parse(thread.updatedAt ?? '') ||
      Date.now() - Date.parse(message.createdAt) >= REPLY_WINDOW_MS || thread.outsideWindow ||
      thread.adId || thread.adClickedAt || thread.adName || thread.adHistory?.length || thread.adClickOnly ||
      thread.productId || thread.product || thread.campaignId || thread.campaignName || thread.additionalCopiesOnly ||
      thread.additionalCopyCount || thread.orderOnFile || thread.orderConfirmedLast || thread.answeredByPhone ||
      thread.recruitment || thread.recruitmentContext || thread.recruitmentCustomerReview || thread.jobAdFollowup || thread.jobAdReview ||
      thread.done || thread.mark || thread.star || thread.closingAck) return false
  if (!servedByMainModel(assist) || assist.salesScope?.kind !== 'review' || assist.salesScope.detail !== MISSING_PRODUCT ||
      assist.notice || assist.specGap || assist.deliveryPinCheck || assist.addressReview || assist.afterSales ||
      assist.unmatched?.product || assist.unmatched?.locality || assist.readyToOrder !== false || assist.addition ||
      !assist.missing?.includes('product') || !['other','ready_to_order','price_enquiry'].includes(assist.intent ?? '') ||
      !order || order.salesType !== 'sale' || order.productName || order.productId || order.amount !== 0 ||
      order.contact2 || order.region || order.notes || order.sourceDeliveryId) return false
  if (channel === 'whatsapp') {
    if (thread.canSend !== true || !/^2305\d{7}$/.test(thread.recipientId ?? '') ||
        localContactDigits(order.contact1) !== thread.recipientId?.slice(-8)) return false
  } else if (order.contact1) return false
  const draft = assist.reply?.trim() ?? ''
  if (!/^(?:(?:hi|hello)[!,]? )?(?:which|what) (?:product|item) (?:would you like(?: to (?:order|buy))?|do you (?:want|mean)|are you (?:asking about|interested in))(?: please)?\?$/i.test(draft)) return false
  return true
}

// This check handles only static rules. Opted-in held phrases require a separate lock.
export async function eligibleProductQuestion(c: Candidate, messages: LeadMessage[], assist: AssistResponse): Promise<boolean> {
  const channel = c.thread.channel
  if (channel === 'comment' || !productQuestionDraft(c, messages, assist)) return false
  const text = messages[0].text.trim()
  return quantityRequest(text) || (staffQuestionCandidate(text) && await staffProductQuestion(c.business.code,channel,text))
}

export function quantityRequest(text: string) {
  return /^(?:(?:hello|hi)[, ]+)?i want(?: to (?:order|buy))? (?:[1-9]|one|two|three)(?: please| pls)?[.!?]?$/i.test(text)
}

export async function productQuestion(c: Candidate, messages: LeadMessage[], assist: AssistResponse, actionId: number): Promise<string | null> {
  const message = messages[0]
  if (!message?.createdAt || !newRoutingTurn(new Date(message.createdAt)) ||
      !await eligibleProductQuestion(c, messages, assist)) return null
  return await originalOpening(c,message,actionId) ? QUESTION : null
}
