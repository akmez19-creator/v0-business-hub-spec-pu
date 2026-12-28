import 'server-only'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { activeFor, candidatePhrase, type LiveRule } from '@/lib/mega-ai/live-wording'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { newRoutingTurn } from '@/lib/recruitment/rider-intent'
import type { Candidate } from './candidates'
import type { AssistResponse } from './client'
import { AI_AGENT_EMAIL, businessOfThread, PRESENCE_WINDOW_MS } from './contract'
import { privateProductOpening } from './product-proof'
import { productQuestionDraft, QUESTION, quantityRequest } from './product-question'
import { staffEvidence, staffQuestionCandidate } from './staff-question'

function scopedOpening(c: Candidate, message: LeadMessage) {
  const { thread, business, key } = c
  const { channel, recipientId } = thread
  const wa = channel === 'whatsapp'
  const owner = wa ? thread.phoneNumberId : thread.pageId
  if (channel === 'comment' || !owner || !recipientId || !/^\d{5,30}$/.test(recipientId) ||
      key !== [channel, owner, recipientId].join(':') || businessOfThread(thread)?.code !== business.code ||
      !message?.id || /^local[:-]/i.test(message.id) || !message.createdAt || message.text !== thread.snippet) return null
  const received = new Date(message.createdAt)
  const phrase = candidatePhrase('sales', message.text)
  if (!phrase || candidatePhrase('rider',message.text) || !newRoutingTurn(received) ||
      quantityRequest(message.text.trim()) || staffQuestionCandidate(message.text.trim())) return null
  return { channel, owner, recipientId, received, phrase, wa }
}

// This new-contact path never adopts a held turn. Older holds use their
// own explicit approval and separate checks in product-recovery.
export async function liveProductRule(c: Candidate, messages: LeadMessage[], assist: AssistResponse) {
  if (!productQuestionDraft(c,messages,assist)) return null
  const opening = scopedOpening(c, messages[0])
  if (!opening) return null
  const { channel, phrase, received } = opening
  const db = await connectInboxDatabase()
  try {
    const rule = await activeFor(db, 'sales', messages[0].text, received)
    if (!rule?.id || rule.area !== 'sales' || rule.phrase !== phrase || rule.revokedAt ||
        !(Date.parse(rule.activatedAt) < +received)) return null
    return (await staffEvidence(db,c.business.code,channel,phrase)).ready ? rule : null
  } finally { await db.end().catch(() => {}) }
}

// Serialize the last check against Undo, commit a one-way reservation before
// any external I/O, and leave a visible hold if the sender crashes.
export async function reserveLiveQuestion(c: Candidate, m: LeadMessage, actionId: number, rule: LiveRule, identity: string) {
  const opening = scopedOpening(c,m)
  if (!opening || !identity || !rule.id || rule.area !== 'sales' || rule.revokedAt ||
      rule.phrase !== opening.phrase || !(Date.parse(rule.activatedAt) < +opening.received)) return false
  const { key, business } = c
  const { channel, owner, recipientId, received, phrase, wa } = opening
  const db = await connectInboxDatabase()
  try {
    await db.query('begin')
    await db.query("set local lock_timeout='2s'")
    const current = await activeFor(db,'sales',m.text,received,true)
    let reserved = false
    if (current?.id === rule.id && current.area === 'sales' && current.phrase === phrase &&
        !current.revokedAt && current.activatedAt === rule.activatedAt &&
        (await staffEvidence(db,business.code,channel,phrase)).ready) {
      const result = await db.query(`
        update public.inbox_ai_agent_actions a set decision='held', reason='send_unavailable',
          reason_detail='Product clarification reserved. Check delivery before sending again.',
          decided_at=clock_timestamp(), reply_text=$14, assist=jsonb_build_object('liveWordingId',$13::text)
        where a.id=$6 and a.thread_key=$5 and a.inbound_message_id=$3 and a.customer_text=btrim($4)
          and a.channel=$7 and a.business=$8 and a.inbound_at=$9::timestamptz
          and a.inbound_at>clock_timestamp()-interval '23 hours 59 minutes'
          and a.created_at>=a.inbound_at and a.decision='pending' and a.decided_at is null and a.reason is null
          and a.reply_text is null and a.assist is null and a.followup is null
          and a.flagged_at is null and a.flagged_by is null and a.flag_note is null
          and a.delivery_id is null and a.audit_id is null and a.provider_message_id is null and a."order" is null
          and to_jsonb(a) @> '{"retry_requested_at":null,"retry_requested_by":null}'::jsonb
          and ${privateProductOpening(wa)}
          and exists (select 1 from public.profiles where id=$10 and approved is true and email=$11 and role='marketing_agent')
          and not exists (select 1 from public.inbox_ai_agent_presence where thread_key=$5 and seen_at>=clock_timestamp()-$12::int*interval '1 millisecond')
        returning a.id`, [owner,recipientId,m.id,m.text,key,actionId,channel,business.code,received,identity,AI_AGENT_EMAIL,PRESENCE_WINDOW_MS,rule.id,QUESTION])
      reserved = result.rows.length === 1
    }
    if (!reserved) {
      // Never overwrite another worker's reservation or settlement.
      await db.query(`update public.inbox_ai_agent_actions set decision='held', reason='sales_offer_unverified',
        reason_detail='Wording approval, staff evidence or original message changed. Review before replying.', decided_at=clock_timestamp(), reply_text=$4
        where id=$1 and thread_key=$2 and inbound_message_id=$3 and decision='pending' and reply_text is null`, [actionId,key,m.id,QUESTION])
    }
    await db.query('commit')
    return reserved
  } catch {
    await db.query('rollback').catch(() => {})
    return false
  } finally { await db.end().catch(() => {}) }
}
