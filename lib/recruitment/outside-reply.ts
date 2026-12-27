import type { Turn } from './store'
import { outsideConfirmation } from './outside-confirmation'
import { answeredAvailability } from './outside-availability'
import { isStaffForm, staffFormFacts } from './staff-form'
import { listFacts } from './follow-up-replies'
import { licenceFormFacts } from './licence-form'
import { protectedInput } from './protected-input'
import { isDirectRiderApplication, recruitmentGreetingLanguage } from './routing'
import { formLicencePrompt } from './licence-answer'
import { isInterviewDocuments } from './invitations'
import { intakeFacts } from './intake'

// Derived from the original provider rows in channelHistory, never from a
// browser, a draft or a summary. No outside text leaves this module.
export type OutsideEvent = {
  app:string, channel:string, direction:string, id:string, created_at:Date, body:string|null
  available:boolean, delivered:boolean, externalProof:boolean, nativeText:boolean
  intact:boolean, failed:boolean, plainExchange:boolean, reviewable:boolean
  original:boolean, registered:boolean, quote:string|null
  outsideReceipt?:string|null
  originalType?:string, receiptOpening?:boolean, deliveryReceipt?:boolean, adId?:string|null, quoteSender?:string|null
}

function signed(e:OutsideEvent,turn:Turn) {
  return !!turn.team?.delivered && turn.team.id===e.id && +turn.team.at===+e.created_at &&
    e.available && !!e.id && !e.id.startsWith('local-') && e.direction==='out' && e.externalProof &&
    e.delivered && !e.failed && e.intact && e.plainExchange && !!e.body?.trim() && !e.quote &&
    (e.channel==='messenger' || (e.channel==='whatsapp' && e.nativeText)) &&
    e.created_at>turn.received && +e.created_at-+turn.received<86400000 && +e.created_at<=Date.now()
}

// A real message can be a receipt, a product reply or a notice. This label
// is for diagnostics only and cannot establish that an enquiry was answered.
export type OutsideActivity='interview'|'intake'|'receipt'|'other'|'unverified'
export function outsideActivity(turns:Turn[],events:OutsideEvent[],tail:number): OutsideActivity | undefined {
  const last=turns[0], reply=events[tail]
  if (!last?.team || last.team.form) return
  if (!reply || !signed(reply,last) || events[tail+1]?.app===reply.app) return 'unverified'
  const body=reply.body!
  if (/\b(?:team will review|review your application|received your (?:rider )?application|we will contact you)\b/i.test(body) &&
      !/\b(?:invite[d]?|attend|interview on)\b/i.test(body)) return 'receipt'
  if (/\b(?:interview|entretien)\b/i.test(body)) return 'interview'
  if (/\b(?:driving licen[cs]e|own vehicle|availability|work preference|part.time|full.time|application)\b/i.test(body)) return 'intake'
  return 'other'
}

const day='(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)'
const month='(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const date=day+'(?:,? (?:0?[1-9]|[12][0-9]|3[01])(?:st|nd|rd|th)? '+month+'(?: 20[0-9]{2})?)?'
const time='(?:(?:0?[1-9]|1[0-2])(?::[0-5][0-9])? ?[ap]\\.?m\\.?|(?:[01][0-9]|2[0-3]):[0-5][0-9]|noon)'
const window=time+'(?:(?: (?:and|to|until) | ?[-–] ?)'+time+')?'
const place='(?:(?:the |our )?made by moris office,? (?:at |in )?la marie|our office(?: (?:at |in )la marie)?|la marie)'
const heading='(?:(?:please|kindly) (?:come for|attend)|you (?:are|re) (?:kindly )?(?:requested to attend|invited (?:for|to|to attend))|we (?:would like to )?invite you (?:for|to|to attend)) (?:an? |the )?(?:recruitment |rider |delivery rider )?interview'
const meeting=new RegExp('^'+heading+'(?: at '+place+')?(?: on|,?) '+date+'(?:,? (?:at |from |between )?'+window+')?(?: at '+place+')?$','i')
const venue=new RegExp('^(?:(?:venue|location|address) *: *)?'+place+'$','i')
const hour=new RegExp('^(?:(?:time|timing) *: *)?(?:at |from |between )?'+window+'$','i')
const dayLine=new RegExp('^(?:date *: *)?'+date+'$','i')
const intro=new RegExp('^'+heading+'(?: at '+place+')?$','i')
const map=/^https:\/\/(?:maps\.app\.goo\.gl\/[a-zA-Z0-9_-]+|(?:www\.)?google\.com\/maps\/[a-zA-Z0-9.+,%_-]+)$/
const pleasantry=/^(?:hello|dear (?:candidate|applicant)|good (?:morning|afternoon|evening)|thank you(?: for (?:your application|applying))?|kind regards|made by moris(?: \| recruitment team)?|recruitment team|please confirm your (?:attendance|presence)|can you attend\? reply yes to confirm)$/i

