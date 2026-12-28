import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import type { Turn } from './store'
import { verifiedAdTextSql } from './ad-text'
import { isWorkApplicationQuestion } from './work-pattern'
import { verifiedShiftExchange, verifiedShiftQuestionSql } from './shift-exchange'
import { verifyNoticeOpening, captureSql, captureReferralSql } from './capture-notice'
import { receivedApplication, answeredReceipt } from './received-application'
import { heldEvidence } from './held-question'
import { privateHistory, riderFaqHistory } from './private-history'
import { deferredRegionQuestions, verifiedRoutineQuestion } from './routine-question'
import { verifiedRepeatGreeting } from './repeat-greeting'
import { verifyStaffReceipts } from './staff-receipts'
import { privateMedia } from './private-media'
import { answeredExchange } from './answered-exchange'
import { finishedReactions } from './reaction-evidence'
import { verifiedCertificateEdit } from './certificate-edit'
import { verifiedEdit, splitEditHistory } from './channel-edit'
import { readerPrompt } from './channel-reader'
import { channelReviewProof } from './channel-review-proof'
import { overlappingEnquiry, answeredOverlap } from './overlapping-enquiry'
import { uploadIntake } from './upload-intake'
import { describeEvents, type ApplicationEvent } from './application-events'
import { whatsappUpload, messengerUpload } from './upload-proof'
import { outsideReceiptSql } from './outside-confirmation'
import { outsideActivity, verifiedOutsideReply } from './outside-reply'
import { formLicencePrompt } from './licence-answer'
import { CHANNEL_REVIEW, WAITING, RECHECK, RECHECK_QUOTE, CHECKED, FOLLOWUP, attachmentHold, maxWait } from './pending'
import { protectedInput } from './protected-input'
import { intakeQuestions } from './questions'
import { isFormQuestion } from './intake'
import { isRecruitmentThanks, endsRecruitmentExchange } from './closing'
import { listFacts, reviewAfterReply } from './follow-up-replies'
import { isStaffForm, staffFormFacts } from './staff-form'
import { classifyRecruitment, isDirectRiderApplication, recruitmentGreetingLanguage } from './routing'

// Check the latest two tracked exchanges when a previous attachment has
// interrupted the earlier form. This establishes the previous offer only.
// It supplies no intake facts, booking consent or permission to replay a send.
function verifiedOfferRepeat(turns:Turn[],events:Event[],tail:number) {
  const [t,question,offer]=turns
  if (!offer || !/^already (?:forward(?:ed)?|sent|provided) (?:these|the|my) details[.!]?$/i.test(t.body.trim()) ||
      question.reply!=='Thanks for the details. Do you have your own vehicle? Which town or village do you live in?' ||
      !offer.reply?.includes('You’re invited to a rider interview on ') || !events[tail]?.available ||
      turns.some(x=>x.team || x.restricted || x.resolved || x.unsafeHistory ||
        (x!==t && x.reason) || x.reviewProof==='failed' || x.status && x.status!=='sent') ||
      t.reason===attachmentHold || t.storedReason===attachmentHold || t.claimed || t.reply || t.outbound_id || t.sent_at ||
      tail<4 || +t.received-+offer.received>=86400000) return false
  const rows=events.slice(tail-4,tail+1)
  if (new Set(rows.map(e=>e.id)).size!==5 || rows.some((e,i)=>e.app!==rows[4].app ||
      !e.id || e.id.startsWith('local-') || !plain(e) || (i>0 && rows[i-1].created_at>=e.created_at))) return false
  return [offer,question,t].every((turn,i)=>{
    const e=rows[i*2], next=rows[i*2+1]
    return e.direction==='in' && e.id===turn.inbound_id && turn.body===e.body && +turn.received===+e.created_at &&
      (i===2 || (next.direction==='out' && turn.status==='sent' && turn.claimed && turn.sent_at &&
        next.id===turn.outbound_id && next.body===turn.reply && turn.received<turn.claimed &&
        turn.claimed<=next.created_at && next.created_at<=turn.sent_at && turn.sent_at<rows[i*2+2].created_at))
  })
}

// Compare the recent transcript to the original channel without importing sales
// messages into Recruitment. Only the exact team questionnaire can drive intake.
export type ReplyEvidence = 'answered' | 'finished' | 'failed' | 'staffAnswered'

type Event = ApplicationEvent & {
  adId:string|null
  page:string,capture:boolean,captureReferral:boolean,shiftQuestion:boolean,deliveryReceipt:boolean
  outsideReceipt:string|null
  rawUnavailable:boolean
  receiptOpening:boolean
  recoveredText:boolean
  verifiedDocument:boolean
  editTarget:string|null, editedBody:string|null, positiveTarget:string|null
  verifiedMedia:boolean, originalType:string, verifiedMessengerQuote:boolean
  registered:boolean
  unowned:boolean, externalProof:boolean, plainExchange:boolean
  nativeText:boolean, quoteSender:string|null
  reviewable:boolean
  available:boolean, opening:'ad'|'continuation'|null
  app:string, channel:string, quote:string|null, intact:boolean, intakeText:boolean
  id:string, direction:string, created_at:Date, body:string|null, delivered:boolean, original:boolean, failed:boolean
}

const replyReview='Reply sent. Check the requested terms or details with the applicant in the original conversation.'
const termsReview='Confirm the working terms with the applicant in the original conversation. Their question has been acknowledged.'
// Exact old replies for matching only. Never send them as templates.
const areaAnswer='You can apply here in this chat. Thanks for letting us know you’re available now. Our recruitment team has to confirm any start date. Which town do you live in, Vacoas or Quatre Bornes?'
const hoursAnswer='Thanks for explaining your schedule. I’ve noted your availability for our recruitment team to review. They’ll need to confirm which hours can work around it.'
const fuelAnswer='Thanks for asking about fuel. Our recruitment team needs to confirm this with you.'
const adGreeting='Hello! Can I get more info on this?'
const continuations=['Hello','What are your shifts?','I have my own vehicle ,can I have an appointment, thanks.']

// Keep the queue marker and proposed text for the reservation to recheck.
function queuedDraft(t:Turn) {
  return t.reason===WAITING && !!t.reply?.trim() && !t.claimed && !t.sent_at && !t.status && !t.outbound_id
}

// A duplicate webhook may leave type=unsupported while the same message ID
// has its original text. Narrow this exception to a first, two-message contact.
function verifiedContinuation(turns:Turn[], events:Event[], i:number) {
  const [last,first]=turns, current=events[i], previous=events[i-1]
  return turns.length===2 && current.available && current.channel==='whatsapp' &&
    current.opening==='continuation' && previous?.app===current.app && previous.opening==='ad' &&
    events[i-2]?.app!==current.app && events[i+1]?.app!==current.app &&
    first.inbound_id===previous.id && first.body===adGreeting && +first.received===+previous.created_at &&
    last.inbound_id===current.id && last.body===current.body && continuations.includes(last.body) &&
    +last.received===+current.created_at && last.received>first.received && +last.received-+first.received<=60_000 &&
    ((last.reason===attachmentHold && !last.reply) || queuedDraft(last)) && !first.reason &&
    turns.every(t=>!t.team && !t.status && !t.restricted && !t.resolved && !t.claimed && !t.acknowledged &&
      (t===last || !t.reply) && !t.sent_at && !t.outbound_id && (!('channel' in t) || t.channel==='whatsapp'))
}

