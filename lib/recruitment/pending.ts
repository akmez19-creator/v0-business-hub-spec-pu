import type { Client } from 'pg'

// One rolling allowance for both businesses and channels. Count attempts
// (including in-flight or uncertain sends) before reserving another reply.
export const HOURLY_REPLY_LIMIT = 240
export const PERSONAL_BASE = 5
// Only explicitly deferred, unattempted turns can return to the worker.
// A rule-bound turn keeps its own durable marker until the claim. A
// queued reply must never fall through to the generic recovery reader.
export const LIVE_OPENING='Queued for a verified recruitment clarification.'
export const LIVE_HELD='No clarification sent. Check the original enquiry and approved wording.'
export const WAITING = 'Recruitment reply queued. Waiting for sending capacity.'
export const RECHECK = 'Queued for a fresh Recruitment AI check.'
export const RECHECK_QUOTE = 'Queued for a verified Recruitment question check.'
export const FOLLOWUP = 'Queued for a contextual Recruitment reply.'
export const FOLLOWUP_HELD = 'No reply sent. Check the original conversation before following up.'
export const attachmentHold = 'Check the original message and any attachments.'
// A separate marker prevents a quoted reply or media clarification from
// ever falling through to the ordinary invitation acceptance path.
export const PRIVATE_REVIEW='Queued for a verified private recruitment answer.'
export const PRIVATE_HELD='No reply sent. The private conversation changed or needs verification.'
export const CHANNEL_REVIEW='Queued for a check of the original recruitment conversation.'
export const CHANNEL_HELD='No reply sent. The original conversation needs verification.'
// A single final opinion on a verified, still unanswered work question.
export const HELD_REVIEW='Queued for a second check of the private application.'
export const HELD_CHECKED='Private review attempted. Check the conversation before replying.'
export const reviewing = (reason?:string|null) => reason===HELD_REVIEW || reason===PRIVATE_REVIEW || reason===CHANNEL_REVIEW || reason===RECHECK || reason===RECHECK_QUOTE || reason===FOLLOWUP
export const CHECKED = 'AI checked this message and could not verify a safe reply.'
export const maxWait = 23 * 60 * 60_000 + 50 * 60_000

// Candidate selection only. For simultaneous WhatsApp messages, the larger
// ID owns the check, never implied chronology. The reader must verify both
// messages before queueing and again before reserving a non-booking reply.
export const workPairCandidateSql=`(t.channel='whatsapp' and n.received=t.received and n.inbound_id<t.inbound_id
  and 'Hello! Can I get more info on this?' in (t.body,n.body))`

const queueBatch = 15
type Entry = {id:string,inbound:string}

// Rotate the small group at the personal limit. Some people can still receive
// an invitation or booking confirmation once reserve() verifies the exception.
export function pendingBatch(rows: (Entry & {limited:boolean})[], minute: number): Entry[] {
  const ready = rows.filter(row => !row.limited)
  const limited = rows.filter(row => row.limited)
  const offset = limited.length ? (minute * queueBatch) % limited.length : 0
  return [...ready, ...limited.slice(offset), ...limited.slice(0,offset)]
    .slice(0,queueBatch).map(({id,inbound})=>({id,inbound}))
}

export async function pendingReplies(db:Client) {
  const rows=await db.query(`select a.id,t.inbound_id as inbound,
    ((select count(*) from recruitment.turns x where x.applicant_id=a.id
      and x.claimed>now()-interval '1 hour') >= $3) as limited
    from recruitment.applicants a
    join recruitment.turns t on t.applicant_id=a.id
    cross join recruitment.control c
    where c.singleton and c.settings->>'mode'='automatic' and a.owner_id is null
    and (t.reason in ($1,$10) or (t.reason in ($5,$6,$7,$8,$9,$11) and t.reply is null and
      ((a.stage='new' and a.slot_id is null) or (t.reason in ($7,$9) and a.stage='scheduled' and a.slot_id is not null))
      and (select count(*) from recruitment.turns p where p.applicant_id=a.id and p.claimed>now()-interval '1 hour')<$3
      and c.settings->>'intake'='open' and c.settings->>'collect'='true'))
    and t.status is null and t.claimed is null and t.sent_at is null and t.outbound_id is null
    and not t.restricted and not t.resolved and t.received>c.mode_since
    and t.received>now()-interval '23 hours 50 minutes' and t.received<now()
    and not exists(select from recruitment.turns n where n.applicant_id=a.id and n.inbound_id<>t.inbound_id and n.received>=t.received
      and not (t.reason=$9 and ${workPairCandidateSql}))
    and (select count(*) from recruitment.turns where claimed>now()-interval '1 hour')<$2
    order by limited, t.received, t.inbound_id
    limit $4`,[WAITING,HOURLY_REPLY_LIMIT,PERSONAL_BASE,queueBatch+Math.floor(HOURLY_REPLY_LIMIT/PERSONAL_BASE),RECHECK,RECHECK_QUOTE,FOLLOWUP,CHANNEL_REVIEW,PRIVATE_REVIEW,LIVE_OPENING,HELD_REVIEW])
  return pendingBatch(rows.rows, Math.floor(Date.now()/60000))
}

export async function waitForCapacity(db:Client, id:string, inbound:string, text:string|null) {
  const result=await db.query(`update recruitment.turns t set reason=$3,reply=$4
    from recruitment.applicants a, recruitment.control c
    where a.id=$1 and t.applicant_id=a.id and t.inbound_id=$2 and c.singleton and c.settings->>'mode'='automatic'
    and t.received>c.mode_since and a.owner_id is null and t.received>now()-interval '23 hours 50 minutes'
    and not t.resolved and not t.restricted and t.claimed is null and t.status is null and t.sent_at is null
    and t.outbound_id is null and (t.reason is null or (t.reason='Check the original message and any attachments.' and $4::text is not null))
    and not exists(select from recruitment.turns n where n.applicant_id=a.id and n.inbound_id<>t.inbound_id and n.received>=t.received)
    returning t.inbound_id`,[id,inbound,WAITING,text])
  return result.rows.length===1
}
