import 'server-only'
import type { Client } from 'pg'
import { actorFor, audit, byId, conflict, control, plan, recentTurns, slots, transaction, type Actor, type RecordRow } from './store'
import { RecruitmentError } from './validation'
import { ownerOf } from './ingest'
import { HOURLY_REPLY_LIMIT, PERSONAL_BASE, WAITING, maxWait, waitForCapacity } from './pending'
import { isStaffForm } from './staff-form'
import { verifiedAdTextSql } from './ad-text'
import { recruitmentGreetingLanguage } from './routing'
import { applicantFacts, conversation, dialogueMessages } from './conversation'
import { reviewAfterReply } from './follow-up-replies'
import { jobQuestion } from './questions'
import { acceptedWindow, offeredInterview } from './invitations'
import { isFollowUpInvitation } from './application'
import { understandRecruitment, type Reading } from './understand'
import type { Turn } from './store'

type Manual = { user:string, revision:number, text:string }
type Automatic = { inbound:string, interpretation?:{source:string,reading:Reading|null} }
type Claim = { actor:Actor|null, applicant:RecordRow, inbound:string, text:string }

// The template alone says nothing about the job. Require a first, plain
// message from a source the admin registered, scoped to this business and sender.
async function firstAdGreeting(db: Client, a: RecordRow, turns: Turn[], adIds: string[]): Promise<Reading | null> {
  const t = turns.at(-1)
  if (!adIds.length || !t || turns.length>3 || turns.some(x=>x.reason || x.resolved || x.restricted || x.status || x.team) ||
      turns[0].received.getTime()-t.received.getTime()>60000 ||
      a.stage !== 'new' || a.owner_id || a.slot_id || !a.contact || a.channel === 'manual') return null
  const language = recruitmentGreetingLanguage(t.body)
  if (!language || turns.slice(0,-1).some(x=>!recruitmentGreetingLanguage(x.body) &&
      !/^(?:more info|am interested|i(?: am|'m) interested (?:for|in) (?:drivers?|riders?)(?: and riders?)?(?: please| plz)?|bonjour ou ena plus details)[?! .]*$/i.test(x.body.trim()))) return null
  const result = await db.query(a.channel === 'whatsapp'
    ? `select 1 from public.whatsapp_messages m where phone_number_id=$1 and wa_id=$2 and id=$3
         and direction='in' and (type='text' or (${verifiedAdTextSql})) and ad_id=any($4::text[]) and ad_id=raw#>>'{referral,source_id}'
         and raw#>>'{referral,source_type}' in ('ad','post')`
    : `select 1 from public.messenger_messages where page_id=$1 and psid=$2 and mid=$3
         and direction='in' and coalesce(raw#>>'{referral,ad_id}', raw#>>'{message,referral,ad_id}')=any($4::text[])`,
    [ownerOf(a), a.contact, t.inbound_id, adIds])
  return result.rows.length === 1 ? { language, intent: 'interest', affirmative: false } : null
}

// The channel is authoritative. No reply can attach an earlier "yes" to a
// different staff question, an unrelated sale, or an ambiguous timestamp.
async function sameExchange(db:Client,a:RecordRow,turns:Turn[]) {
  const {pending,previous}=conversation(turns)
  if (pending.length>8) return false
  const expected=pending.slice().reverse().map(t=>({id:t.inbound_id,direction:'in',body:t.body}))
  if (previous?.team) {
    if (!previous.team.form) return false
    expected.push({id:previous.team.id,direction:'out',body:''})
  } else if (previous) expected.push({id:previous.outbound_id!,direction:'out',body:previous.reply!})
  const rows=(await db.query(a.channel==='messenger'
    ? `select mid as id, direction,body,created_at from public.messenger_messages
       where page_id=$1 and psid=$2 order by created_at desc limit $3`
    : `select id,direction,body,created_at from public.whatsapp_messages
       where phone_number_id=$1 and wa_id=$2 order by created_at desc limit $3`,
    [ownerOf(a),a.contact,expected.length+1])).rows
  return expected.every((m,i)=>rows[i]?.id===m.id && rows[i].direction===m.direction &&
    (m.direction==='out' && previous?.team ? isStaffForm(rows[i].body??'') : rows[i].body===m.body) && rows[i].created_at.getTime()!==rows[i+1]?.created_at.getTime())
}

// Generate outside the database transaction. Re-read the application, the
// original channel, admin switches and booking availability under lock later.
export async function contextForReading(db:Client,id:string,inbound:string) {
  const c=await control(db)
  if (c.settings.mode!=='automatic'||c.settings.intake!=='open'||(!c.settings.collect&&!c.settings.faq)) return null
  const a=await byId(db,id)
  if (a.stage!=='new'||a.owner_id||!a.contact||a.channel==='manual') return null
  const turns=(await recentTurns(db,id)).get(id)??[], t=turns[0]
  if (!t || t.inbound_id!==inbound || t.status || t.resolved || t.restricted || t.reason ||
      t.received<=c.mode_since || Date.now()-t.received.getTime()>600000 || Date.now()<t.received.getTime() ||
      turns.some(x=>!x.resolved && (x.reason || x.restricted || x.status==='sending'))) return null
  const {pending,previous,followUp,homeDraft,alternateDate}=conversation(turns)
  // These exchanges have a bounded clarification or a calendar-backed answer.
  if (previous?.team || followUp || homeDraft || alternateDate) return null
  if (c.settings.collect && await firstAdGreeting(db,a,turns,c.settings.adIds)) return null
  // A direct acceptance is a deterministic transaction. Never delegate it to AI.
  const diary=await slots(db)
  if (previous?.reply && acceptedWindow(t.body,previous.reply,diary,c.settings.location)) return null
  const text=pending.map(x=>x.body).join('\n')
  if (jobQuestion({text,previous:previous?.reply??'',settings:c.settings,facts:applicantFacts(turns),diary,acknowledged:t.acknowledged})) return null
  const proposed=plan(a,turns,c.settings,diary)
  if ('routine' in proposed && proposed.routine) return null
  if (!await sameExchange(db,a,turns)) return null
  return dialogueMessages(turns)
}

// The read-only preview and the live claim share channel, ownership, consent
// and interview checks. Only the latter can claim a turn and book a visit.
async function proposal(db:Client,id:string, request:Manual|Automatic, preview:boolean) {
  const actor='user' in request?await actorFor(db,request.user,true):null
  const c=await control(db,!preview)
  if ('revision' in request && request.revision!==c.revision) return conflict()
  const a=await byId(db,id)
  const turns=(await recentTurns(db,id)).get(id)??[], t=turns[0]
  const automatic='inbound' in request
  const queued=t?.reason===WAITING && !t.claimed && !t.status && !t.outbound_id && !t.sent_at && !t.restricted && !t.resolved
  const expected=queued?t.reply:null
  if (queued) {t.reason=null; t.reply=null}
  if (automatic && (t?.status || t?.claimed || t?.sent_at || t?.outbound_id || t?.team || t?.restricted || t?.resolved)) return null
  if (automatic && (!t || t.inbound_id!==request.inbound || c.settings.mode!=='automatic' ||
    t.received<=c.mode_since || Date.now()-t.received.getTime()>(queued||preview?maxWait:10*60000) || a.owner_id)) return null
  const interpretation=automatic?request.interpretation:undefined
  if (interpretation && interpretation.source!==JSON.stringify(dialogueMessages(turns))) return null
  const diary=await slots(db)
  // Recheck the registered source at reservation time. All normal controls
  // still apply, including staff ownership, newer messages and send limits.
  const greeting = automatic && !interpretation && c.settings.intake === 'open' && c.settings.collect
    ? await firstAdGreeting(db,a,turns,c.settings.adIds) : null
  const p=plan(a,turns,c.settings,diary,greeting ?? interpretation?.reading)
  const {pending,previous}=conversation(turns)
  const booking=automatic && p.open && !t.reason && !a.slot_id && a.stage==='new' &&
    c.settings.intake==='open' && c.settings.collect && previous?.reply && !previous.team &&
    pending.length<=3 && pending.every(x=>acceptedWindow(x.body,previous.reply,diary,c.settings.location)) &&
    !previous.resolved && !turns.some(x=>!x.resolved && (x.reason || x.restricted || x.status==='sending'))
      ? acceptedWindow(t.body,previous.reply,diary,c.settings.location) : null
  if (automatic && !booking && (!p.automatic || !p.draft)) return null
  if (!p.open || !t || !a.contact || a.channel==='manual' || (a.owner_id && a.owner_id!==actor?.id)) {
    return conflict('Check the latest message and who is handling this application.')
  }
  const text=automatic?(booking?.reply??p.draft):request.text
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
  if (automatic && (!await sameExchange(db,a,turns) || (expected && expected!==text))) return null
  const offerText=booking ? previous?.reply ?? '' : text
  const followUpOffer = isFollowUpInvitation(offerText) || !!offeredInterview(offerText,diary,c.settings.location)
  const personalLimit = PERSONAL_BASE + Number(followUpOffer) + Number(!!booking)
  return {actor,applicant:a,inbound:t.inbound_id,text,booking,personalLimit}
}

export async function previewRecovery(db:Client,id:string,inbound:string) {
  const next=await proposal(db,id,{inbound},true)
  return next ? {text:next.text,appointment:next.booking?.slot.id??null} : null
}

export async function reserve(db:Client,id:string,request:Manual|Automatic):Promise<Claim|null> {
  const next=await proposal(db,id,request,false)
  if (!next) {
    if ('inbound' in request) await db.query(`update recruitment.turns set reply=null,reason='Review this conversation before replying.'
      where applicant_id=$1 and inbound_id=$2 and reason=$3 and status is null and claimed is null and not resolved`,
      [id,request.inbound,WAITING])
    return null
  }
  const {actor,applicant:a,inbound,text,booking,personalLimit}=next
  if ('inbound' in request) {
    const counts=(await db.query(`select count(*)::int as hourly,count(*) filter(where applicant_id=$1)::int as personal
      from recruitment.turns where claimed>now()-interval '1 hour'`,[id])).rows[0]
    // Five regular replies. A window opened after intake can still get one
    // invitation and its explicit acceptance, both within the shared cap.
    if (counts.hourly>=HOURLY_REPLY_LIMIT || counts.personal>=personalLimit) {
      await waitForCapacity(db,id,inbound,text)
      return null
    }
  }
  const updated=await db.query(`update recruitment.turns set claimed=clock_timestamp(),status='sending',reply=$3,reason=null
    where channel=$1 and inbound_id=$2 and status is null and resolved=false returning inbound_id`,[a.channel,inbound,text])
  if (!updated.rows.length) return conflict()
  if (booking) {
    const saved=await db.query(`update recruitment.applicants set stage='scheduled',slot_id=$2,updated_at=now()
      where id=$1 and stage='new' and slot_id is null and owner_id is null returning id`,[id,booking.slot.id])
    if (!saved.rows.length) return conflict()
    await audit(db,null,a.name+' · Interview booked by explicit reply for '+new Date(booking.slot.start).toLocaleString('en-GB',{timeZone:'Indian/Mauritius'}),id)
  }
  await audit(db,actor,a.name+' · Reply queued',id)
  return {actor,applicant:a,inbound,text}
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
      outbound?reviewAfterReply(claim.text):'Send not confirmed. Check the original conversation before following up.'])
  if (!updated.rows.length) return conflict()
  await audit(db,actor,a.name+(outbound?' · Reply accepted by provider':' · Check reply status'),a.id)
}
export async function deliver(id:string,request:Manual|Automatic) {
  if (process.env.VERCEL_ENV!=='production') throw new RecruitmentError('Sending is disabled on this deployment.',403)
  if ('inbound' in request) {
    const {inbound}=request
    const messages=await transaction(db=>contextForReading(db,id,inbound),true)
    if (messages) request={inbound,interpretation:{source:JSON.stringify(messages),reading:await understandRecruitment(messages)}}
  }
  const claim=await transaction(db=>reserve(db,id,request))
  if (!claim) return
  // Commit the one-shot claim before the network request. Never retry an uncertain outcome.
  const outbound=await transmit(claim).catch(()=>null)
  await transaction(db=>settle(db,claim,outbound))
  if (!outbound) throw new RecruitmentError('Send unconfirmed. Check the original conversation before any further reply.',502)
}