// Only supersede a known historical acknowledgement after a verified new
// answer. Do not derive a home, availability, eligibility or consent from it.
// Keep checking the same evidence when a later intake question is answered.
function afterTerms(turns:Turn[], events:Event[], tail:number) {
  const last=turns[0], latest=events[tail]
  if (!latest.available || latest.direction!=='in' || !last || last.inbound_id!==latest.id ||
      last.status || last.team || last.claimed || last.sent_at || last.outbound_id || ((last.reason || last.reply) && !queuedDraft(last)) ||
      Date.now()<+last.received || Date.now()-+last.received>=86400_000) return
  const index=turns.findIndex(t=>t.reason===replyReview || t.reason===termsReview)
  const prior=turns[index]
  if (index<1 || !prior.sent_at || last.received<=prior.sent_at || +last.received-+prior.received>=7*86400_000 ||
      classifyRecruitment({text:prior.body,recentJob:true})!=='job' ||
      turns.some(t=>t.restricted || t.resolved || (t.status && t.status!=='sent') ||
        (t!==prior && t!==last && t.reason) || ('channel' in t && t.channel!==latest.channel))) return
  const detail=turns[index-1], formSource=turns[index+1]
  if (detail.received<=prior.sent_at) return
  const area=prior.reason===replyReview && prior.reply===areaAnswer && detail.body==='Both'
  const schedule=prior.reason===replyReview && prior.reply===hoursAnswer && detail.body==='Ok thanks' &&
    !detail.claimed && !detail.status && !detail.outbound_id && !detail.sent_at && !detail.reply &&
    turns[index-2]?.body.trim().replace(/ +/g,' ')==='But now till 10 january im on holiday so im at st pierre from morning till night'
  const fuel=prior.reason===termsReview && prior.reply===fuelAnswer && prior.body==='Concernig fuel' &&
    !!(staffFormFacts(detail.body) || listFacts(detail.body,true))
  if (!(area || schedule || fuel) || turns.some(t=>t.team && !(fuel && t===formSource && t.team.form && t.team.delivered))) return
  // Work backwards through the exact native transcript. Missing rows, extra
  // bubbles, staff activity and identical timestamps all leave the hold intact.
  let cursor=tail
  const take=()=>{
    const event=events[cursor], newer=events[cursor+1]
    cursor--
    return event?.app===latest.app && event.intact && !event.failed &&
      (!newer || newer.app!==latest.app || event.created_at<newer.created_at) ? event : null
  }
  for (const turn of turns.slice(0,index+1)) {
    if (turn!==last && !(schedule && turn===detail)) {
      const answer=take()
      if (!answer || answer.direction!=='out' || !answer.delivered || turn.status!=='sent' || !turn.sent_at ||
          answer.id!==turn.outbound_id || !turn.reply || answer.body!==turn.reply || turn.sent_at<=turn.received) return
    }
    const request=take()
    if (!request || request.direction!=='in' || request.id!==turn.inbound_id || request.body!==turn.body ||
        +request.created_at!==+turn.received || !request.original) return
  }
  const previous=events[cursor]
  if (previous?.app===latest.app && previous.created_at>=prior.received) return
  if (fuel && (!previous || previous.app!==latest.app || previous.direction!=='out' ||
      !previous.delivered || !previous.intact || !isStaffForm(previous.body??'') ||
      (formSource?.team && formSource.team.id!==previous.id))) return
  prior.reason=null
}

const legacyReceipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'

const licencePrompt='Thanks for your part-time application. I’ve noted that you have your own car. Do you currently have a valid driving licence?'
const licenceAnswer='Yes i do hold a valid one'

// Only load this proof for the exact historical exchange. Each original text
// must match its webhook, including the business sender of any quoted message.
const intakeTextSql=`
  m.direction='in' and m.status is null and m.type='text' and m.ad_id is null and m.media_id is null
  and m.ad_headline is null and to_jsonb(m)->>'error' is null and m.created_at=date_trunc('second',m.created_at)
  and m.raw->'_inbox'='{"contentSource":"webhook","receiptOnly":false,"provisionalTimestamp":false}'::jsonb
  and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
  and (m.raw-array['_inbox','from_user_id','context'])=jsonb_build_object('id',m.id,'type','text',
    'from',m.wa_id,'timestamp',extract(epoch from m.created_at)::bigint::text,'text',jsonb_build_object('body',m.body))
  and (not (m.raw ? 'context') or exists (
    select from public.whatsapp_conversations c where c.phone_number_id=m.phone_number_id and c.wa_id=m.wa_id
    and regexp_replace(c.display_phone,'[^0-9]','','g') ~ '^[0-9]{5,15}$'
    and m.raw->'context'=jsonb_build_object('id',m.raw#>>'{context,id}',
      'from',regexp_replace(c.display_phone,'[^0-9]','','g'))))`

// Verify the quoted question only. No applicant facts or interview consent
// come from this marker. The old form, receipt and question must be adjacent.
function verifiedLicenceQuote(turns:Turn[],events:Event[],tail:number) {
  const [last,thanks,request,source]=turns, current=events[tail]
  if (!current.available || current.channel!=='whatsapp' || !current.quote || last?.body!==licenceAnswer ||
      thanks?.body!=='Okay thanks' || thanks.reply!==licencePrompt || request?.reply!==legacyReceipt ||
      last.status || last.claimed || last.outbound_id || last.sent_at ||
      !((last.reason===attachmentHold && !last.reply) || queuedDraft(last)) ||
      Date.now()<+last.received || Date.now()-+last.received>=86400_000 ||
      turns.some(t=>t.restricted || t.resolved || (t.status && t.status!=='sent') ||
        (t!==last && t.reason) || (t.team && t!==source) || ('channel' in t && t.channel!=='whatsapp'))) return false
  const chain=events.slice(Math.max(0,tail-5),tail+1)
  if (chain.length!==6 || chain.some((e,i)=>e.app!==current.app || !e.intact || e.failed ||
      (i>0 && e.created_at<=chain[i-1].created_at) || (i%2===0 ? !e.delivered || e.direction!=='out' : !e.intakeText))) return false
  const [form,details,receipt,ok,prompt]=chain, previous=events[tail-6]
  const matches=(e:Event,t:Turn)=>e.id===t.inbound_id && e.body===t.body && +e.created_at===+t.received
  const sent=(e:Event,t:Turn,next:Turn)=>t.status==='sent' && e.id===t.outbound_id && e.body===t.reply &&
    !!t.claimed && !!t.sent_at && t.claimed>t.received && t.sent_at>=t.claimed && t.sent_at<next.received
  return isStaffForm(form.body??'') && (!source || (source.team?.form && source.team.delivered && source.team.id===form.id)) &&
    (previous?.app!==current.app || previous.created_at<form.created_at) && +last.received-+form.created_at<7*86400_000 &&
    matches(details,request) && (details.original || details.quote===form.id) && sent(receipt,request,thanks) &&
    matches(ok,thanks) && ok.original && sent(prompt,thanks,last) && matches(current,last) && current.quote===prompt.id
}

export function isFollowUpTurn(turn:Pick<Turn,'inbound_id'|'body'>) {
  return turn.body==='' && turn.inbound_id.startsWith('followup:')
}

// A follow-up records a second outbound, never another applicant message.
// Relate it only to the unchanged, uninterrupted channel exchange. A quote
// on the original application must be a reply to the actual staff form.
function verifiedFollowUp(turns:Turn[], receipt:Turn, events:Event[], index:number) {
  const marker=turns[turns.indexOf(receipt)-1]
  if (!marker || !isFollowUpTurn(marker) || !receipt.outbound_id ||
      marker.inbound_id!=='followup:'+receipt.outbound_id || receipt.reply!==legacyReceipt ||
      receipt.team || (receipt.reason && receipt.reason!==reviewAfterReply(legacyReceipt)) ||
      !receipt.sent_at || receipt.sent_at<=receipt.received || +marker.received!==+receipt.sent_at ||
      marker.team || marker.reason ||
      !marker.claimed || marker.claimed<=marker.received || !marker.sent_at || marker.sent_at<marker.claimed) return
  const sent=events[index], ack=events[index-1], request=events[index-2], previous=events[index-3], after=events[index+1]
  const tracked=(e:Event,t:Turn)=>e.app===sent.app && e.direction==='out' && e.delivered && e.intact &&
    t.status==='sent' && !t.restricted && !t.resolved && t.outbound_id===e.id && !!t.reply && t.reply===e.body &&
    (!('channel' in t) || t.channel===sent.channel)
  if (!request || request.app!==sent.app || request.direction!=='in' || request.id!==receipt.inbound_id ||
      request.body!==receipt.body || +request.created_at!==+receipt.received ||
      (previous?.app===sent.app && previous.created_at>=request.created_at) ||
      (!request.original && !(request.quote && previous?.app===sent.app && previous.id===request.quote &&
        previous.direction==='out' && previous.delivered && previous.intact && isStaffForm(previous.body??''))) ||
      !tracked(ack,receipt) || !tracked(sent,marker) || ack.created_at<=request.created_at ||
      sent.created_at<=ack.created_at || sent.created_at<=marker.received ||
      +sent.created_at-+request.created_at>=86400_000 ||
      (after?.app===sent.app && (after.created_at<=sent.created_at || after.created_at<=marker.sent_at))) return
  return marker
}

