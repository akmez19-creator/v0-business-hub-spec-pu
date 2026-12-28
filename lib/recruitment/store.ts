import 'server-only'
import type { Client } from 'pg'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { RecruitmentError } from './validation'
import { todayInMauritius } from '../business-date'
import { bookable } from './contract'
import { planRecruitmentReply } from './routing'
import { explainReview, INTAKE_RECEIPTS } from './application'
import { applicantFacts, conversation } from './conversation'
import { heldCandidate } from './held-question'
import { HELD_REVIEW, HELD_CHECKED, workPairCandidateSql, LIVE_OPENING, PRIVATE_REVIEW, PRIVATE_HELD, CHANNEL_REVIEW, CHANNEL_HELD, attachmentHold, CHECKED, FOLLOWUP, FOLLOWUP_HELD, HOURLY_REPLY_LIMIT, PERSONAL_BASE, RECHECK, RECHECK_QUOTE, WAITING, maxWait, reviewing } from './pending'
import { verifiedClosing } from './verified-closings'
import { licenceContinuation } from './licence-continuation'
import { privateAnswer, isTentativeVisit, isLaterInterviewRequest } from './private-answer'
import { attachmentRef } from './attachment-ref'
import { writtenSummary } from './application-events'
import { originalAnswer } from './received-application'
import { channelAction } from './channel-action'
import { contextualAction } from './context-reply'
import { reviewStatus } from './review-status'
import { channelHistory, isFollowUpTurn, type ReplyEvidence } from './channel-history'
import { LEGACY_STAFF_FORM, staffFormReply } from './staff-form'
import { riderQuestion } from './rider-faq'
import { roleQuestion } from './role-questions'
import { continuationQuestion } from './continuation-questions'
import { routineReply, reviewAfterReply } from './follow-up-replies'
import { interviewSummary } from './interview-summary'
import { jobQuestion, intakeQuestions, interviewLanguage, payAnswer } from './questions'
import { clarifyRider, explicitRiderEnquiry, jobInterestClue, newRoutingTurn, riderRateQuestion } from './rider-intent'
import { nextVisitOffer } from './visit-questions'
import { alternateDateReply, windowText } from './invitations'
import { workRegionResponse, workRegions } from './work-regions'
import type { Reading } from './understand'
import type { Applicant, Command, Desk, Role, Settings, Slot, Stage } from './contract'

export type Actor = { id: string, name: string, role: Role }
export type Control = { revision: number, settings: Settings, installed_at: Date, last_scan: Date, mode_since: Date }
export type RecordRow = {
  id: string, name: string, stage: Stage, slot_id: string|null, details: string, owner_id: string|null,
  owner_name: string|null, contact: string | null, business: Applicant['business'], channel: Applicant['channel'], updated_at: Date
}
export type Turn = {
  riderFaq?:boolean
  heldEvidence?:import('./held-question').HeldEvidence
  hasUpload?:boolean
  displayEvent?:{kind?:'edit'|'removed'|'reaction'|'file',text:string,available?:boolean}
  contactAfterOffer?:boolean
  shiftExchange?:boolean
  receivedApplication?:import('./received-application').Evidence
  uploadIntake?:import('./upload-intake').UploadIntake
  overlap?:boolean
  noticeOpening?:import('./capture-notice').NoticeOpening
  workPair?:boolean
  staffCheck?:string
  staffReceipts?:import('./staff-receipts').Receipts
  routineQuestion?:import('./routine-question').RoutineQuestion
  repeatGreeting?:boolean
  repeatedOffer?:boolean
  privateProof?:'text'|'file'
  correctedAnswer?: string
  channelProof?: 'plain'|'attachment'|'quoted'
  verificationNote?: string
  sourceCheck?: Applicant['sourceCheck']
  recentExchange?: boolean
  weekdayPair?: boolean
  verifiedIntakeQuote?: boolean
  storedReason?: string|null
  reviewProof?: 'direct' | 'registered' | 'failed'
  unsafeHistory?: boolean
  verifiedJobSource?:boolean
  verifiedLicenceQuote?:boolean
  team?: {id:string, at:Date, form:boolean, delivered:boolean}
  inbound_id: string, received: Date, body: string, restricted: boolean, reason: string|null,
  resolved: boolean, status: Applicant['sendStatus'], claimed: Date|null, sent_at: Date|null, reply: string|null
  outbound_id: string|null, acknowledged: boolean
}
export const closed = (s: Stage) => s === 'hired' || s === 'withdrawn' || s === 'declined'
export const deny = () => { throw new RecruitmentError('You do not have permission for this action.',403) }
export const conflict = (msg='Another update was saved. Refresh before trying again.'): never => { throw new RecruitmentError(msg,409) }

