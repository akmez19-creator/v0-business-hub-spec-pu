import 'server-only'
import type { Client } from 'pg'
import { PRESENCE_WINDOW_MS } from '@/lib/inbox-ai-agent/contract'
import { actorFor, audit, byId, conflict, control, jobCommentUsageSql, plan, recentTurns, slots, transaction, type Actor, type RecordRow } from './store'
import { RecruitmentError } from './validation'
import { ownerOf, verifiedRiderPayQuestions } from './ingest'
import { confirmCorrection, correctionScope, isWorkCorrection } from './work-correction'
import { clarifyRider } from './rider-intent'
import { boundRule } from '@/lib/mega-ai/live-wording'
import { confirmOpening, liveCandidate } from './live-opening'
import { heldCandidate, heldInbox } from './held-question'
import { HELD_REVIEW, HELD_CHECKED, LIVE_OPENING, LIVE_HELD } from './pending'
import { verifiedOpening } from './verified-opening'
import { isDirectRiderPayQuestion } from './role-questions'
import { captureSql } from './capture-notice'
import { riderQuestion } from './rider-faq'
import { privateAnswer } from './private-answer'
import { currentEvidence, originalAnswer } from './received-application'
import { confirmUpload } from './upload-intake'
import { confirmOverlap } from './overlapping-enquiry'
import { workPairCandidateSql, PRIVATE_REVIEW, PRIVATE_HELD, attachmentHold, CHANNEL_HELD, CHANNEL_REVIEW, CHECKED, FOLLOWUP, FOLLOWUP_HELD, HOURLY_REPLY_LIMIT, PERSONAL_BASE, RECHECK, RECHECK_QUOTE, WAITING, maxWait, reviewing, waitForCapacity } from './pending'
import { channelAction } from './channel-action'
import { channelCheck, channelReply, type ChannelVerdict } from './channel-reader'
import { contextualAction, weekdayAcceptance } from './context-reply'
import { followupCheck, followupReply, type FollowupVerdict } from './followup-reader'
import { backgroundCheck, backgroundReply, type BackgroundVerdict } from './background-reader'
import { withWorkRegionPrompt } from './work-regions'
import { reviewStatus } from './review-status'
import { possiblePurchase } from './customer-request'
import { resumeQuestion } from './resume-question'
import { isStaffForm } from './staff-form'
import { verifiedAdTextSql } from './ad-text'
import { classifyRecruitment, isRecruitmentApplyPrompt, recruitmentGreetingLanguage } from './routing'
import { applicantFacts, conversation, dialogueMessages } from './conversation'
import { reviewAfterReply } from './follow-up-replies'
import { jobQuestion } from './questions'
import { acceptedWindow, isCertificateAcceptance, offeredInterview } from './invitations'
import { isFollowUpInvitation } from './application'
import { understandRecruitment, type Reading } from './understand'
import type { Control, Turn } from './store'
import { canReview, reviewedReply, secondReview, type SecondReview, type SecondReviewInput } from './second-review'