// For the overview only. Never change eligibility, resolve an application,
// or import unrelated channel messages into the applicant transcript.
function latestEvidence(turns: Turn[], events: Event[]): ReplyEvidence | undefined {
  const [last, previous] = turns
  const [newest, before, earlier] = events
  const matches = (event:Event|undefined, turn:Turn) => event?.direction==='in' &&
    event.id===turn.inbound_id && event.body===turn.body && +event.created_at===+turn.received
  const tracked = (event:Event, request:Event, turn:Turn) => event?.direction==='out' && event.delivered &&
    !!event.body && event.id===turn.outbound_id && event.body===turn.reply && turn.status==='sent' &&
    !!turn.sent_at && !turn.restricted && !turn.team && matches(request,turn) && event.created_at>turn.received
  if (!last || !newest || last.restricted || last.team) return
  if (last.status==='sent' && newest.id===last.outbound_id && newest.direction==='out' && newest.failed) return 'failed'
  if (last.status==='sent' && last.reason && last.reply && tracked(newest,before,last) &&
      (last.reason===reviewAfterReply(last.reply) ||
       last.reason===replyReview)) return 'answered'

  if (!previous || !newest.original || !matches(newest,last) || last.status || last.claimed || last.reason ||
      last.sent_at || last.outbound_id || last.resolved || !isRecruitmentThanks(last.body) ||
      !tracked(before,earlier,previous) || !endsRecruitmentExchange(previous.reply) ||
      !previous.sent_at || last.received<=previous.sent_at || last.received<=before.created_at ||
      +last.received-+before.created_at>=7*86400_000 ||
      turns.slice(1).some(t=>!t.resolved && (t.reason || t.restricted || (t.status && t.status!=='sent')))) return
  return 'finished'
}

// Prove only the contiguous latest exchange. This does not assert what an
// earlier ad said, supply applicant facts or accept any interview invitation.
function plain(e:Event|undefined) {
  return !!e?.id && !!e.body?.trim() && e.intact && e.plainExchange && !e.failed &&
    (e.channel!=='whatsapp' || e.nativeText) &&
    (e.direction==='out' ? e.delivered : e.reviewable && e.original)
}
// WhatsApp timestamps have second precision. Only the two opening texts
// below have the same meaning in either order. No fact or consent is taken
// from the pair. All other ties keep their existing review requirement.
function verifiedWorkPair(turns:Turn[],events:Event[],i:number) {
  const [last,other]=turns
  if (turns.length!==2 || +last.received!==+other.received || last.inbound_id===other.inbound_id ||
      events[i-2]?.app===events[i].app || events[i-1]?.app!==events[i].app ||
      events[i+1]?.app===events[i].app) return false
  const rows=[events[i],events[i-1]]
  const greeting=rows.find(e=>e.body===adGreeting)
  if (!greeting?.registered || !greeting.adId || greeting.opening!=='ad') return false
  return rows.every((e,n)=>{
    const t=turns[n]
    if (!e.available || !e.id || e.id.startsWith('local-') || e.channel!=='whatsapp' ||
        e.direction!=='in' || e.originalType!=='text' || !e.nativeText || !e.reviewable || !e.intact ||
        e.failed || e.quote || e.quoteSender || t.inbound_id!==e.id || t.body!==e.body ||
        +t.received!==+e.created_at || t.status || t.sent_at || t.reply || t.claimed || t.team ||
        t.outbound_id || t.acknowledged || t.unsafeHistory || t.resolved || t.restricted ||
        n===1 && (t.reason || t.storedReason)) return false
    return e===greeting || (isWorkApplicationQuestion(t.body) &&
      (e.registered ? e.adId===greeting.adId : !e.adId && plain(e)))
  })
}

function incoming(t:Turn,e:Event|undefined) {
  return !!e && e.direction==='in' && plain(e) && t.inbound_id===e.id && +t.received===+e.created_at &&
    t.body===e.body && !protectedInput(t.body)
}
function clearHistory(turns:Turn[],event:Event) {
  return +event.created_at<=Date.now() && turns.every((t,i)=>!t.unsafeHistory && !t.restricted && !t.resolved &&
    (!('channel' in t) || t.channel===event.channel) && (!('applicant_id' in t) || t.applicant_id===event.app) &&
    (!t.reason || (!i && (t.reason===RECHECK || t.reason===CHANNEL_REVIEW || t.reason===FOLLOWUP || t.reason===CHECKED))) &&
    (t.status ? t.status==='sent' && t.claimed && t.reply && t.sent_at && t.outbound_id &&
      t.claimed>t.received && t.sent_at>=t.claimed : !t.claimed && !t.reply && !t.sent_at && !t.outbound_id))
}
function recentExchange(turns:Turn[],events:Event[],tail:number) {
  const last=events[tail]
  if (!last.unowned || last.direction!=='in' || !clearHistory(turns,last) ||
      turns.some(t=>t.team && !(t.team.form && t.team.delivered))) return false
  const count=turns.findIndex(t=>t.status==='sent')
  if (count<1 || count>5) return false
  const scheduled=turns[count].reply?.startsWith('Thanks, your rider interview is confirmed for ')
  if (+last.created_at-+turns[count-1].received>(scheduled?180_000:60_000)) return false
  const prior=turns[count], reply=events[tail-count], request=events[tail-count-1], before=events[tail-count-2]
  if (!reply || reply.app!==last.app || reply.direction!=='out' || !plain(reply) || prior.team ||
      reply.id!==prior.outbound_id || reply.body!==prior.reply || !prior.sent_at || !request ||
      request.app!==last.app || !incoming(prior,request) || reply.created_at<=request.created_at ||
      +last.created_at-+request.created_at>=7*86400000 ||
      (before?.app===last.app && (before.created_at>=request.created_at || before.direction==='in'))) return false
  const seen=new Set([reply.id,request.id])
  if (seen.size!==2) return false
  for (let i=0;i<count;i++) {
    const e=events[tail-i]
    if (e.app!==last.app || !incoming(turns[i],e) || turns[i].team || seen.has(e.id) ||
        e.created_at<=events[tail-i-1].created_at || e.created_at<=prior.sent_at) return false
    seen.add(e.id)
  }
  return true
}

// A question suffix alone isn't proof of an intake exchange. Restrict delayed
// quotes to the complete usual intake prompts and known legacy questions.
const prefixes={
  en:['Thanks for getting in touch about rider recruitment.','Thanks for the details.',
    'You can apply right here in this chat.','Thanks for sending your rider application details.'],
  fr:['Merci de nous avoir contactés pour le recrutement de livreurs.','Merci pour ces précisions.',
    'Vous pouvez postuler directement ici.'],
  mfe:['Mersi pou ou lintere dan travay livreur.','Mersi pou sa bann detay-la.','Ou kapav aplik direk isi dan chat.'],
}
const prompts=new Set<string>()
for (const lang of ['en','fr','mfe'] as const) {
  const questions=intakeQuestions({vehicle:null,home:null,licence:null,availability:null},lang)
  for (const prefix of prefixes[lang]) {
    for (const [i,first] of questions.entries()) {
      prompts.add(prefix+' '+first)
      for (let j=i+1;j<questions.length;j++) {
        if (i===0 && j===2) continue // never pair the two yes/no prompts
        prompts.add(prefix+' '+first+' '+questions[j])
      }
    }
  }
}
// Only the server's tracked, successfully sent interview/intake prompt
// can be used. The callback tests the topic, not booking consent.
function reviewPrompt(body:string) {
  return knownPrompt(body) || readerPrompt(body) || body===formLicencePrompt ||
    /^Thanks for confirming\. Which town or village do you live in\?$/.test(body) ||
    /^(?:Thanks|Thank you|I understand|The (?:rate|previous interview time|next interview window)|You can reach our recruitment team|You’re invited to a rider interview|We’re recruiting riders|Vous pouvez postuler)/.test(body) &&
      /\b(?:recruitment|rider|driving licence|vehicle|interview|shift|work|working hours|hiring|véhicule|livreur)\b/i.test(body) &&
      !/\b(?:products?|ordered|refund|replacement|purchase|buy|complaint|stop|cancelled)\b/i.test(body)
}
function knownPrompt(body:string) {
  return prompts.has(body) ||
    (!body.startsWith('Thanks for sending your rider application details. ') && isFormQuestion(body))
}