export async function transaction<T>(run:(db: Client)=>Promise<T>, readOnly=false): Promise<T> {
  const db = await connectInboxDatabase()
  try {
    await db.query(readOnly ? 'begin isolation level repeatable read read only' : 'begin')
    await db.query("set local lock_timeout='3s'")
    await db.query("set local statement_timeout='8s'")
    const result = await run(db)
    await db.query('commit')
    return result
  } catch (e) {
    await db.query('rollback').catch(()=>{})
    throw e
  } finally { await db.end().catch(()=>{}) }
}
export async function actorFor(db:Client, id:string, write=false):Promise<Actor> {
  const row=(await db.query(`select id,role,name from public.profiles where id=$1 and approved is true and role in ('admin','storekeeper') ${write?'for share':''}`,[id])).rows[0]
  if (!row) return deny()
  return {id:row.id,name:row.name || row.role,role:row.role}
}
export async function control(db:Client, lock=false):Promise<Control> {
  // Window ends belong to the diary. Keep this private map outside the editable AI settings.
  const row = (await db.query(`select revision,settings-'interviewWindows' as settings,installed_at,last_scan,mode_since
    from recruitment.control where singleton`+(lock?' for update':''))).rows[0]
  if (!row) throw new RecruitmentError('Recruitment is not set up yet.',503)
  return row
}
export async function audit(db:Client, actor:Actor|null, action:string, id?:string) {
  await db.query(`with change as (update recruitment.control set revision=revision+1 where singleton returning revision)
    insert into recruitment.activity(revision,actor_id,actor,action,subject_id)
    select revision,$1,$2,$3,$4 from change`,[actor?.id??null,actor?.name??'Recruitment',action,id??null])
}
export async function slots(db:Client):Promise<Slot[]> {
  const rows = (await db.query(`select s.*,count(a.id)::int as booked,
    (select settings->'interviewWindows'->(s.id::text) from recruitment.control where singleton) as window_info
    from recruitment.slots s
    left join recruitment.applicants a on a.slot_id=s.id and a.stage in ('scheduled','attended','missed','hired')
    group by s.id order by starts`)).rows
  return rows.map(s=>({id:s.id,start:s.starts.toISOString(),...(s.window_info?.end?{end:s.window_info.end}:{}),
    ...(s.window_info?.end && s.window_info?.autoInvite===true?{autoInvite:true}:{}),
    capacity:s.capacity,booked:s.booked,paused:s.paused}))
}
export async function byId(db:Client,id:string):Promise<RecordRow> {
  return (await db.query('select * from recruitment.applicants where id=$1',[id])).rows[0] ?? conflict('Application not found.')
}
export async function recentTurns(db:Client, id?:string|string[], evidence?:Map<string,ReplyEvidence>):Promise<Map<string,Turn[]>> {
  // Check the whole application for an earlier receipt, even beyond the 12 visible turns.
  const rows=(await db.query(`select t.*, exists(select from recruitment.turns u where u.applicant_id=a.id
    and not u.resolved and (u.restricted or u.status in ('unknown','failed','sending'))) as "unsafeHistory",
    exists(select from recruitment.turns r where r.applicant_id=a.id
    and r.status='sent' and exists(select from unnest($2::text[]) receipt where starts_with(r.reply,receipt))) as acknowledged
    from recruitment.applicants a cross join lateral (
    select * from recruitment.turns where applicant_id=a.id order by received desc,inbound_id desc limit 12
  ) t where ($1::uuid[] is null or a.id=any($1::uuid[])) order by t.received desc,t.inbound_id desc`,
    [typeof id==='string'?[id]:id??null,INTAKE_RECEIPTS])).rows
  const result = new Map<string,Turn[]>()
  for (const row of rows) {
    row.storedReason=row.reason
    const list = result.get(row.applicant_id)??[]
    list.push(row); result.set(row.applicant_id,list)
  }
  // A newer message supersedes a reply which never went out. It must not
  // become a permanent staff hold or part of the applicant's history.
  for (const history of result.values()) for (const prior of history.slice(1)) {
    if (prior.reason!==PRIVATE_REVIEW && prior.reason!==CHANNEL_REVIEW && (prior.reason===WAITING || reviewing(prior.reason) || prior.reason===CHECKED || prior.reason===FOLLOWUP_HELD) &&
        !prior.status && !prior.claimed && history[0].received>prior.received) {prior.reason=null;prior.reply=null}
  }
  // A delivered answer on the old form/terms path must not block a new
  // application reply. Keep real staff, delivery and mixed-message holds.
  for (const history of result.values()) for (const prior of history.slice(1)) {
    if (prior.status==='sent' && prior.reply && prior.outbound_id && prior.sent_at &&
        !prior.resolved && !prior.restricted && history[0].received>prior.sent_at &&
        prior.reason && prior.reason===reviewAfterReply(prior.reply)) prior.reason=null
  }
  await channelHistory(db,result,evidence)
  return result
}
export function plan(a:RecordRow, turns:Turn[], settings:Settings, diary:Slot[], reading?:Reading|null, controls?:Control) {
  const t=turns[0]
  const empty = {draft:null, reason:null, automatic:false, open:false}
  if (!t || t.resolved || closed(a.stage)) return empty
  if ((t.receivedApplication || t.staffReceipts || t.noticeOpening || t.overlap || t.uploadIntake) && t.reason===PRIVATE_REVIEW && !t.status) return {...empty,reason:PRIVATE_REVIEW}
  if (t.team && (!t.status || t.status==='sent')) {
    if (t.team.form) return empty
    return {...empty,reason:t.staffCheck??'A reply outside Recruitment needs checking in the original conversation.'}
  }
  if (t.status) {
    const stale = t.status==='sending' && t.claimed && Date.now()-t.claimed.getTime()>180000
    return {...empty,reason:stale?'Send unconfirmed. Check the conversation before any further action.':t.reason}
  }
  if (t.restricted) return {...empty,reason:t.reason}
  const age=Date.now()-t.received.getTime()
  if (age<0 || age>=86_400_000) return {...empty,reason:'Reply window closed. Check the original channel before following up.'}
  if (t.reason===PRIVATE_REVIEW) return {...empty,reason:PRIVATE_REVIEW}
  if (turns.slice(1).some(x=>!x.resolved && (x.reason || x.restricted || x.status==='sending'))) {
    return {...empty,open:true,reason:'Review earlier recruitment messages before replying.'}
  }
  if (a.owner_id || settings.mode==='paused' || t.reason) return {...empty,open:true,reason:t.reason??'Waiting for a staff reply.'}
  if (settings.mode==='automatic' && riderQuestion(turns)) {
    return {...empty,open:true,reason:'Check the original rider question before replying.',routine:true}
  }
  const slot = diary.find(s=>bookable(s) && Date.parse(s.start)>Date.now()+3600000)
  const window = diary.find(s=>s.autoInvite && s.end && bookable(s) && Date.parse(s.start)>Date.now()+3600000)
  const licence=controls && !reading && licenceContinuation(a,turns,controls,diary)
  if (licence) return {open:true,draft:licence,automatic:true,reason:null,routine:true}
  const {pending,previous,followUp,homeDraft,alternateDate}=conversation(turns)
  // A tentative visit or a request for a later time must not restart
  // intake. The verified worker compares the offer to the current diary.
  if (settings.mode==='automatic' && a.stage==='new' && !a.slot_id && previous?.status==='sent' &&
      previous.reply && !previous.team && (pending.length===1 && isTentativeVisit(t.body,previous.reply,diary,settings.location) ||
        isLaterInterviewRequest(pending.map(x=>x.body),previous.reply,diary,settings.location)))
    return {...empty,reason:'Check the latest invitation and available interview times.',routine:true}
  const facts=applicantFacts(turns)
  const text=pending.map(x=>x.body).join('\n')
  if (controls && !reading && !previous && turns.length===1 && !t.acknowledged && !t.unsafeHistory &&
      !t.hasUpload && !a.owner_name && !a.slot_id && !a.details && a.stage==='new' && a.channel!=='manual' &&
      t.received>controls.mode_since && newRoutingTurn(t.received) && settings.intake==='open' &&
      settings.mode==='automatic' && settings.collect && settings.faq && jobInterestClue(text)) {
    if (!explicitRiderEnquiry(text)) return {open:true,draft:clarifyRider,automatic:true,reason:null,routine:true,verifyOpening:true}
    const lang=interviewLanguage(text,'')
    const start=riderRateQuestion(text) ? payAnswer(settings.rate,facts.vehicle,lang) :
      lang==='fr'?'Merci pour votre intérêt pour le poste de livreur.' :
      lang==='mfe'?'Mersi pou ou lintere pou travay livreur.' : 'Thanks for your interest in rider recruitment.'
    const next=intakeQuestions(facts,lang).slice(0,2).join(' ')
    if (start && next) return {open:true,draft:start+' '+next,automatic:true,reason:null,routine:true,verifyOpening:true}
  }
  const routine=()=>a.stage==='new' && !a.slot_id && !a.details && !reading && !t.acknowledged &&
    !turns.some(x=>x.reply && /interview|entretien/i.test(x.reply)) && !previous?.resolved
    ? routineReply({bodies:pending.map(x=>x.body),previous:previous?.reply??null,staffForm:!!previous?.team?.form,
      facts,settings,acknowledged:t.acknowledged,hasNotes:!!a.details,window}) : null
  if (previous?.team) {
    // Only the verified questionnaire can start a new intake. Preserve the
    // same seven-day history and eight-message channel check as the sender.
    const form=previous.team
    const eligible=form.form && form.delivered && form.at>previous.received &&
      t.received.getTime()-previous.received.getTime()<7*86400_000 &&
      !previous.resolved && !t.acknowledged && a.stage==='new' && !a.slot_id && !a.details && !reading &&
      !turns.some(x=>x.reply && /interview|entretien/i.test(x.reply)) &&
      pending.length>0 && pending.length<=8 && t.received.getTime()-pending[0].received.getTime()<=60_000 &&
      pending.every((x,i)=>!x.team && !x.claimed && !x.sent_at && !x.outbound_id &&
        x.received>(i ? pending[i-1].received : form.at))
    const answer=eligible && settings.collect && !turns.some(x=>x.resolved || x.status && x.status!=='sent')
      ? roleQuestion(text,LEGACY_STAFF_FORM,facts,settings) : null
    const draft=eligible ? answer ?? staffFormReply({text:pending.map(x=>x.body),settings,window,diary}) ?? routine() : null
    return {open:true,draft,automatic:!!draft && settings.mode==='automatic',
      reason:draft?null:'Review the reply to the team’s message before continuing.'}
  }
  if (!reading && !a.details && !a.slot_id && a.stage==='new' && !a.owner_name && a.channel!=='manual' &&
      settings.intake==='open' && settings.collect && settings.faq) {
    const alternative=nextVisitOffer(turns,pending,previous,diary,settings.location)
    if (alternative) return {open:true,draft:alternative,automatic:settings.mode==='automatic',reason:null,routine:true,verifyVisitOrigin:true}
    const reply=continuationQuestion({turns,previous,pending,facts,settings,diary})
    if (reply) return {open:true,...reply,automatic:settings.mode==='automatic',reason:null,routine:true}
  }
  if (homeDraft || alternateDate) {
    const eligible=a.stage==='new' && !a.slot_id && settings.intake==='open' && settings.collect && reading?.intent!=='staff'
    const draft=eligible ? homeDraft ?? (settings.faq && previous?.reply
      ? alternateDateReply(previous.reply,diary,settings.location) : null) : null
    return {open:true,draft,automatic:!!draft && settings.mode==='automatic',
      reason:draft?null:alternateDate?'Check the original invitation and available dates.':'Check the applicant’s area with them.'}
  }
  if (followUp && previous?.reply && a.stage==='new' && !a.slot_id) {
    const draft=settings.intake==='open' && settings.collect && settings.faq && reading?.intent!=='staff'
      ? explainReview(followUp,previous.reply,window,settings.location) : null
    return {open:true,draft,automatic:!!draft && settings.mode==='automatic',
      reason:draft?null:'Check the application and the latest question.'}
  }
  const booked=a.stage==='scheduled' && a.slot_id?diary.find(s=>s.id===a.slot_id):undefined
  if (booked?.end && Date.parse(booked.end)>Date.now() && !a.owner_name && a.channel!=='manual' &&
      settings.intake==='open' && settings.collect && previous?.reply && !reading) {
    const preference=workRegionResponse(turns)
    if (preference && previous.reply.split('\n')[0].endsWith(windowText(booked,preference.language)+'.'))
      return {open:true,draft:preference.draft,automatic:settings.mode==='automatic',reason:null,verifyVisitOrigin:true}
  }
  if ((a.stage==='new'&&!a.slot_id) || booked) {
    const draft=jobQuestion({text,previous:previous?.reply??'',facts,settings,diary,booked,acknowledged:t.acknowledged,reading})
    if (draft) return {open:true,draft,automatic:settings.mode==='automatic',reason:null}
  }
  const extra=routine()
  if (extra) return {open:true,draft:extra,automatic:settings.mode==='automatic',reason:null,routine:true}
  const result=planRecruitmentReply({text,settings,stage:a.stage,slot:a.stage==='shortlisted'?slot:null,
    facts,
    name:a.name, details:a.details, lastReply:previous?.reply, acknowledged:t.acknowledged,reading,window,
    history:turns.filter(x=>!x.restricted && !x.reason && t.received.getTime()-x.received.getTime()<7*86400_000).map(x=>x.body).reverse()})
  return {...result,open:true,automatic:result.automatic && settings.mode==='automatic' && !t.reason && !result.reason}
}
function wantsLaterTime(turns:Turn[],diary:Slot[],settings:Settings) {
  const i=turns.findIndex(t=>t.status==='sent')
  const prompt=turns[i]?.reply
  return i>0 && i<=2 && !!prompt && !turns[i].team &&
    isLaterInterviewRequest(turns.slice(0,i).reverse().map(x=>x.body),prompt,diary,settings.location)
}
// A previously held comment can be claimed much later than its creation.
// Use the same rolling allowance for the dashboard, sweep and reservations.
export const jobCommentUsageSql=`(select count(*) from public.inbox_ai_agent_actions where channel='comment'
  and assist->>'jobComment'='true' and greatest(created_at,decided_at)>clock_timestamp()-interval '1 hour')`

