import 'server-only'
import type { Client } from 'pg'
import { actorFor, audit, byId, conflict, control, plan, recentTurns, slots, transaction, type Actor, type RecordRow } from './store'
import { RecruitmentError } from './validation'
import { ownerOf } from './ingest'
import { shortAffirmative } from './routing'

type Manual = { user:string, revision:number, text:string }
type Automatic = { inbound:string }
type Claim = { actor:Actor|null, applicant:RecordRow, inbound:string, text:string }

export async function reserve(db:Client,id:string, request:Manual|Automatic):Promise<Claim|null> {
  const actor='user' in request?await actorFor(db,request.user,true):null
  const c=await control(db,true)
  if ('revision' in request && request.revision!==c.revision) return conflict()
  const a=await byId(db,id)
  const turns=(await recentTurns(db,id)).get(id)??[], t=turns[0]
  const p=plan(a,turns,c.settings,await slots(db))
  const automatic='inbound' in request
  if (automatic && (!p.automatic || !p.draft || !t || t.inbound_id!==request.inbound ||
    t.received<=c.mode_since || Date.now()-t.received.getTime()>10*60000 || a.owner_id)) return null
  if (!p.open || !t || !a.contact || a.channel==='manual' || (a.owner_id && a.owner_id!==actor?.id)) {
    return conflict('Check the latest message and who is handling this application.')
  }
  const text=automatic?p.draft:request.text
  if (!text || text.length>1500) throw new RecruitmentError('Check the reply length.')
  // A reply from the native app or a new sales question supersedes a draft.
  // Identical timestamps are ambiguous and require review too.
  const peers = (await db.query(a.channel==='messenger'
    ? `select mid as id,direction,body from public.messenger_messages where page_id=$1 and psid=$2 and created_at>=$3 limit 2`
    : `select id,direction,body from public.whatsapp_messages where phone_number_id=$1 and wa_id=$2 and created_at>=$3 limit 2`,
    [ownerOf(a),a.contact,t.received])).rows
  if (peers.length!==1 || peers[0].id!==t.inbound_id || peers[0].direction!=='in'||(peers[0].body||'[Attachment]')!==t.body) {
    if (automatic) return null
    return conflict('The original conversation has changed. Review it before following up.')
  }
  if (automatic) {
    // A native or sales message between our question and "yes" changes its meaning.
    if (shortAffirmative(t.body)) {
      const prior=(await db.query(a.channel==='messenger'
        ? `select mid as id,direction,created_at from public.messenger_messages where page_id=$1 and psid=$2
           and created_at<$3 and created_at>=$3::timestamptz-interval '7 days' order by created_at desc limit 2`
        : `select id,direction,created_at from public.whatsapp_messages where phone_number_id=$1 and wa_id=$2
           and created_at<$3 and created_at>=$3::timestamptz-interval '7 days' order by created_at desc limit 2`,
        [ownerOf(a),a.contact,t.received])).rows
      if (prior[0]?.direction!=='out' || prior[0].id!==turns[1]?.outbound_id ||
          prior[0].created_at.getTime()===prior[1]?.created_at.getTime()) return null
    }
    const counts=(await db.query(`select count(*)::int as hourly,count(*) filter(where applicant_id=$1)::int as personal
      from recruitment.turns where claimed>now()-interval '1 hour'`,[id])).rows[0]
    if (counts.hourly>=60 || counts.personal>=5) return null
  }
  const updated=await db.query(`update recruitment.turns set claimed=clock_timestamp(),status='sending',reply=$3,reason=null
    where channel=$1 and inbound_id=$2 and status is null and resolved=false returning inbound_id`,[a.channel,t.inbound_id,text])
  if (!updated.rows.length) return conflict()
  await audit(db,actor,a.name+' · Reply queued',id)
  return {actor,applicant:a,inbound:t.inbound_id,text}
}

// No order composer, sales prompts, pauseForHumanReply or cross-channel fallback.
async function transmit({applicant:a,text}:Claim):Promise<string|null> {
  if (a.channel==='whatsapp') {
    const {sendText}=await import('@/lib/whatsapp/store')
    return (await sendText(a.contact!,ownerOf(a),text)).id || null
  }
  const {getInboxPage,sendReply}=await import('@/lib/facebook/messages')
  const page=await getInboxPage(ownerOf(a))
  if (!page || page.id!==ownerOf(a)) throw new Error('Page unavailable')
  const {messageId}=await sendReply(page,a.contact!,text)
  if (messageId) {
    const {recordMessengerMessage}=await import('@/lib/messenger/store')
    await recordMessengerMessage({pageId:page.id,psid:a.contact!,mid:messageId,direction:'out',body:text,
      attachments:null,isEcho:false,createdAt:new Date().toISOString()}).catch(()=>{})
  }
  return messageId
}
export async function settle(db:Client,claim:Claim,outbound:string|null) {
  await control(db,true)
  const {applicant:a,inbound,actor}=claim
  const updated=await db.query(`update recruitment.turns set status=$3,outbound_id=$4,reason=$5,
    sent_at=case when $4::text is not null then clock_timestamp() end where channel=$1 and inbound_id=$2
    and status='sending' returning inbound_id`,[a.channel,inbound,outbound?'sent':'unknown',outbound,
      outbound?null:'Send not confirmed. Check the original conversation before following up.'])
  if (!updated.rows.length) return conflict()
  await audit(db,actor,a.name+(outbound?' · Reply accepted by provider':' · Check reply status'),a.id)
}
export async function deliver(id:string,request:Manual|Automatic) {
  if (process.env.VERCEL_ENV!=='production') throw new RecruitmentError('Sending is disabled on this deployment.',403)
  const claim=await transaction(db=>reserve(db,id,request))
  if (!claim) return
  // Commit the one-shot claim before the network request. Never retry an uncertain outcome.
  const outbound=await transmit(claim).catch(()=>null)
  await transaction(db=>settle(db,claim,outbound))
  if (!outbound) throw new RecruitmentError('Send unconfirmed. Check the original conversation before any further reply.',502)
}