// Display-only proof of a staff answer. A generic acknowledgment, form
// receipt, unrelated sales reply or question about different terms is not
// a response to an applicant's question. Never use this as booking consent.
function outsideAnswer(turns:Turn[],events:Event[],tail:number) {
  const [t]=turns, reply=events[tail], request=events[tail-1], before=events[tail-2]
  if (!t?.team || t.team.form || !t.team.delivered || t.status || t.reason || !clearHistory(turns,reply) ||
      !reply.available || reply.direction!=='out' || !reply.body || !reply.externalProof || !plain(reply) ||
      t.team.id!==reply.id || +t.team.at!==+reply.created_at || reply.created_at<=t.received ||
      +reply.created_at-+t.received>=86400000 || !request || request.app!==reply.app ||
      (before?.app===reply.app && (before.created_at>=request.created_at || before.direction==='in')) ||
      turns.slice(1).some(x=>x.team && !(x.team.form && x.team.delivered))) return false
  const direct=incoming(t,request)
  const ad=request.registered && request.direction==='in' && request.intact && request.reviewable &&
    !request.failed && (request.channel!=='whatsapp' || request.nativeText) &&
    request.id===t.inbound_id && request.body===t.body && +request.created_at===+t.received
  if (!direct && (!ad || protectedInput(t.body))) return false
  const source=t.body.trim()
  const opening=(ad && !!recruitmentGreetingLanguage(source)) || isDirectRiderApplication(source) ||
    /^(?:i am )?interested (?:in|for) (?:a |the )?(?:delivery )?contractor[.!]?$/i.test(source)
  const form=before?.app===reply.app && before.direction==='out' && plain(before) &&
    isStaffForm(before.body??'') && turns[1]?.team?.id===before.id &&
    !!(staffFormFacts(source) || listFacts(source,true))
  const when=/^(?:when|what time|which day) is the (?:next )?interview[?.!]?$/i.test(source)
  if (!opening && !form && !when) return false
  if ((opening || form) && knownPrompt(reply.body)) return true
  const date=/^(?:your |the )?(?:next |recruitment |rider )?interview (?:is|will be|is scheduled for) (?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: (?:at|from) (?:0?[1-9]|1[0-2])(?::[0-5]\d)? ?(?:am|pm)(?: (?:to|until) (?:(?:0?[1-9]|1[0-2])(?::[0-5]\d)? ?(?:am|pm)|noon))?)?[.!]?$/i
  return date.test(reply.body.trim()) && (!/^what time/i.test(source) || /\d/.test(reply.body))
}

// Keep the original attachment hold intact. Only the review worker can act
// on the proof, which it has to rebuild from the native thread at reservation.
function intakeQuoteCandidate(turns:Turn[],events:Event[],tail:number) {
  const [last,prior]=turns, current=events[tail], previous=events[tail-1]
  if (current.channel!=='whatsapp' || !current.available || !current.quote || !current.nativeText ||
      current.direction!=='in' || !previous || previous.app!==current.app || previous.direction!=='out' ||
      !previous.delivered || previous.id!==current.quote || !previous.body ||
      !prior || last.inbound_id!==current.id || last.reply || last.status || last.team ||
      (last.reason && last.reason!==attachmentHold && last.reason!==RECHECK_QUOTE) ||
      Date.now()<+last.received || Date.now()-+last.received>=maxWait ||
      +last.received-+previous.created_at>=86400_000 || previous.created_at<=prior.received ||
      turns.some(t=>t.restricted || t.resolved || t.unsafeHistory || (t!==last && t.reason) ||
        (t.status ? t.status!=='sent' || !t.reply || !t.sent_at || !t.outbound_id || t.sent_at<=t.received || t.sent_at>=last.received
          : t.sent_at || t.reply || t.claimed || t.outbound_id) || ('channel' in t && t.channel!=='whatsapp'))) return false
  if (prior.team) return prior.team.id===previous.id && prior.team.form && prior.team.delivered &&
    isStaffForm(previous.body) && !!(staffFormFacts(last.body) || listFacts(last.body,true))
  return prior.status==='sent' && prior.outbound_id===previous.id && prior.reply===previous.body && knownPrompt(previous.body)
}

// Fetch the business sender only for actual native reply-to candidates, in
// one batch. A quoted ID by itself cannot establish the identity of a sender.
async function verifiedQuoteSenders(db:Pick<Client,'query'>,histories:Map<string,Turn[]>,events:Event[]) {
  const staffForms=new Set(events.filter(e=>e.direction==='out' && e.externalProof && isStaffForm(e.body??''))
    .map(e=>JSON.stringify([e.app,e.id])))
  const apps=Array.from(new Set(events.filter((e,i)=>e.quote && e.nativeText && e.channel==='whatsapp' && (e.unowned || e.available) &&
    histories.get(e.app)?.some(t=>t.inbound_id===e.id) &&
    ((events[i+1]?.app!==e.app && (knownPrompt(events[i-1]?.body??'') || isStaffForm(events[i-1]?.body??''))) ||
      staffForms.has(JSON.stringify([e.app,e.quote])) || histories.get(e.app)?.some(t=>t.outbound_id===e.quote && t.reply))).map(e=>e.app)))
  if (!apps.length) return new Map<string,string>()
  const b=AUTOPILOT_BUSINESSES
  const result=await db.query<{app:string,sender:string}>(`select a.id as app,
      regexp_replace(c.display_phone,'[^0-9]','','g') as sender from recruitment.applicants a
    join public.whatsapp_conversations c on c.wa_id=a.contact and
      c.phone_number_id=case a.business when 'MBM' then $2 else $3 end
    where a.id=any($1::uuid[]) and a.channel='whatsapp'
      and regexp_replace(c.display_phone,'[^0-9]','','g') ~ '^[0-9]{5,15}$'`,
    [apps,b.made_by_moris.phoneNumberId,b.destockage.phoneNumberId])
  return new Map(result.rows.map(row=>[row.app,row.sender]))
}

// Check the full context we would reuse for a delayed reply. Every stored
// message must still be on this same private thread in this exact order.
// Unseen staff activity, a new ad, edited messages and ties fail closed.
function traceReview(turns:Turn[],events:Event[],tail:number,quoteSender?:string):Turn['reviewProof'] {
  const latest=events[tail]
  if (!latest.available || turns[0]?.status || latest.direction!=='in') return
  let i=tail
  let registered=false
  const take=()=>{
    const event=events[i--]
    if (!event || event.app!==latest.app || !event.intact || (quoteSender && (!event.nativeText ||
        (event.quote && event.quoteSender!==quoteSender))) ||
        (events[i]?.app===latest.app && events[i].created_at>=event.created_at)) return
    return event
  }
  for (const t of turns) {
    if (t.team) {
      const form=take()
      if (!t.team.form || !t.team.delivered || !form?.delivered || form.direction!=='out' ||
          form.id!==t.team.id || !isStaffForm(form.body??'')) return
    }
    if (t.status) {
      const sent=take()
      if (!sent || sent.id!==t.outbound_id || sent.direction!=='out' || sent.body!==t.reply) return
      if (!sent.delivered || sent.failed) return 'failed'
    }
    if (isFollowUpTurn(t)) continue
    const e=take()
    if (!e || !e.reviewable || e.direction!=='in' || t.inbound_id!==e.id || t.body!==e.body || +t.received!==+e.created_at) return
    if (e.registered && t===turns.at(-1)) registered=true
    else if (!e.original && !(e.quote && events[i]?.id===e.quote && events[i].direction==='out' &&
        events[i].app===latest.app && events[i].delivered && events[i].intact &&
        (t.status==='sent' || t.verifiedLicenceQuote || (t===turns[0] && quoteSender)))) return
  }
  if (events[i]?.app===latest.app && events[i].direction==='in' && +latest.created_at-+events[i].created_at<7*86400_000) return
  return registered?'registered':'direct'
}