async function hourlyUsage(db:Client):Promise<number> {
  // Legacy read-only installations may have no Sales ledger. A live
  // reservation, unlike this estimate, always requires the ledger.
  const live=process.env.VERCEL_ENV==='production'
  const linked=live && (await db.query("select to_regclass('public.inbox_ai_agent_actions') is not null as linked")).rows[0]?.linked
  return (await db.query(`select (count(*)+${linked?jobCommentUsageSql:'0'})::int as used from recruitment.turns
    where claimed>clock_timestamp()-interval '1 hour'`)).rows[0].used
}
export async function readDesk(db:Client, actor:Actor):Promise<Desk> {
  const evidence=new Map<string,ReplyEvidence>()
  const c=await control(db), diary=await slots(db), turns=await recentTurns(db,undefined,evidence)
  const rows = (await db.query<RecordRow>('select * from recruitment.applicants order by updated_at desc,id')).rows
  const used=await hourlyUsage(db)
  const capacity={used,limit:HOURLY_REPLY_LIMIT,queued:0}
  const background={lastScan:c.last_scan.toISOString(),enabled:c.settings.mode==='automatic' &&
    c.settings.intake==='open' && c.settings.collect,queued:0,checked:0}
  const applicants=rows.map((a):Applicant=>{
    const history=turns.get(a.id)??[], last=history[0], p=plan(a,history,c.settings,diary,undefined,c)
    const verified=evidence.get(a.id)
    const finished=(verified==='finished' || verifiedClosing(a,history,diary,c.settings)) &&
      !a.owner_id && !p.draft && !last?.team
    const staffAnswered=verified==='staffAnswered' && !a.owner_id && !a.owner_name && !a.details &&
      !last?.resolved && !last?.restricted && !last?.unsafeHistory && a.stage==='new' && !a.slot_id && !p.draft
    let reason=finished || staffAnswered ? null : verified==='failed'
      ? 'WhatsApp reported a failed send. Check the original conversation.'
      : p.reason===CHECKED ? 'Automatic review ended without a verified reply.' : p.reason
    if (reason===LIVE_OPENING) reason=WAITING
    if (reason===WAITING || reviewing(reason)) {
      const age=Date.now()-last.received.getTime()
      if (c.settings.mode==='automatic' && !a.owner_id && !last.status && !last.restricted && !last.claimed &&
          !last.sent_at && !last.outbound_id && last.received>c.mode_since && age>=0 && age<maxWait &&
          (!reviewing(reason) || (background.enabled && ((a.stage==='new' && !a.slot_id) ||
            ((reason===FOLLOWUP || reason===PRIVATE_REVIEW) && a.stage==='scheduled' && !!a.slot_id)))) &&
          (!history[1] || history[1].received<last.received || (reason===PRIVATE_REVIEW && last.workPair))) capacity.queued++
      else reason='No longer queued. Check the latest conversation before replying.'
    }
    const messages:Applicant['messages']=[]
    for (const t of history.slice().reverse()) {
      if (!isFollowUpTurn(t)) {
        const event=t.restricted?undefined:t.displayEvent
        messages.push({direction:'in',text:event?.text??t.body,at:t.received.toISOString(),
          ...(event?.kind?{eventKind:event.kind}:{}),
          ...(actor.role==='admin' && event?.kind==='file' && event.available
            ? {attachmentRef:attachmentRef(a.id,a.channel,t.inbound_id,t.received)}:{})})
      }
      for (const ack of t.staffReceipts??[]) messages.push({direction:'out',at:ack.at.toISOString(),text:ack.body})
      if (t.reply && t.sent_at) messages.push({direction:'out',text:t.reply,at:t.sent_at.toISOString()})
      if (t.team?.form) messages.push({direction:'out',at:t.team.at.toISOString(),text:'The team sent the rider application form outside Recruitment.'})
      if (staffAnswered && t===last && t.team?.delivered && !history.some(x=>x.outbound_id===t.team?.id)) messages.push({direction:'out',at:t.team.at.toISOString(),text:'A recruitment reply was verified in the original conversation.'})
    }
    const mine=a.owner_id===actor.id
    // A team form can be a real reply even when the AI did not send it.
    // Historic receipt notes stay on the record without inflating the pending count.
    const replyState:Applicant['replyState']=!last ? 'other'
      : verified==='failed' ? 'review'
      : finished ? 'finished'
      : staffAnswered ? 'answered'
      : verified==='answered' && !a.owner_id && !last.team ? 'answered'
      : reason===WAITING || reviewing(reason) ? 'queued'
      : last.status==='sending' && !reason ? 'sending'
      : !last.resolved && (reason || p.draft || p.open || last.status==='failed' || last.status==='unknown') ? 'review'
      : (last.status==='sent' && last.sent_at && last.outbound_id) || (last.team?.delivered && last.team.form) ? 'answered'
      : 'other'
    const later=replyState==='review' && wantsLaterTime(history,diary,c.settings)
    const aiReview=replyState!=='review' ? undefined : later || riderQuestion(history)
      ? privateAnswer(a,history,c,diary) ? 'eligible' : 'channel'
      : contextualAction(a,history,c,diary) || privateAnswer(a,history,c,diary) || originalAnswer(a,history,c,diary) || channelAction(a,history,c,diary)
        ? 'eligible' : reviewStatus(a,history,c)
    if (later && last.privateProof && aiReview==='channel' && !a.owner_id && !last.team && a.stage==='new')
      reason='Later interview time requested. Check the calendar for a suitable open window.'
    if (aiReview==='eligible' && (last.reason===CHECKED || last.reason===attachmentHold || last.privateProof || last.uploadIntake || last.overlap || last.noticeOpening || last.shiftExchange || last.staffReceipts || last.receivedApplication)) reason='Ready for a follow-up check.'
    // This route is background-only. A verified candidate can still be
    // paused in the shared inbox, so never enable the manual retry button.
    if (replyState==='review' && aiReview!=='eligible' && !later && last?.heldEvidence &&
        last.received>c.mode_since && Date.now()-+last.received<maxWait && heldCandidate(a,history,c,'queue'))
      reason='The latest private question can be checked in the background when the inbox and sending capacity allow.'
    if (replyState==='queued' && reviewing(reason)) background.queued++
    const reviewedWithoutReply=replyState==='review' && aiReview!=='eligible' &&
      (last.reason===CHECKED || last.reason===FOLLOWUP_HELD || last.reason===CHANNEL_HELD || last.reason===PRIVATE_HELD || last.reason===HELD_CHECKED)
    if (reviewedWithoutReply) background.checked++
    return {replyState,aiReview,...(reviewedWithoutReply?{reviewedWithoutReply:true as const}:{}),...(replyState==='review' && last?.sourceCheck ? {sourceCheck:last.sourceCheck} : {}),id:a.id,name:a.name,business:a.business,channel:a.channel,stage:a.stage,slotId:a.slot_id,
      ...(actor.role==='admin' && replyState==='review' && last?.verificationNote &&
        (aiReview==='unclear' || aiReview==='channel' || aiReview==='closed') ? {verificationNote:last.verificationNote}:{}),
      workRegions:a.slot_id && a.channel!=='manual' ? workRegions(history) : undefined,
      ...(a.channel==='manual'?{}:writtenSummary(history)),
      details:a.details,intake:a.channel==='manual'?undefined:applicantFacts(history),owner:a.owner_name,mine,messages,sendStatus:verified==='failed'?'failed':last?.status??null,
      lastAt:(last?.team?.at??last?.received??a.updated_at).toISOString(),draft:p.draft,reason,
      canReply:!finished && p.open && (!a.owner_id || mine)}
  })
  const activity=(await db.query('select actor,at,action from recruitment.activity order by revision desc limit 100')).rows
    .map(row=>({actor:row.actor,at:row.at.toISOString(),action:row.action}))
  const interviews=rows.some(r=>r.channel!=='manual')
    ? await interviewSummary(db,diary,c.settings.location)
    : {invited:0,booked:0,responded:0,awaiting:0,before:0}
  return {role:actor.role, revision:c.revision,settings:c.settings,slots:diary,applicants,activity,capacity,interviews,background}
}