// Match every line. A single invitation phrase, tentative date, generic
// acknowledgment, sales message or promise to review is insufficient.
function staffInvitation(body:string) {
  if (body.length>1800 || /\p{Cf}/u.test(body)) return false
  const lines=body.split(/\r?\n/).map(s=>s.trim().replace(/\s+/g,' ')).filter(Boolean)
  if (lines.length>14) return false
  let invited=false, dated=false, timed=false, located=false
  for (const original of lines) {
    if (map.test(original) || isInterviewDocuments(original,'en')) continue
    const line=original.replace(/^[📅📍🕙⏰]\uFE0F? */u,'').replace(/\*/g,'')
      .replace(/^you['’]re /i,'you re ').replace(/\. Come any time in that window\.$/,'')
      .replace(/[.,!:]+$/,'').trim()
    if (pleasantry.test(line)) continue
    const full=meeting.test(line)
    if (full || intro.test(line)) {
      if (invited || (full && dated)) return false
      invited=true
      dated ||= full
      timed ||= full && new RegExp('\\b'+time+'\\b','i').test(line)
      located ||= /\b(?:office|la marie)\b/i.test(line)
    } else if (!dated && dayLine.test(line)) dated=true
    else if (!located && venue.test(line)) located=true
    else if (!timed && hour.test(line)) timed=true
    else return false
  }
  return invited && dated && (timed || located)
}

function matchedSubmission(source:string) {
  if (/[?？]/u.test(source)) return false
  const facts=staffFormFacts(source) ?? licenceFormFacts(source) ?? listFacts(source,true)
  return !!(facts?.availability && (facts.vehicle || facts.licence))
}

function originalRequest(turn:Turn,request:OutsideEvent,reply:OutsideEvent) {
  return !!request?.id && request.id!==reply.id && request.app===reply.app && request.channel===reply.channel &&
    request.direction==='in' && request.available && request.intact && !request.failed && !request.quote &&
    request.reviewable && (request.channel!=='whatsapp' || request.nativeText) &&
    (request.registered || (request.original && request.plainExchange)) &&
    turn.inbound_id===request.id && +turn.received===+request.created_at && turn.body===request.body &&
    !protectedInput(turn.body)
}
function verifiedRequest(turn:Turn,request:OutsideEvent,reply:OutsideEvent) {
  return originalRequest(turn,request,reply) && !turn.status && !turn.claimed && !turn.reply && !turn.sent_at && !turn.outbound_id
}

const intakeOpening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'

// A standard job-ad greeting and the applicant's immediate second line can
// share a single response. Never skip an earlier question or a previous chat.
function answeredOpening(turns:Turn[],events:OutsideEvent[],tail:number) {
  const [last,first]=turns, reply=events[tail], request=events[tail-1], greeting=events[tail-2]
  if (reply.channel!=='whatsapp' || reply.body!==intakeOpening || turns.length!==2 ||
      events[tail-3]?.app===reply.app || first.team || !greeting.registered ||
      !originalRequest(first,greeting,reply) || !recruitmentGreetingLanguage(first.body) ||
      !request.original || !request.plainExchange || request.registered ||
      new Set([greeting.id,request.id,reply.id]).size!==3 ||
      +reply.created_at-+first.received>=86400000) return false
  // If the second message arrived during the opening send, the channel
  // associates that send with the newer message. Check the original claim
  // and both provider IDs. This exception cannot establish a staff answer
  // to a request for details, even if the standard intro has been delivered.
  if (first.status && (first.status!=='sent' || first.reply!==reply.body || first.outbound_id!==reply.id ||
      !first.claimed || !first.sent_at || first.claimed>reply.created_at || first.sent_at<reply.created_at ||
      first.sent_at.getTime()>Date.now() || +reply.created_at-+last.received>5000 ||
      +last.received-+first.received>60000 || first.body!=='Hello! Can I get more info on this?' ||
      turns.some(t=>t.storedReason || t.acknowledged || t.inbound_id.startsWith('local-')))) return false
  // The provider can preserve paragraph breaks between the statement
  // of interest and the licence details. Compare the untouched body with
  // the webhook first and only then normalise this one separator.
  const source=last.body.trim().replace(/^(am interested|i am interested)(?:\r?\n){1,2}(?=i have )/i,'$1 ')
  // A driving licence does not establish ownership. The unanswered vehicle
  // question is relevant, provided the entire second line is a statement.
  const match=/^(?:i )?am interested[ ,]+i have (?:a )?licen[cs]e of car and bus[ ,]+(?:i )?live at ([a-z ]{2,50})[.!]?$/i.exec(source)
  if (!match) return false
  const facts=intakeFacts([{role:'applicant',text:source}])
  return facts.licence==='valid' && !facts.vehicle && facts.home?.toLowerCase()===match[1].trim().toLowerCase()
}

// Display-only evidence. Keep the external activity marker in place. Never
// send, book, or interpret a later "yes" as consent to a staff invitation.
export function verifiedOutsideReply(turns:Turn[],events:OutsideEvent[],tail:number):boolean {
  if (outsideConfirmation(turns,events,tail) || answeredAvailability(turns,events,tail)) return true
  const [last,prior]=turns, reply=events[tail], request=events[tail-1], before=events[tail-2]
  const opening=!!before && before.app===reply?.app && before.direction==='in'
  if (!last?.team || last.team.form || !reply || !signed(reply,last) || events[tail+1]?.app===reply.app ||
      !verifiedRequest(last,request,reply) ||
      turns.some((t,i)=>t.restricted || t.resolved || t.unsafeHistory || t.reason || t.reviewProof==='failed' ||
        ('channel' in t && t.channel!==reply.channel) || ('applicant_id' in t && t.applicant_id!==reply.app) ||
        (i && (t.received>=turns[i-1].received || (t.team && t!==prior))) ||
        (t.status ? t.status!=='sent' || !t.reply || !t.outbound_id || !t.claimed || !t.sent_at ||
          t.claimed<=t.received || t.sent_at<t.claimed || (i && !opening && t.sent_at>=turns[i-1].received)
          : t.claimed || t.outbound_id || t.reply || t.sent_at))) return false
  if (opening) return answeredOpening(turns,events,tail)
  if (before?.app===reply.app && (before.direction!=='out' || before.created_at>=request.created_at)) return false
  const invitation=staffInvitation(reply.body!)
  if (prior?.team) {
    const opening=events[tail-3]
    if (!before || before.app!==reply.app || before.channel!==reply.channel || !prior.team.form ||
        !signed(before,prior) || !isStaffForm(before.body!) || +request.created_at-+before.created_at>=7*86400000 ||
        !verifiedRequest(prior,opening,before) || new Set([opening.id,before.id,request.id,reply.id]).size!==4 ||
        (events[tail-4]?.app===reply.app && (events[tail-4].created_at>=prior.received || events[tail-4].direction==='in')) ||
        request.registered || !matchedSubmission(last.body)) return false
    return invitation || reply.body===formLicencePrompt
  }
  return invitation && (isDirectRiderApplication(last.body) ||
    !!(request.registered && recruitmentGreetingLanguage(last.body)))
}