// Staff-facing context for the current check. Never return message text,
// identifiers, filenames or provider metadata. This cannot authorise a send.
function verificationNote(turns:Turn[],rows:Event[]):string|undefined {
  const latest=rows.at(-1)
  if (!latest || !latest.unowned || turns.some(t=>t.restricted)) return
  if (rows.some(e=>e.failed)) return 'The channel recorded a failed send. Check delivery before following up.'
  if (rows.some((e,i)=>i>0 && +e.created_at===+rows[i-1].created_at))
    return 'Two events share a timestamp. Their order may affect the reply.'
  if (rows.some(e=>e.originalType==='revoke')) return 'A message was removed. Its earlier wording cannot confirm anything.'
  if (rows.some(e=>e.originalType==='edit' && !e.editTarget)) return 'An edit could not be matched to the original message.'
  if (latest.capture) return 'A Messenger lead notification is not an answer. The recruitment source and enquiry must match.'
  if (latest.direction==='out' && turns[0]?.team) {
    if (!latest.delivered || !latest.externalProof) return 'The last outside reply could not be verified against the channel.'
    if (latest.channel==='whatsapp' && !latest.deliveryReceipt) return 'WhatsApp has not confirmed delivery of the outside reply.'
    if (turns[0].staffCheck) return turns[0].staffCheck
    return 'The conversation continued outside Recruitment. Check which questions were already answered.'
  }
  if (latest.channel!=='whatsapp') return
  const original=new Map(rows.map(e=>[e.id,e]))
  for (const t of turns) {
    if (isFollowUpTurn(t)) continue
    const incoming=original.get(t.inbound_id)
    if (!incoming || incoming.direction!=='in' || +incoming.created_at!==+t.received ||
        (incoming.originalType==='text' && t.body!==incoming.body))
      return 'The application and the latest channel history do not match.'
    if (t.status==='sent') {
      const sent=original.get(t.outbound_id??'')
      if (!sent || sent.direction!=='out' || !sent.delivered || sent.body!==t.reply)
        return 'A previous Recruitment reply could not be matched to the channel.'
    }
  }
  if (rows.some(e=>e.displayFile)) return 'Files are excluded from AI replies. Only verified text can supply answers.'
  if (rows.some(e=>e.originalType==='unsupported' && !e.recoveredText && !e.receiptOpening))
    return 'WhatsApp marked an earlier message as unavailable.'
  if (rows.some(e=>e.direction==='in' && e.originalType==='text' && (!e.nativeText || !e.reviewable)))
    return 'An incoming text did not pass the original WhatsApp message checks.'
  if (rows.some(e=>e.quote || e.quoteSender)) return 'A quoted message needs a matching question and sender.'
  if (rows.some(e=>e.direction==='out' && !e.plainExchange && !e.outsideReceipt))
    return 'A previous outgoing message needs a closer check in the original chat.'
  if (turns.slice(1).some(t=>t.reason)) return 'An earlier message still has a review flag.'
  if (latest.originalType==='text') return 'No automatic response was verified for this exchange.'
}

