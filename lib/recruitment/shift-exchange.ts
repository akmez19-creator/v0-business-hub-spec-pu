import { availabilityReply } from './availability-reply'
import { attachmentHold, CHANNEL_HELD, CHECKED, FOLLOWUP_HELD, maxWait, PRIVATE_REVIEW } from './pending'
import type { PrivateEvent } from './private-history'
import type { Turn } from './store'

// WhatsApp can send the same message ID as both text and an unavailable
// placeholder. Verify the retained question independently of the ad greeting.
// This exception never supplies applicant details, a shift or consent.
export const verifiedShiftQuestionSql=`
  coalesce(m.direction='in' and m.status is null and m.type='unsupported' and m.body='What are your shifts?'
    and m.ad_id is null and to_jsonb(m)->>'ad_headline' is null and to_jsonb(m)->>'ad_source_type' is null
    and to_jsonb(m)->>'ad_source_url' is null and to_jsonb(m)->>'ctwa_clid' is null
    and to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
    and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id and m.raw->>'type' in ('text','unsupported')
    and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
    and m.raw->'text' in (jsonb_build_object('body',m.body),jsonb_build_object('body',m.body,'preview_url',false))
    and m.raw->'unsupported'='{"type":"unknown","raw_type":"unknown"}'::jsonb
    and jsonb_typeof(m.raw->'errors')='array'
    and m.raw#>'{errors,0,code}'='131060'::jsonb and m.raw#>'{errors,1}' is null
    and m.created_at=date_trunc('second',m.created_at)
    and case when m.raw->>'timestamp' ~ '^[0-9]{10}$'
      then (m.raw->>'timestamp')::bigint-extract(epoch from m.created_at) between 0 and 60
      else false end
    and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id') in ('string','null'))
    and (not (m.raw ? 'imported') or m.raw->'imported'='false'::jsonb)
    and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type','text','errors','unsupported','imported'])='{}'::jsonb,
    false)`

type Event=PrivateEvent & {available:boolean,receiptOpening:boolean,shiftQuestion:boolean,adId:string|null}
const holds=new Set([CHECKED,CHANNEL_HELD,FOLLOWUP_HELD])

// The two exceptional rows predate the tracked prompt. Every subsequent
// answer must be a plain, unedited message and match its own stored turn.
export function verifiedShiftExchange(turns:Turn[],events:Event[],tail:number):boolean {
  if (turns.length!==5 || tail<5 || !events[tail]?.app || turns[3].body!=='What are your shifts?') return false
  const app=events[tail].app, now=Date.now()
  if (events[tail-6]?.app===app || events[tail+1]?.app===app) return false
  const rows=events.slice(tail-5,tail+1)
  const [greeting,question,prompt,first,,last]=rows
  if (!greeting.receiptOpening || !greeting.adId?.trim() || greeting.originalType!=='unsupported' ||
      !question.shiftQuestion || question.adId || question.originalType!=='unsupported' ||
      new Set(rows.map(e=>e.id)).size!==6 || !(now-+greeting.created_at<maxWait && +last.created_at<=now) ||
      +question.created_at-+greeting.created_at>60_000 || +last.created_at-+first.created_at>60_000) return false

  const sent=turns[3]
  if (sent.status!=='sent' || !sent.claimed || !sent.sent_at || sent.outbound_id!==prompt.id ||
      sent.reply!==prompt.body || sent.reason || sent.storedReason ||
      !(+sent.received+60_000<+sent.claimed && sent.claimed<=prompt.created_at &&
        prompt.created_at<=sent.sent_at && sent.sent_at<first.created_at)) return false
  for (const [i,e] of rows.entries()) {
    if (e.app!==app || e.channel!=='whatsapp' || !e.available || !e.unowned ||
        !e.id?.trim() || /^(?:local-|followup:)/.test(e.id) || !e.intact || e.failed ||
        e.quote || e.quoteSender || e.verifiedMedia || e.verifiedMessengerQuote ||
        (i>0 && !(rows[i-1].created_at<e.created_at))) return false
    if (i>=2 && (e.originalType!=='text' || e.adId || e.registered || e.recoveredText ||
        !e.nativeText || !e.plainExchange)) return false
    if (i===2) {
      if (e.direction!=='out' || !e.delivered || !e.externalProof) return false
      continue
    }
    const t=turns[i<2?4-i:5-i]
    if (e.direction!=='in' || !e.reviewable || (i>2 && !e.original) ||
        e.id!==t.inbound_id || e.body!==t.body || +e.created_at!==+t.received ||
        t.team || t.acknowledged || t.restricted || t.resolved || t.unsafeHistory || t.reviewProof==='failed' ||
        ('channel' in t && t.channel!=='whatsapp') || ('applicant_id' in t && t.applicant_id!==app) ||
        (t!==sent && (t.status || t.claimed || t.outbound_id || t.reply || t.sent_at))) return false
    if (i===0) {
      if ((t.reason && t.reason!==attachmentHold) || (t.storedReason && t.storedReason!==attachmentHold)) return false
    } else if (i>2) {
      if (t.reason && !(i===5 && (t.reason===PRIVATE_REVIEW || holds.has(t.reason)))) return false
      if (t.storedReason && t.storedReason!==t.reason && !(i<5 && !t.reason && holds.has(t.storedReason))) return false
    }
  }
  // Keep this proof local. Other reply paths may not reuse it.
  return !!availabilityReply([{...turns[0],privateProof:'text'},...turns.slice(1)],3)
}
