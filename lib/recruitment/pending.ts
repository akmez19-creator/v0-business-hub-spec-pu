import type { Client } from 'pg'

// Only explicitly deferred, unattempted turns can return to the worker. Save
// the exact proposed text so a different question, rate or window cannot
// silently replace a reviewed reply. Never requeue an attempted transmission.
export const WAITING = 'Recruitment reply queued. Waiting for sending capacity.'
export const maxWait = 23 * 60 * 60_000 + 50 * 60_000

export async function pendingReplies(db:Client) {
  const rows=await db.query(`select a.id,t.inbound_id as inbound from recruitment.applicants a
    join recruitment.turns t on t.applicant_id=a.id
    cross join recruitment.control c
    where c.singleton and c.settings->>'mode'='automatic' and a.owner_id is null
    and t.reason=$1 and t.status is null and t.claimed is null and t.sent_at is null and t.outbound_id is null
    and not t.restricted and not t.resolved and t.received>c.mode_since
    and t.received>now()-interval '23 hours 50 minutes' and t.received<now()
    and not exists(select from recruitment.turns n where n.applicant_id=a.id and n.inbound_id<>t.inbound_id and n.received>=t.received)
    and (select count(*) from recruitment.turns where claimed>now()-interval '1 hour')<60
    order by t.received limit 15`,[WAITING])
  return rows.rows as {id:string,inbound:string}[]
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