// Queue only the exact, still unanswered turn the server can verify. This
// transaction never transmits a message or reserves an interview.
export async function continueAI(db:Client,actor:Actor,cmd:Extract<Command,{type:'continueAI'}>) {
  if (actor.role!=='admin') return deny()
  const c=await control(db,true)
  if (c.revision!==cmd.revision) return conflict()
  const entries=await queueVerified(db,c,cmd.ids,cmd.ids.length)
  const queued=entries.length,skipped=cmd.ids.length-queued
  if (queued) await audit(db,actor,`Continue with AI · ${queued} queued · ${skipped} skipped`)
  return {queued,skipped}
}

// The button and worker share the same lock. The earlier no-send marker
// can enter the new pass once, only for an independently supported action.
async function queueVerified(db:Client,c:Control,ids:string[],limit:number,background=false) {
  if (!ids.length || !limit) return []
  const histories=await recentTurns(db,ids)
  const diary=await slots(db)
  const rows=await db.query<RecordRow>('select * from recruitment.applicants where id=any($1::uuid[])',[ids])
  const byId=new Map(rows.rows.map(a=>[a.id,a]))
  const targets=ids.flatMap(id=>{
    const a=byId.get(id.toLowerCase())
    if (!a) return []
    const turns=histories.get(a.id)??[]
    if (verifiedClosing(a,turns,diary,c.settings)) return []
    const later=wantsLaterTime(turns,diary,c.settings)
    const faq=riderQuestion(turns)
    const followup=!faq && !later && !!contextualAction(a,turns,c,diary)
    // The additional response path cannot book a visit or replace consent.
    const direct=!followup && !!(privateAnswer(a,turns,c,diary) || !faq && originalAnswer(a,turns,c,diary))
    if ((later || faq) && !direct) return []
    const regular=!followup && !direct && reviewStatus(a,turns,c)==='eligible'
    const channel_review=!followup && !direct && !regular && !!channelAction(a,turns,c,diary)
    const held=background && !followup && !direct && !regular && !channel_review && heldCandidate(a,turns,c,'queue')
    if (!followup && !direct && !regular && !channel_review && !held) return []
    const t=turns[0]
    const peer=direct && t.workPair ? turns[1].inbound_id : null
    return [{id:a.id,inbound:t.inbound_id,body:t.body,held:!!held,missing:held && held.proof.inbound!==t.inbound_id ? held.proof : null,peer,quoted:!!t.verifiedIntakeQuote,reason:t.storedReason,followup,direct,channel_review}]
  }).slice(0,limit)
  if (!targets.length) return []
  // A staff receipt is outside Recruitment. The ordinary scanner can
  // therefore miss the next question. Record just that verified inbound
  // against its existing application, never a new contact or older form.
  const recovered:{id:string,inbound:string}[]=[]
  for (const target of targets) {
    const q=target.missing
    if (!q) continue
    const result=await db.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
      select a.channel,$2,a.id,$3,$4,$5 from recruitment.applicants a
      where a.id=$1 and a.channel='whatsapp' and a.stage='new' and a.slot_id is null
      and a.owner_id is null and a.owner_name is null and a.details=''
      and not exists(select from recruitment.turns n where n.applicant_id=a.id and n.received>=$3)
      on conflict do nothing returning applicant_id as id,inbound_id as inbound`,[target.id,q.inbound,q.received,q.body,HELD_REVIEW])
    recovered.push(...result.rows)
  }
  const existing=targets.filter(x=>!x.missing)
  if (!existing.length) return recovered
  const updated=await db.query<{id:string,inbound:string}>(`update recruitment.turns t set reason=case when x.held then $11 when x.direct then $8 when x.channel_review then $7 when x.followup then $5 when x.quoted then $3 else $2 end
    from jsonb_to_recordset($1::jsonb) x(id uuid,inbound text,body text,held boolean,peer text,quoted boolean,reason text,followup boolean,channel_review boolean,direct boolean), recruitment.applicants a
    where t.applicant_id=x.id and t.inbound_id=x.inbound and t.body=x.body
      and a.id=x.id and a.channel=t.channel and a.channel in ('whatsapp','messenger')
      and a.owner_id is null and a.owner_name is null and a.details=''
      and ((a.stage='new' and a.slot_id is null) or ((x.followup or x.direct) and a.stage='scheduled' and a.slot_id is not null))
      and t.reason is not distinct from x.reason and (t.reason is null or ((x.quoted or x.channel_review) and t.reason=$4)
        or ((x.followup or x.channel_review) and t.reason=$6) or (x.direct and t.reason in ($4,$6,$9,$10)) or (x.held and t.reason in ($6,$9,$10,$12)))
      and t.reply is null and t.status is null and t.claimed is null
      and t.sent_at is null and t.outbound_id is null and not t.resolved and not t.restricted
      and t.received>now()-interval '23 hours 50 minutes' and t.received<now()
      and not exists(select from recruitment.turns n where n.applicant_id=a.id
        and n.inbound_id<>t.inbound_id and n.received>=t.received
        and not (x.direct and x.peer is not null and n.inbound_id=x.peer and n.received=t.received))
    returning t.applicant_id as id,t.inbound_id as inbound`,[JSON.stringify(existing),RECHECK,RECHECK_QUOTE,attachmentHold,FOLLOWUP,CHECKED,CHANNEL_REVIEW,PRIVATE_REVIEW,FOLLOWUP_HELD,CHANNEL_HELD,HELD_REVIEW,PRIVATE_HELD])
  return [...updated.rows,...recovered]
}

// One bounded sweep per minute. Give the live path two minutes to collect
// split answers. A long list of blocked conversations must not starve others.
export async function backgroundQueue(db:Client,active:string[]) {
  if (process.env.VERCEL_ENV!=='production') return []
  const c=await control(db,true)
  if (c.settings.mode!=='automatic' || c.settings.intake!=='open' || !c.settings.collect) return []
  const used=await hourlyUsage(db)
  const limit=Math.min(12,HOURLY_REPLY_LIMIT-used)
  if (limit<=0) return []
  const width=120
  const candidates=await db.query<{id:string}>(`with candidates as (
    select a.id, row_number() over(order by t.received,a.id)-1 as seq, count(*) over() as total
    from recruitment.applicants a
    join recruitment.turns t on a.id=t.applicant_id and a.channel=t.channel
    where ((a.stage='new' and a.slot_id is null) or (a.stage='scheduled' and a.slot_id is not null))
      and a.channel in ('messenger','whatsapp') and a.contact is not null
      and a.owner_id is null and a.owner_name is null and a.details=''
      and not (a.id=any($1::uuid[])) and t.received>$2 and t.received<now()-interval '2 minutes'
      and t.received>now()-interval '23 hours 50 minutes'
      and (t.reason is null or t.reason in ($3,$5,$6,$7,$8)) and t.status is null
      and t.sent_at is null and t.outbound_id is null and t.claimed is null and t.reply is null
      and not t.restricted and not t.resolved
      and not exists(select from recruitment.turns n where n.applicant_id=a.id and
        ((n.inbound_id<>t.inbound_id and n.received>=t.received and not ${workPairCandidateSql})
        or (not n.resolved and (n.restricted or n.status in ('unknown','failed','sending')))))
      and (select count(*) from recruitment.turns p where p.applicant_id=a.id and p.claimed>now()-interval '1 hour')<$4
    ) select id from candidates order by
      case when total<=$9 then seq else (seq+total-($10::bigint % total)) % total end limit $9`,
    [active,c.mode_since,attachmentHold,PERSONAL_BASE,CHECKED,FOLLOWUP_HELD,CHANNEL_HELD,PRIVATE_HELD,width,
      Math.floor(Date.now()/60000)*width])
  const entries=await queueVerified(db,c,candidates.rows.map(r=>r.id),limit,true)
  if (entries.length) await audit(db,null,`Background AI · ${entries.length} queued for review`)
  return entries
}

const slotDate=(start:string)=>new Date(start).toLocaleString('en-GB',{timeZone:'Indian/Mauritius',dateStyle:'medium',timeStyle:'short'})
export async function change(db:Client, actor:Actor, cmd:Exclude<Command,{type:'reply'|'continueAI'}>) {
  const admin=actor.role==='admin'
  if ((cmd.type==='settings' || cmd.type==='pause') && !admin) return deny()
  const c=await control(db,true)
  if (cmd.type!=='pause' && cmd.revision!==c.revision) return conflict()
  if (cmd.type==='pause' || cmd.type==='settings') {
    const s=cmd.type==='pause'?{...c.settings,mode:'paused' as const}:cmd.settings
    if (s.invite&&!s.location && cmd.type!=='pause') throw new RecruitmentError('Add the interview location before enabling invitations.')
    await db.query('update recruitment.control set settings=settings || $1::jsonb, mode_since=clock_timestamp() where singleton',[JSON.stringify(s)])
    return audit(db,actor,cmd.type==='pause'?'Paused recruitment replies':`Applications ${s.intake} · AI ${s.mode} · Rs ${s.rate} · ${s.adIds.length} ad IDs`)
  }
  if (cmd.type==='createWindow') {
    if (cmd.autoInvite && !admin) return deny()
    if (cmd.autoInvite && !c.settings.location.trim()) return conflict('Save the interview location in Controls before enabling automatic invitations.')
    const start=new Date(cmd.start), end=new Date(cmd.end)
    if (!(start.getTime()>Date.now() && end>start && todayInMauritius(start)===todayInMauritius(end)))
      return conflict('Choose a future start and a later end on the same day in Mauritius.')
    // The existing slots table requires a positive capacity. Its placeholder is
    // ignored for windows. The slot and end time are saved in one transaction.
    const added=await db.query('insert into recruitment.slots(starts,capacity) values($1,1) on conflict do nothing returning id',[start])
    if (!added.rows[0]) return conflict('That interview time already exists.')
    const id=added.rows[0].id
    await db.query(`update recruitment.control set settings=jsonb_set(settings,'{interviewWindows}',
      coalesce(settings->'interviewWindows','{}'::jsonb) || jsonb_build_object($1::text,$2::jsonb)) where singleton`,
      [id,JSON.stringify({end:end.toISOString(),autoInvite:cmd.autoInvite===true})])
    return audit(db,actor,'Opened interview window '+slotDate(cmd.start)+' to '+slotDate(cmd.end)+' · No limit'+
      (cmd.autoInvite?' · Automatic invitations and booking on agreement':''),id)
  }
  if (cmd.type==='createSlot') {
    if (!(Date.parse(cmd.start)>Date.now())) return conflict('Choose a future interview time.')
    const added=await db.query('insert into recruitment.slots(starts,capacity) values($1,$2) on conflict do nothing returning id',[cmd.start,cmd.capacity])
    if (!added.rows[0]) return conflict('That interview time already exists.')
    return audit(db,actor,'Opened '+slotDate(cmd.start)+' · '+cmd.capacity+' places',added.rows[0].id)
  }
  if (cmd.type==='add') {
    const a=(await db.query(`insert into recruitment.applicants(name,details,business,channel) values ($1,$2,$3,'manual') returning id`,
      [cmd.name,cmd.details,cmd.business])).rows[0]
    return audit(db,actor,'Added '+cmd.name,a.id)
  }
  if (cmd.type==='windowState') {
    const slot=(await slots(db)).find(s=>s.id===cmd.id)
    if (!slot?.end || Date.parse(slot.end)<=Date.now()) return conflict('Choose an interview window that has not ended.')
    await db.query('update recruitment.slots set paused=$2 where id=$1',[cmd.id,cmd.paused])
    return audit(db,actor,(cmd.paused?'Paused':'Reopened')+' interview window '+slotDate(slot.start),cmd.id)
  }
  if (cmd.type==='slot') {
    const slot=(await slots(db)).find(s=>s.id===cmd.id)
    if (!slot || slot.end || Date.parse(slot.start)<=Date.now() || cmd.capacity<slot.booked) return conflict('Check the time and the number of reserved places.')
    await db.query('update recruitment.slots set capacity=$2,paused=$3 where id=$1',[cmd.id,cmd.capacity,cmd.paused])
    return audit(db,actor,slotDate(slot.start)+' · '+cmd.capacity+' places'+(cmd.paused?' · Paused':' · Open'),cmd.id)
  }
  const a=await byId(db,cmd.id)
  if (a.owner_id && a.owner_id!==actor.id && !(cmd.type==='take' && admin)) return conflict('Another team member is handling this application.')
  const update=async (sql:string,values:unknown[],action:string)=>{
    await db.query('update recruitment.applicants set updated_at=now(), '+sql+' where id=$1',[a.id,...values])
    await audit(db,actor,a.name+' · '+action,a.id)
  }
  if (cmd.type==='release') return update('owner_id=null, owner_name=null',[],'Returned to review')
  if (cmd.type==='resolve') {
    const turn=(await recentTurns(db,a.id)).get(a.id)?.[0]
    if (!turn || (turn.status==='sending' && turn.claimed && Date.now()-turn.claimed.getTime()<180000)) return conflict('Check the latest reply first.')
    await db.query('update recruitment.turns set resolved=true where applicant_id=$1 and received<=$2',[a.id,turn.received])
    return audit(db,actor,a.name+' · Follow-up checked',a.id)
  }
  if (closed(a.stage)) return conflict('This application is closed.')
  if (cmd.type==='take') return update('owner_id=$2, owner_name=$3',[actor.id,actor.name],'Taken over')
  if (cmd.type==='edit') return update('name=$2, details=$3',[cmd.name,cmd.details],'Updated application details')
  if (cmd.type==='book') {
    const slot=(await slots(db)).find(s=>s.id===cmd.slotId)
    if (a.stage==='attended' || !slot || !bookable(slot))
      return conflict('Choose a future interview with a free place.')
    return update("stage='scheduled',slot_id=$2",[slot.id],'Interview booked for '+slotDate(slot.start))
  }
  if (cmd.type==='stage') {
    const s=cmd.stage
    if (!admin && ['hired','declined','shortlisted'].includes(s)) return deny()
    if (s==='attended'||s==='missed') {
      const slot=(await slots(db)).find(x=>x.id===a.slot_id)
      if (a.stage!=='scheduled'||!slot||Date.parse(slot.start)>Date.now()) return conflict('Verify attendance only once the interview starts.')
      if (s==='missed' && slot.end && Date.parse(slot.end)>Date.now()) return conflict('Wait until the interview window ends to mark a missed visit.')
    } else if (s==='hired') {
      if (a.stage!=='attended') return conflict('Check attendance before hiring.')
    } else if (s!=='declined' && s!=='withdrawn' && (!['waitlist','shortlisted'].includes(s) || !['new','waitlist','shortlisted','missed'].includes(a.stage))) {
      return conflict('This status does not apply. Check the appointment first.')
    }
    return update('stage=$2,slot_id=$3',[s,['attended','missed','hired'].includes(s)?a.slot_id:null],a.stage+' → '+s)
  }
  throw new RecruitmentError('Unsupported action.')
}