type Manual = { user:string, revision:number, text:string }
type Automatic = {
  inbound:string
  interpretation?:{source:string,reading:Reading|null}
  review?:{source:string,result:SecondReview}
  held?:{source:string,result:SecondReview}
  background?:{source:string,result:BackgroundVerdict}
  followup?:{source:string,result:FollowupVerdict}
  channel?:{source:string,result:ChannelVerdict}
}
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
         and direction='in' and coalesce(raw#>>'{referral,ad_id}', raw#>>'{message,referral,ad_id}')=any($4::text[])
         and (raw#>>'{message,referral,ad_id}' is null or raw#>>'{referral,ad_id}' is null
              or raw#>>'{message,referral,ad_id}'=raw#>>'{referral,ad_id}')
         and (raw#>>'{recipient,id}' is null or raw#>>'{recipient,id}'=page_id)`,
    [ownerOf(a), a.contact, t.inbound_id, adIds])
  return result.rows.length === 1 ? { language, intent: 'interest', affirmative: false } : null
}

// A polite OK is never consent. Permit exactly one immediately before a
// standalone YES to the same tracked offer, with no earlier claim or handover.
function yesAfterOk(pending:Turn[], previous:Turn|null, modeSince:Date) {
  const [ok,yes]=pending
  return pending.length===2 && /^ok$/i.test(ok.body.trim()) && /^yes$/i.test(yes.body.trim()) &&
    previous?.status==='sent' && !!previous.sent_at && !!previous.outbound_id &&
    previous.received<previous.sent_at && previous.sent_at<ok.received && modeSince<ok.received &&
    ok.received<yes.received && +yes.received-+ok.received<=60_000 &&
    pending.every(t=>!t.claimed && !t.status && !t.reason && !t.team && !t.sent_at &&
      !t.outbound_id && !t.resolved && !t.restricted && !t.reply)
}

// The channel is authoritative. No reply can attach an earlier "yes" to a
// different staff question, an unrelated sale, or an ambiguous timestamp.
async function sameExchange(db:Client,a:RecordRow,turns:Turn[],verifyOrigin=false,checkPrior=0,channel?:Turn['channelProof'],privateCount=0) {
  const {pending,previous}=privateCount
    ? {pending:turns.slice(0,privateCount).reverse(),previous:turns[privateCount]} : channel && turns[0]?.correctedAnswer
    ? {pending:[turns[1],turns[0]],previous:turns[2]} : conversation(turns)
  if (pending.length>8) return false
  const expected=pending.slice().reverse().map(t=>({id:t.inbound_id,direction:'in',body:t.body}))
  const receipts=privateCount===1 ? turns[0].staffReceipts : undefined
  if (receipts) {
    if (a.channel!=='whatsapp' || receipts.length!==2 || !previous?.team?.form) return false
    expected.unshift(...receipts.slice().reverse().map(m=>({id:m.id,direction:'out',body:m.body})))
  }
  if (previous?.team) {
    if (!previous.team.form) return false
    expected.push({id:previous.team.id,direction:'out',body:''})
  } else if (previous) expected.push({id:previous.outbound_id!,direction:'out',body:previous.reply!})
  if (checkPrior) {
    // An answer about an alternative day uses both the intermediate
    // clarification and the offer before it. Check the entire exchange.
    for (let i=0;i<checkPrior;i++) {
      const request=turns[pending.length+i],prior=turns[pending.length+i+1]
      if (!request || !prior?.outbound_id || !prior.reply) return false
      expected.push({id:request.inbound_id,direction:'in',body:request.body},
        {id:prior.outbound_id,direction:'out',body:prior.reply})
    }
  }
  // For split consent or second review, prove every text came directly from this
  // applicant. Neither a quote, a new ad nor a forwarded reply can qualify.
  const proof=!verifyOrigin ? '' : a.channel==='messenger'
    ? `, (direction='out' or (raw#>>'{sender,id}'=psid and raw->'message'=jsonb_build_object('mid',mid,'text',body)
          and raw->'referral' is null and coalesce(raw->>'imported','false')<>'true')) as verified`
    : `, (type='text' and case when direction='out' then status in ('sent','delivered','read')
          else ad_id is null and raw#>>'{_inbox,contentSource}'='webhook'
          and (raw-'_inbox'-'from_user_id'-'timestamp')=jsonb_build_object('type','text','id',id,'from',wa_id,
            'text',jsonb_build_object('body',body)) end) as verified`
  const rows=(await db.query(a.channel==='messenger'
    ? `select mid as id, direction,body,created_at${proof} from public.messenger_messages
       where page_id=$1 and psid=$2 order by created_at desc limit $3`
    : `select id,direction,body,created_at,(direction='out' and type='text' and
          status in ('sent','delivered','read')) as delivered${proof} from public.whatsapp_messages
       where phone_number_id=$1 and wa_id=$2 order by created_at desc limit $3`,
    [ownerOf(a),a.contact,expected.length+1])).rows
  return expected.every((m,i)=>rows[i]?.id===m.id && rows[i].direction===m.direction &&
    (a.channel!=='whatsapp' || m.direction!=='out' || rows[i].delivered===true) &&
    (!verifyOrigin || (rows[i].verified===true && (m.direction==='out' || +rows[i].created_at===+turns[i].received))) &&
    (!receipts || i>=2 || +rows[i].created_at===+receipts[1-i].at) &&
    (!channel || m.direction==='out' || +rows[i].created_at===+turns[i-(receipts?.length??0)].received) &&
    ((channel==='attachment' || channel && !!turns[0]?.correctedAnswer) && i===0 && !verifyOrigin
      ? m.direction==='in' && m.body==='[Attachment]' && (rows[i].body===null || rows[i].body==='')
      : m.direction==='out' && m.id===previous?.team?.id ? isStaffForm(rows[i].body??'') : rows[i].body===m.body) &&
    rows[i].created_at.getTime()!==rows[i+1]?.created_at.getTime())
}

// Only an uninterrupted private intake can reach the second reader. The
// snapshot is local to this request and never goes to either AI provider.
function reviewCandidate(a:RecordRow,turns:Turn[],c:Control) {
  const {pending,previous,followUp,homeDraft,alternateDate}=conversation(turns)
  if (!previous || followUp || homeDraft || alternateDate || !pending.length || pending.length>8 ||
      a.owner_id || a.details || a.slot_id || !a.contact || a.stage!=='new' || a.channel==='manual' ||
      c.settings.mode!=='automatic' || c.settings.intake!=='open' || !c.settings.collect ||
      turns.some(x=>x.resolved || x.restricted || x.reason || x.acknowledged || x.status && x.status!=='sent' ||
        x.team && x!==previous || x.reply && /\b(?:interview|entretien|appointment|confirm|book)\b/i.test(x.reply))) return null
  const form=previous.team
  const since=form?.at ?? previous.sent_at
  if (!since || since<=previous.received || +turns[0].received-+previous.received>=7*86400_000 ||
      (form ? !form.form || !form.delivered || !!previous.status || !!previous.claimed || !!previous.sent_at || !!previous.outbound_id || !!previous.reply :
        previous.status!=='sent' || !previous.outbound_id || !previous.reply) ||
      +turns[0].received-+pending[0].received>60_000 ||
      pending.some((x,i)=>x.claimed || x.sent_at || x.status || x.team || x.reply || x.outbound_id ||
        x.received<=c.mode_since || x.received<=(i ? pending[i-1].received : since))) return null
  const history=turns.slice(pending.length)
  if (history.some(x=>classifyRecruitment({text:x.body,recentJob:true})!=='job' ||
      /\b(?:no|not|never|don['’]?t|cannot|can['’]?t|stop|withdraw\w*|unsubscribe|cancel\w*|expired|invalid|suspended|agent|human|manager|staff|pas|pena|pa|annul\w*|anil\w*)\b/i.test(x.body))) return null
  const input:SecondReviewInput={bodies:pending.map(x=>x.body),previous:form?null:previous.reply,staffForm:!!form}
  if (!canReview(input,c.settings.faq)) return null
  return {input,prior:applicantFacts(history),source:JSON.stringify([a.id,a.channel,a.business,a.contact,c.settings,c.mode_since,turns])}
}

function unresolved(p:ReturnType<typeof plan>) {
  return p.open && !p.draft && !p.automatic
}

// The verdict also binds the exact turns and settings. Keep channel identity
// and the activation boundary local to this invocation.
function backgroundSource(a:RecordRow,c:Control) {
  return JSON.stringify([a.id,a.business,a.channel,a.contact,c.mode_since])
}

// The rule ID remains immutable if a different queue ever replaces its
// marker. Do not let that turn fall back to a model, invitation or booking.
async function hasOpeningBinding(db:Client,a:RecordRow,t:Turn|undefined) {
  if (!t || t.status || a.channel==='manual' || !liveCandidate(t.body) || process.env.VERCEL_ENV!=='production') return false
  return correctionScope(db,true,async()=>!!await boundRule(db,a.channel,t.inbound_id,a.id))
}

// Generate outside the database transaction. Re-read the application, the
// original channel, admin switches and booking availability under lock later.
async function readingWork(db:Client,id:string,inbound:string) {
  const c=await control(db)
  if (c.settings.mode!=='automatic'||c.settings.intake!=='open'||(!c.settings.collect&&!c.settings.faq)) return null
  const a=await byId(db,id)
  if (a.stage!=='new'||a.owner_id||!a.contact||a.channel==='manual') return null
  const turns=(await recentTurns(db,id)).get(id)??[], t=turns[0]
  if (riderQuestion(turns) || t?.storedReason===LIVE_OPENING || t?.storedReason===LIVE_HELD || t?.reason===PRIVATE_REVIEW ||
      await hasOpeningBinding(db,a,t)) return null
  if (t?.reason===HELD_REVIEW) {
    const held=t.inbound_id===inbound && heldCandidate(a,turns,c,'read')
    // Check the shared inbox with the reservation lock immediately before
    // consuming the one-shot marker. A temporary block must keep it queued.
    return held ? {messages:null,check:null,background:null,held} : null
  }
  if (t?.reason===CHANNEL_REVIEW) {
    if (t.inbound_id!==inbound) return null
    const diary=await slots(db)
    const action=channelAction(a,turns,c,diary,true)
    if (action?.kind!=='reader' || !await sameExchange(db,a,action.history,false,0,action.history[0].channelProof)) return null
    return {messages:null,check:null,background:null,
      channel:{turns:action.input,settings:c.settings,diary,source:backgroundSource(a,c)}}
  }
  if (t?.reason===FOLLOWUP) {
    if (t.inbound_id!==inbound) return null
    const diary=await slots(db)
    const action=contextualAction(a,turns,c,diary,true)
    if (action?.kind!=='reader' || !await sameExchange(db,a,action.history)) return null
    return {messages:null,check:null,background:null,
      followup:{turns:action.history,settings:c.settings,diary,source:backgroundSource(a,c)}}
  }
  const resuming=reviewing(t?.reason)
  if (resuming) {
    if (reviewStatus(a,turns,c,true)!=='eligible') return null
    t.reason=null
  }
  if (!t || t.inbound_id!==inbound || t.status || t.resolved || t.restricted || t.reason ||
      t.received<=c.mode_since || Date.now()-t.received.getTime()>(resuming?maxWait:600000) || Date.now()<t.received.getTime() ||
      turns.some(x=>!x.resolved && (x.reason || x.restricted || x.status==='sending'))) return null
  const {pending,previous,followUp,homeDraft,alternateDate}=conversation(turns)
  // These exchanges have a bounded clarification or a calendar-backed answer.
  if (previous?.team && !previous.team.form || followUp || homeDraft || alternateDate || pending.some(x=>possiblePurchase(x.body))) return null
  if (c.settings.collect && await firstAdGreeting(db,a,turns,c.settings.adIds)) return null
  // A direct acceptance is a deterministic transaction. Never delegate it to AI.
  const diary=await slots(db)
  if (previous?.reply && acceptedWindow(t.body,previous.reply,diary,c.settings.location)) return null
  const text=pending.map(x=>x.body).join('\n')
  if (jobQuestion({text,previous:previous?.reply??'',settings:c.settings,facts:applicantFacts(turns),diary,acknowledged:t.acknowledged})) return null
  const proposed=plan(a,turns,c.settings,diary,undefined,c)
  if ('routine' in proposed && proposed.routine) return null
  if (unresolved(proposed) && reviewStatus(a,turns,c)==='eligible' && resumeQuestion(turns,c.settings,diary)) return null
  const candidate=unresolved(proposed) ? reviewCandidate(a,turns,c) : null
  const check=candidate && await sameExchange(db,a,turns,true) ? {...candidate,a,turns,settings:c.settings,diary} : null
  if (!check && !await sameExchange(db,a,turns)) return null
  const background=resuming && unresolved(proposed)
    ? {turns,settings:c.settings,diary,source:backgroundSource(a,c)} : null
  if (previous?.team && !check && !background) return null
  return {messages:previous?.team ? null : dialogueMessages(turns),check,background}
}

export async function contextForReading(db:Client,id:string,inbound:string) {
  return (await readingWork(db,id,inbound))?.messages ?? null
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
  // A second opinion has one scope and no route to consent, an invitation
  // or a different planner. All channel evidence is rebuilt under lock.
  if (automatic && (request.held || t?.reason===HELD_REVIEW || t?.reason===HELD_CHECKED)) {
    if (!request.held || t?.inbound_id!==request.inbound || request.interpretation || request.review ||
        request.background || request.channel || request.followup) return null
    const held=heldCandidate(a,turns,c,'claim')
    if (!held || held.source!==request.held.source ||
        !await correctionScope(db,false,()=>heldInbox(db,a,t,ownerOf(a),!preview))) return null
    const text=reviewedReply(held.input,request.held.result,
      {vehicle:null,licence:null,home:null,availability:null},c.settings,[])
    if (!text || text.length>1500 || turns.some(x=>x.reply?.includes(text))) return null
    const peers=await db.query(a.channel==='whatsapp'
      ? `select id,direction,body from public.whatsapp_messages where phone_number_id=$1 and wa_id=$2 and created_at>=$3 limit 2`
      : `select mid as id,direction,body from public.messenger_messages where page_id=$1 and psid=$2 and created_at>=$3 limit 2`,
      [ownerOf(a),a.contact,t.received])
    if (peers.rows.length!==1 || peers.rows[0].direction!=='in' || peers.rows[0].id!==t.inbound_id ||
        peers.rows[0].body!==t.body) return null
    return {actor:null,applicant:a,inbound:t.inbound_id,text,booking:null,personalLimit:PERSONAL_BASE}
  }
  // A rule can authorize only a first-turn clarification. Recheck the
  // immutable binding, live rule and original under the same claim lock.
  if (automatic && (t?.storedReason===LIVE_OPENING || t?.storedReason===LIVE_HELD)) {
    if (turns.length!==1 || t.inbound_id!==request.inbound || request.channel || request.background ||
        request.interpretation || request.followup || request.review || t.storedReason!==LIVE_OPENING ||
        !await correctionScope(db,false,async()=>await confirmOpening(db,a,t,ownerOf(a),preview) &&
          await sameExchange(db,a,turns,true))) return null
    return {actor:null,applicant:a,inbound:t.inbound_id,text:clarifyRider,booking:null,
      personalLimit:PERSONAL_BASE,liveOpening:true}
  }
  if (automatic && await hasOpeningBinding(db,a,t)) return null
  // A standalone rider FAQ can only use the private queue. Neither a
  // model nor the ordinary intake planner can reuse the question as consent.
  if (automatic && riderQuestion(turns) && t.reason!==PRIVATE_REVIEW) return null
  if (automatic && t?.reason===PRIVATE_REVIEW) {
    if (t.inbound_id!==request.inbound || request.channel || request.background || request.interpretation ||
        request.followup || request.review) return null
    if (a.channel==='whatsapp' && turns.length===1 && isWorkCorrection(t.body)) {
      const verified=await correctionScope(db,false,async()=>await confirmCorrection(db,a,t,ownerOf(a),!preview) &&
        await sameExchange(db,a,turns,true))
      if (!verified) return null
      return {actor:null,applicant:a,inbound:t.inbound_id,text:clarifyRider,booking:null,personalLimit:PERSONAL_BASE}
    }
    const windows=await slots(db)
    const action=privateAnswer(a,turns,c,windows,true)
    if (riderQuestion(turns)) {
      if (!action || !t.riderFaq || !await correctionScope(db,false,()=>heldInbox(db,a,t,ownerOf(a),!preview)) ||
          !await sameExchange(db,a,turns,true,0,'plain',1)) return null
      return {actor:null,applicant:a,inbound:t.inbound_id,text:action.draft,booking:null,personalLimit:PERSONAL_BASE}
    }
    const proof=t.privateProof==='file' && t.body==='[Attachment]'?'attachment':'plain'
    if (!action) {
      const alternative=originalAnswer(a,turns,c,windows,true)
      if (!alternative || !await currentEvidence(db,ownerOf(a),a.contact!,alternative.proof)) return null
      const superseded=turns.slice(1,alternative.proof.count).filter(x=>x.reason===attachmentHold).map(x=>x.inbound_id)
      return {actor:null,applicant:a,inbound:t.inbound_id,text:alternative.draft,booking:null,personalLimit:PERSONAL_BASE,superseded}
    }
    if (t.uploadIntake) {
      if (!await confirmUpload(db,ownerOf(a),a.contact!,a.channel,t.uploadIntake)) return null
    } else if (t.overlap) {
      if (!await confirmOverlap(db,ownerOf(a),a.contact!,turns)) return null
    } else if (t.noticeOpening) {
      const ids=t.noticeOpening.notices.slice().reverse()
      const rows=await db.query(`select m.mid,m.body,m.direction,m.created_at,(${captureSql}) as capture
        from public.messenger_messages m where m.page_id=$1 and m.psid=$2
        order by m.created_at desc,m.mid desc limit 5`,[ownerOf(a),a.contact])
      if (rows.rows.length!==ids.length+turns.length || rows.rows.some((m,i)=>i<ids.length
        ? !m.capture || m.mid!==ids[i]
        : m.direction!=='in' || m.mid!==turns[i-ids.length].inbound_id ||
          m.body!==turns[i-ids.length].body || +m.created_at!==+turns[i-ids.length].received)) return null
    } else if (t.workPair) {
      // Recheck both IDs, original texts and the absence of any third
      // message under the claim lock. Never use the tie for a booking.
      const pair=await db.query(`select id,body,created_at,direction from public.whatsapp_messages
        where phone_number_id=$1 and wa_id=$2 order by created_at desc,id desc limit 3`,[ownerOf(a),a.contact])
      if (pair.rows.length!==2 || pair.rows.some((m,i)=>m.id!==turns[i].inbound_id ||
          m.direction!=='in' || m.body!==turns[i].body || +m.created_at!==+t.received)) return null
    } else if (!await sameExchange(db,a,action.history,false,0,proof,action.count)) return null
    const superseded=turns.slice(1,action.count).filter(x=>x.reason===attachmentHold || x.reason===PRIVATE_REVIEW)
      .map(x=>x.inbound_id)
    return {actor:null,applicant:a,inbound:t.inbound_id,text:action.draft,booking:null,personalLimit:PERSONAL_BASE,superseded}
  }
  if (automatic && (t?.reason===CHANNEL_REVIEW || request.channel)) {
    if (!t || t.inbound_id!==request.inbound || request.background || request.interpretation ||
        request.review || request.followup) return null
    const diary=await slots(db)
    const action=channelAction(a,turns,c,diary,true)
    if (!action || (action.kind==='reader')!==!!request.channel) return null
    const text=action.kind==='clarify' ? action.draft :
      request.channel?.source===backgroundSource(a,c)
        ? channelReply(action.input,c.settings,diary,request.channel.result) : null
    if (!text?.trim() || text.length>1500 || turns.some(x=>x.reply===text) ||
        !await sameExchange(db,a,action.history,false,0,action.history[0].channelProof)) return null
    return {actor:null,applicant:a,inbound:t.inbound_id,text,booking:null,personalLimit:PERSONAL_BASE}
  }
  const resuming=automatic && reviewing(t?.reason)
  const contextual=automatic && t?.reason===FOLLOWUP
  const contextualDiary=contextual ? await slots(db) : null
  const action=contextualDiary ? contextualAction(a,turns,c,contextualDiary,true) : null
  if (contextual) {
    if (!action || request.background || request.interpretation || request.review) return null
    t.reason=null
  } else if (resuming) {
    if (reviewStatus(a,turns,c,true)!=='eligible') return null
    t.reason=null
  }
  const queued=t?.reason===WAITING && !t.claimed && !t.status && !t.outbound_id && !t.sent_at && !t.restricted && !t.resolved
  const expected=queued?t.reply:null
  // A saved draft cannot replace the channel proof that allowed it.
  if (queued && t.body==='Yes i do hold a valid one' && turns[1]?.reply?.endsWith('Do you currently have a valid driving licence?') &&
      !t.verifiedLicenceQuote) return null
  if (queued) {t.reason=null; t.reply=null}
  if (automatic && (t?.status || t?.claimed || t?.sent_at || t?.outbound_id || t?.team || t?.restricted || t?.resolved)) return null
  if (automatic && (!t || t.inbound_id!==request.inbound || c.settings.mode!=='automatic' ||
    t.received<=c.mode_since || Date.now()-t.received.getTime()>(queued||resuming||preview?maxWait:10*60000) || a.owner_id)) return null
  const interpretation=automatic?request.interpretation:undefined
  if (interpretation && interpretation.source!==JSON.stringify(dialogueMessages(turns))) return null
  const diary=contextualDiary??await slots(db)
  // Recheck the registered source at reservation time. All normal controls
  // still apply, including staff ownership, newer messages and send limits.
  const greeting = automatic && !action && !interpretation && c.settings.intake === 'open' && c.settings.collect
    ? await firstAdGreeting(db,a,turns,c.settings.adIds) : null
  if (automatic && !greeting && turns.length===1 && isRecruitmentApplyPrompt(t.body)) return null
  const p=plan(a,turns,c.settings,diary,greeting ?? interpretation?.reading,c)
  const weekdayPair=action?.kind==='accept' && action.weekday && t.weekdayPair
  const {pending,previous}=weekdayPair ? {pending:[turns[1],t],previous:turns[2]} : conversation(turns)
  if (automatic && pending.some(x=>possiblePurchase(x.body))) return null
  const pair=automatic && yesAfterOk(pending,previous,c.mode_since)
  const dated=action?.kind==='accept' && action.weekday && (weekdayPair || pending.length===1)
    ? weekdayAcceptance(turns,diary,c.settings.location) : null
  const booking=automatic && p.open && !t.reason && !t.verifiedIntakeQuote && !a.slot_id && a.stage==='new' &&
    c.settings.intake==='open' && c.settings.collect && previous?.reply && !previous.team &&
    pending.length<=3 && (pending.length===1 || !pending.some(x=>isCertificateAcceptance(x.body))) &&
    (dated || pair || pending.every(x=>acceptedWindow(x.body,previous.reply,diary,c.settings.location))) &&
    !previous.resolved && !turns.some(x=>!x.resolved && (x.reason || x.restricted || x.status==='sending'))
      ? dated ?? acceptedWindow(t.body,previous.reply,diary,c.settings.location) : null
  let reviewed:string|null=null
  if (automatic && (action || request.followup)) {
    // The model cannot return or override an appointment. The original
    // consent path above must independently accept the exact live offer.
    if (!action || (action.kind==='accept')!==!!booking ||
        (action.kind==='reader')!==!!request.followup) return null
    if (action.kind==='answer') reviewed=action.draft
    if (action.kind==='reader') {
      if (!request.followup || request.followup.source!==backgroundSource(a,c)) return null
      reviewed=followupReply(action.history,c.settings,diary,request.followup.result)
      if (!reviewed) return null
    }
  }
  if (automatic && request.background) {
    if (!resuming || booking || greeting || interpretation || request.review || !unresolved(p) ||
        request.background.source!==backgroundSource(a,c)) return null
    reviewed=backgroundReply(turns,c.settings,diary,request.background.result)
    if (!reviewed) return null
  }
  if (automatic && request.review) {
    if (queued || booking || greeting || !unresolved(p) || !unresolved(plan(a,turns,c.settings,diary))) return null
    const check=reviewCandidate(a,turns,c)
    if (!check || check.source!==request.review.source) return null
    reviewed=reviewedReply(check.input,request.review.result,check.prior,c.settings,diary)
    if (!reviewed) return null
  }
  if (automatic && !booking && !reviewed && !interpretation?.reading && unresolved(p) &&
      reviewStatus(a,turns,c)==='eligible') reviewed=resumeQuestion(turns,c.settings,diary)
  if (automatic && !booking && !reviewed && (!p.automatic || !p.draft)) return null
  if (!p.open || !t || !a.contact || a.channel==='manual' || (a.owner_id && a.owner_id!==actor?.id)) {
    return conflict('Check the latest message and who is handling this application.')
  }
  const text=automatic?(booking ? withWorkRegionPrompt(booking.reply) : reviewed??p.draft):request.text
  if (resuming && text && turns.some(x=>x.status==='sent' && x.reply===text)) return null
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
  const visitHandoff = 'verifyVisitOrigin' in p && p.verifyVisitOrigin === true
  if (automatic && 'verifyOpening' in p && p.verifyOpening && (turns.length!==1 || booking || reviewed ||
      !await verifiedOpening(db,{channel:a.channel,owner:ownerOf(a),contact:a.contact,
        id:t.inbound_id,body:t.body,created_at:t.received}))) return null
  if (automatic && visitHandoff && pending.some(turn => turn.received <= c.mode_since)) return null
  if (automatic && (!await sameExchange(db,a,turns,visitHandoff || !!request.review || pair && !!booking,
      dated ? 1 : 'checkPrior' in p ? p.checkPrior : 0,undefined,weekdayPair ? 2 : 0) || (expected && expected!==text))) return null
  if (automatic && isDirectRiderPayQuestion(t.body)) {
    const target={owner:ownerOf(a),contact:a.contact,id:t.inbound_id,body:t.body,created_at:t.received}
    if (a.channel!=='whatsapp' || !(await verifiedRiderPayQuestions(db,[target],'reserve')).has(t.inbound_id)) return null
  }
  const offerText=booking ? previous?.reply ?? '' : text
  const followUpOffer = isFollowUpInvitation(offerText) || !!offeredInterview(offerText,diary,c.settings.location)
  const personalLimit = PERSONAL_BASE + Number(followUpOffer) + Number(!!booking)
  return {actor,applicant:a,inbound:t.inbound_id,text,booking,personalLimit}
}

export async function previewRecovery(db:Client,id:string,inbound:string) {
  const next=await proposal(db,id,{inbound},true)
  return next ? {text:next.text,appointment:next.booking?.slot.id??null} : null
}

const heldUnavailable='The private review could not start. Check the original conversation before replying.'

// Both public comments and private replies hold recruitment.control during
// reservation. A failed live ledger query aborts the transaction.
async function hasCapacity(db:Client,id:string,personalLimit:number) {
  const comments=process.env.VERCEL_ENV==='production'?jobCommentUsageSql:'0'
  const counts=(await db.query(`select (count(*)+${comments})::int as hourly,count(*) filter(where applicant_id=$1)::int as personal
    from recruitment.turns where claimed>clock_timestamp()-interval '1 hour'`,[id])).rows[0]
  return counts.hourly<HOURLY_REPLY_LIMIT && counts.personal<personalLimit
}

async function beginHeldCheck(db:Client,id:string,inbound:string,source:string) {
  const c=await control(db,true), a=await byId(db,id)
  const turns=(await recentTurns(db,id)).get(id)??[], t=turns[0]
  if (!t || t.inbound_id!==inbound || t.reason!==HELD_REVIEW) return false
  const held=heldCandidate(a,turns,c,'read')
  let allowed=false
  if (held && held.source===source) {
    if (!await hasCapacity(db,id,PERSONAL_BASE)) return false
    const owner=ownerOf(a)
    const state=await correctionScope(db,'defer',async()=>{
      if (await heldInbox(db,a,t,owner,true)) return 'ready'
      // Staff looking at the conversation temporarily own the next reply.
      // A pause, changed thread or competing send still blocks the attempt.
      const active=await db.query(`select 1 from public.inbox_ai_agent_presence
        where thread_key=$1 and seen_at>=clock_timestamp()-$2::int*interval '1 millisecond' limit 1`,
        [[a.channel,owner,a.contact].join(':'),PRESENCE_WINDOW_MS])
      return active.rows.length?'defer':'blocked'
    })
    if (state==='defer') return false
    allowed=state==='ready'
  }
  // Only an actual start consumes the model attempt. A permanent block
  // stays with staff. Never replace a different worker's newer marker.
  const row=await db.query(`update recruitment.turns t set reason=$4 where applicant_id=$1
    and inbound_id=$2 and reason=$3 and status is null and claimed is null and reply is null
    and not restricted and not resolved and sent_at is null and outbound_id is null
    and not exists(select from recruitment.turns n where n.applicant_id=t.applicant_id
      and n.inbound_id<>t.inbound_id and n.received>=t.received) returning inbound_id`,
    [id,inbound,HELD_REVIEW,allowed?HELD_CHECKED:heldUnavailable])
  return allowed && row.rows.length===1
}

export async function reserve(db:Client,id:string,request:Manual|Automatic):Promise<Claim|null> {
  const next=await proposal(db,id,request,false)
  if (!next) {
    if ('inbound' in request) await db.query(`update recruitment.turns t set reply=null,
      reason=case when reason=$15 then $16 when reason=$13 then $14 when reason=$11 then $12 when reason=$9 then $10 when reason=$7 then $8 when reason in ($4,$6) then $5 else 'Review this conversation before replying.' end
      where applicant_id=$1 and inbound_id=$2 and reason in ($3,$4,$6,$7,$9,$11,$13,$15) and status is null and claimed is null and not resolved
        and (reason<>$11 or not exists(select from recruitment.turns n where n.applicant_id=t.applicant_id
          and n.inbound_id<>t.inbound_id and n.received>=t.received and not ${workPairCandidateSql}))`,
      [id,request.inbound,WAITING,RECHECK,CHECKED,RECHECK_QUOTE,FOLLOWUP,FOLLOWUP_HELD,CHANNEL_REVIEW,CHANNEL_HELD,PRIVATE_REVIEW,PRIVATE_HELD,LIVE_OPENING,LIVE_HELD,HELD_REVIEW,heldUnavailable])
    return null
  }
  const {actor,applicant:a,inbound,text,booking,personalLimit}=next
  if ('inbound' in request) {
    // Five regular replies. A window opened after intake can still get one
    // invitation and its explicit acceptance, both within the shared cap.
    if (!await hasCapacity(db,id,personalLimit)) {
      // Live openings are already queued with their non-transferable marker.
      if (!('liveOpening' in next)) await waitForCapacity(db,id,inbound,text)
      return null
    }
  }
  const updated=await db.query(`update recruitment.turns set claimed=clock_timestamp(),status='sending',reply=$3,reason=null
    where channel=$1 and inbound_id=$2 and status is null and resolved=false returning inbound_id`,[a.channel,inbound,text])
  if (!updated.rows.length) return conflict()
  // These lines belong to this one verified answer. A superseded queue
  // marker must not block the next message. Never clear an attempted send.
  if ('superseded' in next && next.superseded?.length) {
    const cleared=await db.query(`update recruitment.turns set reason=null where applicant_id=$1 and inbound_id=any($2::text[])
      and reason in ($3,$4) and claimed is null and status is null and sent_at is null and outbound_id is null
      and reply is null and not resolved and not restricted returning inbound_id`,[id,next.superseded,attachmentHold,PRIVATE_REVIEW])
    if (cleared.rows.length!==next.superseded.length) return conflict()
  }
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
    const work=await transaction(db=>readingWork(db,id,inbound),true)
    if (work?.held) {
      // Consume the marker before calling the model. Concurrent scans,
      // abstention, timeout and a crash all leave a non-retryable hold.
      const won=await transaction(db=>beginHeldCheck(db,id,inbound,work.held.source))
      if (!won) return
      const result=await secondReview(work.held.input)
      if (!result) return
      request={inbound,held:{source:work.held.source,result}}
    } else {
      const channel=work?.channel
      const checked=channel && await channelCheck(channel.turns,channel.settings,channel.diary)
      const followup=work?.followup
      const decision=followup && await followupCheck(followup.turns,followup.settings,followup.diary)
      const background=work?.background
      const verdict=background && await backgroundCheck(background.turns,background.settings,background.diary)
      const messages=!verdict && work?.messages
      const interpretation=messages ? {source:JSON.stringify(messages),reading:await understandRecruitment(messages)} : undefined
      request=checked ? {inbound,channel:{source:channel.source,result:checked}}
        : decision ? {inbound,followup:{source:followup.source,result:decision}}
        : verdict ? {inbound,background:{source:background.source,result:verdict}} : {inbound,interpretation}
      const check=work?.check
      if (!verdict && check && (!interpretation?.reading || unresolved(plan(check.a,check.turns,check.settings,check.diary,interpretation.reading)))) {
        const result=await secondReview(check.input)
        if (result) request.review={source:check.source,result}
      }
    }
  }
  const claim=await transaction(db=>reserve(db,id,request))
  if (!claim) return
  // Commit the one-shot claim before the network request. Never retry an uncertain outcome.
  const outbound=await transmit(claim).catch(()=>null)
  await transaction(db=>settle(db,claim,outbound))
  if (!outbound) throw new RecruitmentError('Send unconfirmed. Check the original conversation before any further reply.',502)
}