export async function channelHistory(db:Pick<Client, 'query'>, histories: Map<string,Turn[]>, evidence?:Map<string,ReplyEvidence>) {
  if (!histories.size) return
  for (const history of histories.values()) {
    const latest=history[0]
    for (const t of history) { delete t.displayEvent; delete t.hasUpload }
    if (!latest) continue
    delete latest.heldEvidence
    delete latest.riderFaq
    delete latest.uploadIntake
    delete latest.overlap
    delete latest.noticeOpening
    delete latest.shiftExchange
    delete latest.workPair
    delete latest.staffReceipts
    delete latest.staffCheck
    delete latest.receivedApplication
    delete latest.routineQuestion
    delete latest.repeatGreeting
    delete latest.repeatedOffer
    delete latest.contactAfterOffer
    delete latest.privateProof
    delete latest.correctedAnswer
    delete latest.channelProof
    delete latest.sourceCheck
    delete latest.verificationNote
    delete latest.reviewProof
    delete latest.verifiedIntakeQuote
    delete latest.recentExchange
    delete latest.weekdayPair
  }
  const b=AUTOPILOT_BUSINESSES
  const checkLicence=[...histories.values()].some(([last,prior])=>last?.body===licenceAnswer && prior?.reply===licencePrompt)
  const events=await db.query<Event & {recovered:boolean}>(`
    select a.id as app, a.channel,
      ((a.stage='new' and a.slot_id is null) or (a.stage='scheduled' and a.slot_id is not null))
        and a.owner_id is null and a.owner_name is null and a.details='' as unowned,
      a.stage='new' and a.owner_id is null and a.owner_name is null and a.slot_id is null and a.details='' as available, e.* from recruitment.applicants a
    cross join lateral (
      (select m.id, m.direction, m.created_at, m.body,
        coalesce(m.status in ('sent','delivered','read') and m.type='text',false) as delivered,
        coalesce((${verifiedAdTextSql}),false) as recovered,
        m.status='failed' as failed,
        ${checkLicence?intakeTextSql:'false'} as "intakeText",
        case when m.direction='in' and m.status is null and m.body=any($6::text[])
          and m.created_at between now()-interval '24 hours' and now()
          and m.raw#>>'{_inbox,contentSource}'='webhook' and m.raw->>'type'='text'
          and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
          and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
          and m.created_at=date_trunc('second',m.created_at)
          and (m.raw->'_inbox')-array['contentSource','provisionalTimestamp','receiptOnly']='{}'::jsonb
          and m.raw#>'{_inbox,receiptOnly}'='false'::jsonb
          and m.raw#>'{_inbox,provisionalTimestamp}'='false'::jsonb
          and m.raw->'text'=jsonb_build_object('body',m.body)
          and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
          and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type','text','errors','unsupported','referral'])='{}'::jsonb
          and to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
          and ((m.type='unsupported' and m.raw->'unsupported'='{"type":"unknown","raw_type":"unknown"}'::jsonb and jsonb_typeof(m.raw->'errors')='array'
               and m.raw#>'{errors,0,code}'='131060'::jsonb and m.raw#>'{errors,1}' is null)
             or (m.type='text' and not (m.raw ?| array['errors','unsupported'])))
          then case when m.body=$7 and m.ad_id=m.raw#>>'{referral,source_id}' and m.raw#>>'{referral,source_type}' in ('ad','post')
              and exists(select from recruitment.control rc where rc.singleton and rc.settings->'adIds' ? m.ad_id) then 'ad'
            when m.body<>$7 and m.type='unsupported' and m.ad_id is null and to_jsonb(m)->>'ad_headline' is null
              and not (m.raw ? 'referral') then 'continuation' end
          end as opening,
        coalesce(m.raw->>'imported','false')<>'true' as intact,
        case when m.type='text' and m.raw->>'type'='text' and m.ad_id is null and m.raw->>'id'=m.id
          and m.raw->>'from'=m.wa_id and m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook'
          and coalesce(m.raw->>'imported','false')<>'true'
          and not (m.raw ?| array['referral','audio','image','video','document','contacts','location','sticker','revoke'])
          and m.raw->'context'=jsonb_build_object('id',m.raw#>>'{context,id}','from',m.raw#>>'{context,from}')
          then m.raw#>>'{context,id}' end as quote,
        m.type='text' and m.raw->>'type'='text' and m.ad_id is null and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
          and m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook'
          and coalesce(m.raw->>'imported','false')<>'true'
          and not (m.raw ?| array['context','referral','audio','image','video','document','contacts','location','sticker','revoke']) as original,
        (m.type='text' or (${verifiedAdTextSql})) and m.raw->>'type'='text' and m.raw->>'id'=m.id
          and m.raw->>'from'=m.wa_id and m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook'
          and not (m.raw ?| array['context','audio','image','video','document','contacts','location','sticker','revoke'])
          and m.ad_id=m.raw#>>'{referral,source_id}' and m.raw#>>'{referral,source_type}' in ('ad','post')
          and exists(select from recruitment.control c where c.singleton and c.settings->'adIds' ? m.ad_id) as registered,
        not (m.raw ?| array['edit','reaction','interactive','button','revoke']) and to_jsonb(m)->>'media_id' is null
          and coalesce(m.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
          and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false' as reviewable,
        to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
          and not (m.raw ?| array['edit','reaction','interactive','button','revoke','audio','image','video','document','contacts','location','sticker'])
          and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
          and case when m.direction='out' then
            m.type='text' and m.status in ('sent','delivered','read') and m.ad_id is null
            and m.raw#>'{_inbox,receipts,failed}' is null and not (m.raw ?| array['context','referral','errors','unsupported'])
            and coalesce(m.raw#>>'{_inbox,contentSource}','')<>'import'
          else
            m.status is null and m.created_at=date_trunc('second',m.created_at)
            and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
            and (m.raw->'_inbox')-array['contentSource','receiptOnly','provisionalTimestamp']='{}'::jsonb
            and m.raw->'text'=jsonb_build_object('body',m.body)
            and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
            and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type','text','context','referral','errors','unsupported'])='{}'::jsonb
            and ((m.type='text' and not (m.raw ?| array['errors','unsupported']))
              or (m.type='unsupported' and m.raw->'unsupported'='{"type":"unknown","raw_type":"unknown"}'::jsonb
                and m.raw#>'{errors,0,code}'='131060'::jsonb and m.raw#>'{errors,1}' is null))
            and case when m.ad_id is null then
              to_jsonb(m)->>'ad_headline' is null and to_jsonb(m)->>'ad_source_type' is null and
              to_jsonb(m)->>'ad_source_url' is null and to_jsonb(m)->>'ctwa_clid' is null
            else
              (to_jsonb(m)->>'ad_source_type' is null or to_jsonb(m)->>'ad_source_type'=m.raw#>>'{referral,source_type}')
              and (to_jsonb(m)->>'ad_headline' is null or to_jsonb(m)->>'ad_headline'=m.raw#>>'{referral,headline}')
            end
          end as "nativeText",m.raw#>>'{context,from}' as "quoteSender",
        m.direction='out' and m.id not like 'local-%' and
          ((m.raw#>>'{_inbox,contentSource}'='send' and m.raw->>'localSend'='true')
           or (m.raw#>>'{_inbox,contentSource}'='webhook' and m.raw->>'type'='text'
             and m.raw->>'id'=m.id and m.raw->>'to'=m.wa_id and m.raw#>>'{text,body}'=m.body)) as "externalProof",
        m.type='text' and m.id not like 'local-%' and
          not (m.raw ?| array['mediaUrl','context','referral','errors','unsupported','forwarded','is_edited'])
          and case when m.direction='out' then m.raw#>'{_inbox,receipts,failed}' is null
            and (not (m.raw ? 'id') or m.raw->>'id'=m.id)
            and (not (m.raw ? 'to') or m.raw->>'to'=m.wa_id)
            and (not (m.raw ? 'text') or m.raw->'text'=jsonb_build_object('body',m.body))
            and (not (m.raw ? 'type') or m.raw->>'type'='text')
            and (m.raw='{}'::jsonb or
              (m.raw#>>'{_inbox,contentSource}'='send' and m.raw->>'localSend'='true') or
              (m.raw#>>'{_inbox,contentSource}'='webhook' and m.raw->>'id'=m.id and m.raw->>'to'=m.wa_id and m.raw#>>'{text,body}'=m.body))
            else m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id and m.raw->>'type'='text' and
              m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook' end as "plainExchange",
        m.type as "originalType",
        case when m.direction='in' and m.type='reaction' and m.status is null and nullif(m.body,'') is null
          and m.ad_id is null and m.created_at=date_trunc('second',m.created_at)
          and to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
          and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
          and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
          and m.raw#>>'{reaction,emoji}' in ('👍','👍🏻','👍🏼','👍🏽','👍🏾','👍🏿')
          and (m.raw-array['_inbox','from_user_id'])=jsonb_build_object('id',m.id,'from',m.wa_id,'type','reaction',
            'timestamp',extract(epoch from m.created_at)::bigint::text,
            'reaction',jsonb_build_object('message_id',m.raw#>>'{reaction,message_id}','emoji',m.raw#>>'{reaction,emoji}'))
          then m.raw#>>'{reaction,message_id}' end as "positiveTarget",
        -- Confirm only the existence of a captionless, original photo or
        -- voice note. Neither its contents nor its ID leave this query.
        coalesce(m.direction='in' and m.type in ('image','audio') and m.raw->>'type'=m.type
          and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id and m.status is null
          and m.ad_id is null and nullif(m.body,'') is null and m.id not like 'local-%'
          and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
          and m.created_at=date_trunc('second',m.created_at)
          and to_jsonb(m)->>'error' is null and nullif(to_jsonb(m)->>'media_id','')=m.raw->(m.type::text)->>'id'
          and not ((m.raw->(m.type::text)) ?| array['caption','view_once','forwarded','is_forwarded','is_edited'])
          and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
          and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type',m.type::text])='{}'::jsonb,false) as "verifiedMedia",
        false as "verifiedMessengerQuote",
        -- A corrected answer must reference the exact preceding text. Do
        -- not import files, forwarded messages or other edits into intake.
        case when m.direction='in' and m.type='edit' and m.status is null and m.ad_id is null
          and nullif(m.body,'') is null and m.created_at=date_trunc('second',m.created_at)
          and to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
          and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
          and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
          and (m.raw-array['_inbox','from_user_id'])=jsonb_build_object('id',m.id,'type','edit',
            'timestamp',extract(epoch from m.created_at)::bigint::text,'from',m.wa_id,
            'edit',jsonb_build_object('original_message_id',m.raw#>>'{edit,original_message_id}',
              'message',jsonb_build_object('type','text','text',jsonb_build_object('body',m.raw#>>'{edit,message,text,body}'))))
          then m.raw#>>'{edit,original_message_id}' end as "editTarget",
        case when m.type='edit' and length(m.raw#>>'{edit,message,text,body}') between 1 and 160
          then m.raw#>>'{edit,message,text,body}' end as "editedBody",
        -- Only verify a captionless, original PDF. Never download a file or
        -- infer details from its name, and never send it to a model.
        coalesce(m.direction='in' and m.type='document' and m.status is null and m.ad_id is null
          and m.raw->>'type'='document' and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
          and m.created_at=date_trunc('second',m.created_at)
          and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
          and to_jsonb(m)->>'error' is null and nullif(to_jsonb(m)->>'media_id','')=m.raw#>>'{document,id}'
          and m.raw#>>'{document,mime_type}'='application/pdf' and m.raw#>>'{document,filename}'=m.body
          and m.body ~* '[.]pdf$' and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
          and (m.raw-array['_inbox','from_user_id','id','from','type','timestamp','document'])='{}'::jsonb
          and ((m.raw->'document')-array['filename','mime_type','sha256','id'])='{}'::jsonb,false) as "verifiedDocument",
        coalesce(m.direction='in' and m.type='unsupported' and m.ad_id is null and m.status is null
          and m.raw->>'type'='text' and m.raw->>'from'=m.wa_id and m.raw->>'id'=m.id
          and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
          and m.raw->'text'=jsonb_build_object('body',m.body)
          and m.raw->'unsupported'='{"type":"unknown","raw_type":"unknown"}'::jsonb
          and jsonb_typeof(m.raw->'errors')='array' and m.raw#>'{errors,0,code}'='131060'::jsonb
          and m.raw#>'{errors,1}' is null and nullif(m.body,'') is not null
          and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type','text','errors','unsupported'])='{}'::jsonb,
          false) as "recoveredText",m.ad_id as "adId",
        -- A registered WhatsApp ad can arrive first as an unavailable
        -- placeholder and then as text. Some callbacks omit the optional
        -- unsupported/error pair. This can verify a greeting before a
        -- questionnaire or shift enquiry, never an answer or consent.
        coalesce(m.direction='in' and m.type='unsupported' and m.status is null
          and m.body=$7 and (m.raw->'text'=jsonb_build_object('body',m.body)
            or m.raw->'text'=jsonb_build_object('body',m.body,'preview_url',false))
          and m.created_at=date_trunc('second',m.created_at)
          and to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
          and ((
            -- Use the same source check as the inbox for a recovered
            -- registered greeting. The stored message ID, body, sender,
            -- business and time still have to match the recruitment turn.
            -- A duplicate webhook can carry secondary provider metadata
            -- and a slightly later timestamp than the first placeholder.
            (${verifiedAdTextSql})
            and case when m.raw->>'timestamp' ~ '^[0-9]{10}$'
              then (m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text or
                (m.raw#>'{errors,0,code}'='131060'::jsonb and m.raw ? 'unsupported' and
                  (m.raw->>'timestamp')::bigint-extract(epoch from m.created_at) between 0 and 60))
              else false end
            and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type','text','referral','errors','unsupported','imported'])='{}'::jsonb
            and (not (m.raw ? 'imported') or m.raw->'imported'='false'::jsonb)
            and (m.raw->'_inbox')-array['contentSource','receiptOnly','provisionalTimestamp']='{}'::jsonb
            and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id') in ('string','null'))
          ) or (
          m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id and m.ad_id=m.raw#>>'{referral,source_id}'
          and m.raw#>>'{referral,source_type}' in ('ad','post')
          and exists(select from recruitment.control rc where rc.singleton and rc.settings->'adIds' ? m.ad_id)
          and (m.raw->>'type'='unsupported' and
            m.raw->'unsupported'='{"type":"unknown","raw_type":"unknown"}'::jsonb and
            jsonb_typeof(m.raw->'errors')='array' and m.raw#>'{errors,0,code}'='131060'::jsonb and m.raw#>'{errors,1}' is null)
          and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
          and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
          and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
          and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type','text','referral','errors','unsupported'])='{}'::jsonb)),
          false) as "receiptOpening", m.raw->>'type'='unsupported' as "rawUnavailable",
        (${verifiedShiftQuestionSql}) as "shiftQuestion",false as capture, null::text as page, false as "captureReferral",
        coalesce(m.status in ('delivered','read'),false) as "deliveryReceipt", (${outsideReceiptSql}) as "outsideReceipt",
        coalesce(m.type in ('image','document','audio','video','sticker'),false) as "displayFile",
        coalesce(to_jsonb(m)->>'media_id' ~ '^[0-9]+$',false) as "hasFile",
        case when m.type='edit' and length(m.raw#>>'{edit,message,text,body}') between 1 and 4000
          then m.raw#>>'{edit,message,text,body}' end as "formEdit",
        case when m.type='edit' and m.direction='in' and m.raw->>'type'='edit'
          and m.raw->>'from'=m.wa_id and m.raw->>'id'=m.id and m.raw#>>'{edit,message,type}'='text'
          and coalesce(m.raw->>'imported','false')='false' and to_jsonb(m)->>'media_id' is null
          then m.raw#>>'{edit,original_message_id}' end as "presentationTarget",
        case when m.type='revoke' then coalesce(m.raw#>>'{revoke,original_message_id}',m.raw#>>'{revoke,message_id}') end as "removalTarget",
        ${whatsappUpload} as "attachmentOnly"
        from public.whatsapp_messages m where a.channel='whatsapp'
        and m.phone_number_id=case a.business when 'MBM' then $2 else $3 end and m.wa_id=a.contact
        order by m.created_at desc,m.id desc limit 32)
      union all
      (select mid,direction,created_at,body,true,false,false,false,null,
        coalesce(raw->>'imported','false')<>'true' and raw#>'{message,is_deleted}' is null
          and raw#>'{message,attachments}' is null,
        case when raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and coalesce(raw->>'imported','false')<>'true' and raw->'referral' is null
          and not ((raw->'message') ?| array['attachments','referral','is_deleted'])
          then raw#>>'{message,reply_to,mid}' end,
        raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and coalesce(raw->>'imported','false')<>'true' and raw->'referral' is null
          and not ((raw->'message') ?| array['attachments','reply_to','referral','is_deleted']),
        raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and not ((raw->'message') ?| array['attachments','reply_to','is_deleted'])
          and (raw#>>'{referral,ad_id}' is null or raw#>>'{message,referral,ad_id}' is null
            or raw#>>'{referral,ad_id}'=raw#>>'{message,referral,ad_id}')
          and exists(select from recruitment.control c where c.singleton and
            c.settings->'adIds' ? coalesce(raw#>>'{referral,ad_id}',raw#>>'{message,referral,ad_id}')),
        (raw#>>'{recipient,id}' is null or raw#>>'{recipient,id}'=page_id)
          and coalesce(to_jsonb(m)->'attachments','null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)
          and not ((raw->'message') ?| array['is_edited','edit','is_deleted','is_echo']),false,null,
        direction='out' and raw#>>'{message,is_echo}'='true' and raw#>>'{message,mid}'=mid
          and raw#>>'{message,text}'=body and raw#>>'{sender,id}'=page_id and raw#>>'{recipient,id}'=psid,
        coalesce(to_jsonb(m)->'attachments','null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)
          and (raw is null or raw='null'::jsonb or (not (raw ?| array['referral','edit','message_edit','reaction','postback'])
            and (raw->'message' is null or not ((raw->'message') ?| array['attachments','referral','reply_to','is_edited','edit','is_deleted','reaction','quick_reply','is_forwarded']))))
          and case when direction='out' then
            raw is null or raw in ('null'::jsonb,'{}'::jsonb) or (raw#>>'{message,is_echo}'='true'
              and raw#>>'{message,mid}'=mid and raw#>>'{message,text}'=body and raw#>>'{sender,id}'=page_id and raw#>>'{recipient,id}'=psid)
            else raw#>>'{message,mid}'=mid and raw#>>'{message,text}'=body
              and raw#>>'{sender,id}'=psid and raw#>>'{recipient,id}'=page_id end
        , 'messenger'::text, null::text, false,
        coalesce(direction='in' and raw#>>'{sender,id}'=psid and raw#>>'{recipient,id}'=page_id
          and raw#>>'{message,mid}'=mid and raw#>>'{message,text}'=body
          and nullif(raw#>>'{message,reply_to,mid}','') is not null
          and raw->>'timestamp'=floor(extract(epoch from created_at)*1000)::bigint::text
          and raw->'message'=jsonb_build_object('mid',mid,'text',body,'reply_to',jsonb_build_object('mid',raw#>>'{message,reply_to,mid}'))
          and (raw-array['sender','recipient','timestamp','message'])='{}'::jsonb,false), null::text, null::text, false, false,
        coalesce(raw#>>'{referral,ad_id}',raw#>>'{message,referral,ad_id}'), false, false, false,
        (${captureSql}),m.page_id,(${captureReferralSql}),false as "deliveryReceipt",null::text as "outsideReceipt",
        coalesce(to_jsonb(m)->'attachments' not in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb) or
          raw#>'{message,attachments,0}' is not null,false),
        coalesce(to_jsonb(m)->'attachments' not in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb),false),
        null::text,null::text,null::text,${messengerUpload}
        from public.messenger_messages m
        where a.channel='messenger' and page_id=case a.business when 'MBM' then $4 else $5 end and psid=a.contact
        order by created_at desc,mid desc limit 32)
    ) e where a.id=any($1::uuid[]) order by a.id,e.created_at,e.id`,
    [[...histories.keys()],b.made_by_moris.phoneNumberId,b.destockage.phoneNumberId,b.made_by_moris.pageId,b.destockage.pageId,
      [adGreeting,...continuations],adGreeting])
  const senders=await verifiedQuoteSenders(db,histories,events.rows)
  let start=0
  let inbound:Turn|undefined, app='',lastTime=0
  const verified=new Set<Turn>()
  for (const [i,m] of events.rows.entries()) {
    if (app!==m.app) { start=i; inbound=undefined; app=m.app; lastTime=0 }
    const when=m.created_at.getTime()
    if (evidence && events.rows[i+1]?.app!==app)
      describeEvents(histories.get(app)!,events.rows.slice(start,i+1))
    if (m.direction==='in') {
      if (m.displayFile || m.hasFile) {
        const upload=histories.get(app)?.find(t=>t.inbound_id===m.id && +t.received===when)
        if (upload) upload.hasUpload=true
      }
      inbound=histories.get(app)?.find(t=>t.inbound_id===m.id && t.received.getTime()===when && t.body===m.body && !t.restricted)
      if (inbound && m.recovered && recruitmentGreetingLanguage(inbound.body) &&
          !inbound.status && inbound.reason===attachmentHold) inbound.reason=null
      if (inbound && (inbound.reason===attachmentHold || inbound.reason===WAITING) &&
          verifiedContinuation(histories.get(app)!,events.rows,i)) {
        histories.get(app)![1].verifiedJobSource=true
        if (inbound.reason===attachmentHold) inbound.reason=null
      }
    } else if (inbound && m.direction==='out' && m.id!==inbound.outbound_id) {
      // A verified Graph notification preceding the tracked answer is
      // not a staff message. Never skip a real echo or handover.
      if (m.capture && inbound.status==='sent' && inbound.claimed && inbound.claimed>m.created_at &&
          inbound.outbound_id && inbound.reply) continue
      const marker=inbound.reply===legacyReceipt && verifiedFollowUp(histories.get(app)!,inbound,events.rows,i)
      if (marker) {
        verified.add(marker)
        inbound=marker
        lastTime=when
        continue
      }
      if (inbound.team && histories.get(app)?.some(t=>isFollowUpTurn(t) && t.outbound_id===m.id)) {
        lastTime=when
        continue
      }
      if (m.channel==='whatsapp' && inbound.status==='sent' && answeredReceipt(inbound,events.rows,i)) {
        lastTime=when
        continue
      }
      if (inbound.status==='sent' && answeredOverlap(histories.get(app)!,events.rows,i)) {
        lastTime=when
        continue
      }
      const safe=m.delivered && when>lastTime && when-inbound.received.getTime()<86400000 &&
        !inbound.team && (!inbound.status || inbound.status==='sent')
      inbound.team={id:m.id,at:m.created_at,form:!!safe && isStaffForm(m.body??''),delivered:!!m.delivered}
      if (safe && events.rows[i+1]?.app!==app && overlappingEnquiry(histories.get(app)!,events.rows,i)) inbound.overlap=true
    }
    if (m.direction==='in' && events.rows[i+1]?.app!==m.app) {
      const turns=histories.get(app)!
      if (inbound && checkLicence && verifiedLicenceQuote(turns,events.rows,i)) {
        inbound.verifiedLicenceQuote=true
        if (inbound.reason===attachmentHold) inbound.reason=null
      }
      afterTerms(turns,events.rows,i)
      if (recentExchange(turns,events.rows,i)) turns[0].recentExchange=true
      // Separate proof only for two explicit answers to a repeated offer.
      // Neither a long delay nor a second YES extends ordinary exchanges.
      if (inbound && i>=4 && turns.length>=4 && m.channel==='whatsapp' && inbound===turns[0] &&
          /^yes$/i.test(inbound.body.trim()) && /^yes,? i can attend on /i.test(turns[1].body.trim()) &&
          !turns[1].status && (!turns[1].storedReason || turns[1].storedReason===CHECKED) &&
          incoming(turns[0],m) && clearHistory(turns,m) && m.created_at>turns[1].received &&
          +m.created_at-+turns[1].received<=600_000 && recentExchange(turns.slice(1),events.rows,i-1))
        turns[0].weekdayPair=true
      const quoted=senders.has(app) && intakeQuoteCandidate(turns,events.rows,i) ? senders.get(app) : undefined
      const proof=traceReview(turns,events.rows,i,quoted)
      if (proof==='failed') turns[0].reviewProof=proof
      else if (proof && (quoted || turns[0].reason!==RECHECK_QUOTE)) {
        turns[0].reviewProof=proof
        if (quoted) turns[0].verifiedIntakeQuote=true
      }
      const latest=turns[0]
      if (latest && !latest.status && m.available) {
        const held=heldEvidence(turns,events.rows.slice(start,i+1))
        if (held) latest.heldEvidence=held
      }
      if (latest && latest.inbound_id===m.id && !latest.status && latest.reviewProof!=='failed') {
        if (riderFaqHistory(turns,events.rows.slice(start,i+1))) latest.riderFaq=true
        if (verifiedWorkPair(turns,events.rows,i)) latest.workPair=true
        if (verifiedShiftExchange(turns,events.rows,i)) latest.shiftExchange=true
        if (verifiedRepeatGreeting(turns,events.rows,i,senders.get(app))) latest.repeatGreeting=true
        if (verifiedOfferRepeat(turns,events.rows,i)) latest.repeatedOffer=true
        if (latest.repeatGreeting || latest.repeatedOffer || privateHistory(turns,events.rows,i,senders.get(app),
          deferredRegionQuestions(turns) ? turns.length-1 : 0)) {
          latest.privateProof='text'
          if (turns[1]?.body==='Give me a contact number' && turns[2]?.status==='sent' &&
              /^can i come earlier like 8am\??$/i.test(latest.body.trim()) &&
              privateHistory(turns,events.rows,i,senders.get(app),2)) latest.contactAfterOffer=true
        }
        else if (privateMedia(turns,events.rows,i)) latest.privateProof='file'
      }
      const channel=channelReviewProof(turns,events.rows,i,senders.get(app),reviewPrompt)
      if (channel) turns[0].channelProof=channel
      else if (m.editTarget && turns.length>1) {
        const certificate=verifiedCertificateEdit(turns,events.rows,i)
        if (certificate) {
          turns[0].privateProof='text'
          turns[0].correctedAnswer=certificate
        }
        const correction=verifiedEdit(turns,events.rows,i)
        if (correction && (channelReviewProof(turns.slice(1),events.rows.slice(0,i),i-1,senders.get(app),reviewPrompt)==='plain' ||
            splitEditHistory(turns,events.rows,i))) {
          turns[0].correctedAnswer=correction
          turns[0].channelProof='plain'
        }
      }
    }
    if (m.capture && events.rows[i+1]?.app!==app) {
      const turns=histories.get(app)!
      if (turns[0]?.team && turns.length<=2 && i-start<=3) {
        const page=m.page
        turns[0].noticeOpening=await verifyNoticeOpening(db,turns,events.rows.slice(start,i+1),page)
        if (!turns[0].noticeOpening) turns[0].staffCheck='Messenger recorded a lead notification. Verify the original job enquiry before replying.'
      }
    }
    if (events.rows[i+1]?.app!==app && events.rows[start+4]?.body==='Will get back to you') {
      const turns=histories.get(app)!
      const why=verifyStaffReceipts(turns,events.rows.slice(start,i+1),senders.get(app))
      if (why && turns.length===2 && turns[0].team && events.rows[start+4]===m) turns[0].staffCheck=why
    }
    if (m.direction==='in' && m.channel==='whatsapp' && m.unowned && events.rows[i+1]?.app!==app) {
      const turns=histories.get(app)!
      if (turns[0] && !turns[0].status && !turns[0].team && !turns[0].correctedAnswer) {
        const proof=verifiedRoutineQuestion(turns,events.rows.slice(start,i+1),senders.get(app),!m.available)
        if (proof) turns[0].routineQuestion=proof
      }
    }
    if (m.channel==='whatsapp' && m.available && events.rows[i+1]?.app!==app) {
      const turns=histories.get(app)!
      if (turns[0] && !turns[0].status) {
        const application=receivedApplication(turns,events.rows.slice(start,i+1),senders.get(app))
        if (application) turns[0].receivedApplication=application
      }
    }
    if (m.direction==='in' && m.available && events.rows[i+1]?.app!==app) {
      const turns=histories.get(app)!
      if (turns[0] && !turns[0].status && !turns[0].team && !turns[0].receivedApplication) {
        const proof=uploadIntake(turns,events.rows.slice(start,i+1))
        if (proof) turns[0].uploadIntake=proof
      }
    }
    lastTime=when
  }
  for (const turns of histories.values()) for (const t of turns) {
    if (t.inbound_id.startsWith('followup:') && !verified.has(t) && !t.resolved && !t.reason && t.status!=='sending')
      t.reason='Check the original application and follow-up in the conversation before replying.'
  }
  if (evidence) {
    const reacted=await finishedReactions(db,histories,events.rows)
    let first=0
    for (const [i,event] of events.rows.entries()) {
      const id=event.app
      if (events.rows[i-1]?.app!==id) first=i
      if (events.rows[i+1]?.app===id) continue
      const turns=histories.get(id)??[]
      const tail=events.rows.slice(Math.max(i-2,0),i+1).reverse().filter(e=>e.app===id)
      const state=latestEvidence(turns,tail) ?? (outsideAnswer(turns,events.rows,i) ||
        verifiedOutsideReply(turns,events.rows,i) ?'staffAnswered':(reacted.has(id)||answeredExchange(turns,events.rows,i))?'finished':undefined)
      const last=turns[0]
      if (last && !state) {
        const activity=outsideActivity(turns,events.rows,i)
        if (!last.restricted && !last.unsafeHistory && !last.status && !last.resolved)
          last.verificationNote=verificationNote(turns,events.rows.slice(first,i+1))
        if (turns.some(t=>/\b(?:refund|my order|i ordered|complaint|cancel my delivery)\b/i.test(t.body))) last.sourceCheck='mixed'
        else if (last.team && !last.team.form) last.sourceCheck=activity==='receipt' ? 'receipt' :
          activity==='unverified' ? 'unverified' : activity==='interview' || activity==='intake' ? 'response' : 'activity'
        else if (last.inbound_id===event.id && event.direction==='in') {
          if (event.originalType==='edit') last.sourceCheck='edit'
          else if (event.originalType==='revoke') last.sourceCheck='removed'
          else if (last.channelProof==='attachment') last.sourceCheck='media'
          else if (event.originalType==='reaction') last.sourceCheck='reaction'
          else if (last.channelProof==='quoted' || event.quote) last.sourceCheck='quoted'
          else if (last.body==='[Attachment]') last.sourceCheck='unavailable'
          else if (turns.slice(1).some(t=>t.reason===attachmentHold)) last.sourceCheck='earlier'
          else if (last.channelProof || last.reviewProof==='registered' || last.reviewProof==='direct') last.sourceCheck='text'
        }
      }
      if (state) evidence.set(id,state)
    }
  }
  return verified
}
