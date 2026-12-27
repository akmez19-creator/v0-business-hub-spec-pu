import type {Client} from 'pg'
import type {Slot} from './contract'
import {invitation} from './invitations'
import type {Control, RecordRow, Turn} from './store'
import type {PrivateEvent} from './private-history'
import {isStaffForm, staffFormReply} from './staff-form'
import {attachmentHold, CHANNEL_HELD, CHECKED, FOLLOWUP_HELD, maxWait, PRIVATE_REVIEW} from './pending'
import {possiblePurchase} from './customer-request'
import {priorStop} from './protected-input'
import {formClarification} from './form-clarification'
import {newRoutingTurn} from './rider-intent'
import {freshEnquiry,enquiryAnswer} from './fresh-enquiry'
import {receiptForm,verifyStaffReceipts} from './staff-receipts'
import {verifiedRoutineQuestion} from './routine-question'
import {intakeRegionAnswer} from './work-regions'
import {payAnswer} from './questions'

type Event=PrivateEvent & {rawUnavailable:boolean, originalType:string, available:boolean, deliveryReceipt:boolean, editTarget:string|null,
  editedBody:string|null, verifiedDocument:boolean, positiveTarget:string|null,receiptOpening:boolean,outsideReceipt?:string|null}
export type Evidence={events:Pick<Event,"id"|"direction"|"body"|"created_at"|"originalType">[],count:number,kind:'staffEnquiry'|'form'|'vehicle'|'hours'|'preference'|'office'|'work'|'area'|'file'|'licence'|'interest'|'photo'|'flexible'|'offer'|'partTime'|'vehicleLicence'|'rateInterest',receipts:number}
const known=new Set([attachmentHold,CHECKED,CHANNEL_HELD,FOLLOWUP_HELD])
const normal=(s:string)=>s.trim().replace(/\s+/gu,' ')
const risk=(s:string)=>possiblePurchase(s) || priorStop(s.replace(/[^\p{L}\d]+/gu,' ')) ||
  /\b(?:not interested|no more|do not reply|don't reply|withdraw\w*|unsubscribe|refund|customer service|my delivery|cancel\w*|otp|bank|password|expired|suspended|unlicensed)\b|\p{Cf}/iu.test(s)

// A staff form can be preceded by unrelated timing in a much older round.
// Require the exact delivered questionnaire and every subsequent event,
// including both receipt messages. Only clarifications are possible here.
function receiptCount(rows:Event[]) {
  const [last,previous]=rows.slice(-2).reverse()
  if (!last || last.direction==='in') return 0
  if (last.body==='Will get back to you' && previous?.body==='Noted' &&
      +last.created_at-+previous.created_at<=60_000) return 2
  if (last.body && /^noted,? will get back to you[.!]?$/i.test(normal(last.body))) return 1
  return -1
}
function staff(e:Event) {
  return e.direction==='out' && e.deliveryReceipt && e.delivered && e.externalProof &&
    e.nativeText && e.plainExchange && !e.quote && !e.quoteSender
}
// A quoted staff acknowledgement is valid only when the original webhook
// identifies this exact applicant answer as the reply target. The provider
// proof includes the recipient, text, message ID, sender and delivery state.
function staffReceipt(e:Event,target:string) {
  return staff(e) || !!target && e.direction==='out' && e.channel==='whatsapp' &&
    e.externalProof && e.deliveryReceipt && e.delivered && e.intact && !e.failed &&
    e.outsideReceipt===target && !e.quote
}
function formKind(lines:string[]):Evidence['kind']|undefined {
  const input=lines.join('\n')
  // An employment-status field is not a refusal. Exempt only the whole
  // line, then check the rest of the message, including all later lines.
  const screened=input.replace(/^(?:currently working but not employed|not employed at the moment)[.!]?[ \t]*\r?$/gim,'')
  if (input.length>1400 || /[?@#<>]|https?:|\b(?:salary|fuel|rate|pay|call|book|interview|offer|learner|passport|id card|no licence|no license|cannot|invalid|refuse|dont|don't|not|except|unless|maybe|ignore|price)\b/i.test(screened)) return
  const fields=input.split(/\r?\n/).map(normal).filter(Boolean)
  if (fields.length<6 || fields.length>16 || fields.some(f=>f.length>125 &&
      !(f.length<=180 && /^[-• ]*previous delivery experience\s*:/i.test(f)))) return
  const text=normal(input)
  if (!/\b(?:licen[cs]e|car|motorcycle|motorbike|scooter|vehicle)\b/i.test(text) ||
      !/\b(?:part|full)[- ]?time\b|\b(?:availability|available)\b/i.test(text)) return
  // Distinguish a filled-out response from an empty copy or a message
  // containing only a telephone number. Do not retain the number.
  const phones=input.match(/(?<!\d)(?:\+?230[ -]?)?5\d{3}[ -]?\d{4}(?!\d)/g)
  const explicit=fields.some(f=>/^(?:[-• ]*(?:availability|availabilty)(?:\s*\([^)]*\))?\s*:\s*)?(?:full|part)[- ]?time(?:[.!]| availability|$)/i.test(f.replace(/\*/g,'')))
  const short=fields.length===10 && /^(?:car|motorcycle|both)$/i.test(fields[3]) &&
    /^yes$/i.test(fields[4]) && /^(?:car|suv|motorcycle|van)$/i.test(fields[5]) && /^(?:yes|no)$/i.test(fields[7])
  if (phones && phones.length>1 || !(short && explicit || phones && /\bown vehicles?\b/i.test(text) &&
      (explicit || /\blicen[cs]e\b/i.test(text) && /\b(?:available|availability)\b/i.test(text)))) return
  return 'form'
}
function matches(t:Turn,e:Event) {
  return e.direction==='in' && t.inbound_id===e.id && +t.received===+e.created_at
}
function plain(t:Turn,e:Event,prompt:Event,sender?:string) {
  return matches(t,e) && t.body===e.body && e.nativeText && e.reviewable && e.originalType==='text' &&
    !e.registered && !e.verifiedMedia && !e.verifiedDocument &&
    (e.original && e.plainExchange && !e.quote && !e.quoteSender ||
      !e.original && !e.plainExchange && e.quote===prompt.id && !!sender && sender===e.quoteSender)
}

function continuation(prompt:string,events:Event[],turns:Turn[]):Evidence['kind']|undefined {
  const latest=events.at(-1)!, first=events[0]
  const texts=turns.slice().reverse().map(t=>normal(t.body))
  const vehicle=/^Thanks for the details\. Do you have your own vehicle\?$/
  const licence=/^Thanks for the details\. Do you have a valid driving licence\? Are you looking for full-time or part-time work\?$/
  if (events.length===2 && latest.originalType==='edit' && latest.editTarget===first.id) {
    const before=texts[0],after=normal(latest.editedBody??'')
    if (vehicle.test(prompt) && /^(?:ted|tes|ye|yea|yep)$/i.test(before) && /^(?:tes|ye|yea|yep)$/i.test(after)) return 'vehicle'
    const preference=/^(part|full)[ -]time work[.,]? my driving licen[cs]e is valid[.!]?$/i
    if (licence.test(prompt) && preference.test(before) && before.toLowerCase().replace('licence','license')===after.toLowerCase().replace('licence','license')) return /^part/i.test(after)?'hours':'area'
  }
  if (events.length===3 && latest.originalType==='edit' && latest.editTarget===events[1].id) {
    if (/^Thanks for confirming you have your own vehicle\. I’ve noted your licence and your interest in part-time work\. Is [\p{L} .'-]+ your home area\?$/u.test(prompt) &&
        /^hi yes for all[.!]?$/i.test(texts[0]) && [texts[1],latest.editedBody??''].every(x=>/^where are you from(?: pl[zsk]| pkz| please)?[?!.]?$/i.test(normal(x)))) return 'office'
    if (prompt.startsWith('Delivery areas haven’t been confirmed, so I can’t promise a specific route.') &&
        /^part[ -]?time\b/i.test(texts[0]) && (!/[?@#]|\b(?:if|unless|salary|fuel|payment|pay)\b/i.test(texts[0]) ||
          /^part[ -]?time[ .]+but there are days i can do full[ .]+that(?:c| )?will depend on the number of deliveries (?:@|and|&) fuel consumption[.!]?$/i.test(texts[0])) &&
        [texts[1],latest.editedBody??''].every(x=>/^will prefer [a-z ,.'-]+ and surroundings\.* *but can consider other areas also\.* *we can discuss[.!]*$/i.test(normal(x)))) return 'preference'
  }
  if (events.length===2 && latest.originalType==='reaction' && latest.positiveTarget &&
      prompt.startsWith('Yes, we accept part-time rider applications.') && prompt.endsWith('Which town or village do you live in?') &&
      /^[\p{L} .,'’-]+$/u.test(texts[0]) && /\bvillage\b/i.test(texts[0]) && /\bi work at\b/i.test(texts[0])) return 'area'
  if (events.length===2 && latest.originalType==='image' && latest.verifiedMedia &&
      /Do you have a valid driving licence, and are you looking for full-time or part-time delivery work\?$/.test(prompt) &&
      /^(?:part|full)[ -]time(?: to start)?$/i.test(texts[0])) return 'licence'
  if (events.length===2 && latest.originalType==='text' && latest.quote && /^yes+[.!]?$/i.test(texts[1]) &&
      prompt==='Thanks for the details. Do you have a valid driving licence?' &&
      /^i am free (?:almost )?every ?day (?:as )?from (?:[01]?\d|2[0-3])[ :]\d\d[.!]?$/i.test(texts[0])) return 'interest'
  if (events.length===5 && /^can it be part[ -]?time[?.!]*$/i.test(texts[0]) &&
      continuation(prompt,events.slice(1),turns.slice(0,-1))==='work') return 'partTime'
  if (events.length===4 && events[2].originalType==='edit' && events[2].editTarget===events[1].id &&
      /Which town or village do you live in\? Do you have a valid driving licence\?$/.test(prompt) &&
      /^i (?:do )?have a valid licen[cs]e[.!]?$/i.test(texts[0]) &&
      [texts[1],events[2].editedBody??''].every(s=>/^since (?:19|20)\d\d$/i.test(s.trim())) &&
      /^am in the (south|north|east|west|cent(?:re|er)) [a-z '-]+$/i.test(texts[3])) return 'work'
}

// Match every pending turn to the channel, back to the question being
// answered. A correction must be from the same contact and bind to the
// immediately preceding answer. No attachment, emoji or edit grants consent.
export function receivedApplication(turns:Turn[],rows:Event[],sender?:string):Evidence|undefined {
  const t=turns[0], receipts=receiptCount(rows), end=rows.length-receipts
  if (!t || receipts<0 || t.staffReceipts || t.acknowledged ||
      turns.some(x=>x.restricted || x.resolved || x.unsafeHistory || x.reviewProof==='failed' ||
        x.status && x.status!=='sent' || risk(x.body))) return
  // A new question following the two exact receipts must stand on its
  // own. Verify the earlier form independently, then reserve only the
  // applicant's new message. A licence class isn't proof of validity.
  if (turns.length===3 && rows.length===6 && rows[4].body==='Will get back to you' &&
      newRoutingTurn(t.received) && freshEnquiry(t.body)) {
    const latest=rows[5], receipt=rows[4], before=turns.slice(1).map(x=>({...x}))
    if (t.team || t.reply || t.claimed || t.sent_at || t.status || t.outbound_id ||
        t.reason && !known.has(t.reason) && t.reason!==PRIVATE_REVIEW ||
        !rows[0].registered || !latest.original || !plain(t,latest,receipt) ||
        receipt.created_at>=latest.created_at || +latest.created_at-+receipt.created_at>=86400000 ||
        rows.some(e=>!e.available || !e.unowned || !e.intact || e.failed || e.quote || e.quoteSender ||
          e.app!==latest.app || e.channel!=='whatsapp' || !e.id || e.id.startsWith('local-') ||
          e.originalType!=='text' || e.direction==='out' && !staff(e)) ||
        new Set(rows.map(e=>e.id)).size!==rows.length || before.some(x=>x.staffReceipts || x.acknowledged ||
          x.storedReason && !known.has(x.storedReason))) return
    verifyStaffReceipts(before,rows.slice(0,-1),sender)
    if (before[0].staffReceipts?.length!==2) return
    const events=rows.map(({id,direction,body,created_at,originalType})=>({id,direction,body,created_at,originalType}))
    return {events,count:1,kind:'staffEnquiry',receipts:0}
  }
  if (!receipts && turns.length>2 && turns[1].reply===preferredAreas)
    return regionAfterForm(turns,rows,sender)
  if (!receipts && turns.length>2 && (turns[1].reply===questions.licence ||
      turns[1].reply===questions.vehicle || turns[1].reply?.endsWith(rateQuestion) ||
      turns[1].reply===questions.area || turns[1].reply===questions.interest))
    return clarificationReply(turns,rows,sender)
  // A registered ad followed by a captionless image may only prompt for
  // text. The image is never downloaded, read as a form or used as consent.
  if (turns.length===2 && rows.length===2 && !receipts) {
    const [open,photo]=rows
    if (open.registered && open.nativeText && open.reviewable && !open.quote && !open.quoteSender &&
        open.body==='Hello! Can I get more info on this?' && open.body===turns[1].body &&
        matches(turns[1],open) && matches(t,photo) && t.body==='[Attachment]' && !photo.body &&
        photo.originalType==='image' && photo.verifiedMedia && open.created_at<photo.created_at &&
        +photo.created_at-+open.created_at<120000 && +photo.created_at<=Date.now() &&
        open.id!==photo.id && rows.every(e=>e.app===open.app && e.id && !e.id.startsWith('local-') &&
          e.unowned && e.available && e.channel==='whatsapp' && e.intact && !e.failed) &&
        turns.every(x=>!x.team && !x.status && !x.reply && !x.claimed && !x.sent_at && !x.outbound_id) &&
        !turns[1].reason && (t.reason===attachmentHold || t.reason===PRIVATE_REVIEW))
      return {events:rows.map(({id,direction,body,created_at,originalType})=>({id,direction,body,created_at,originalType})),count:2,receipts,kind:'photo'}
    return
  }
  let p=end-1
  while (p>=0 && rows[p].direction==='in') p--
  const prompt=rows[p], count=end-p-1, prior=turns[count], request=rows[p-1]
  if (count<1 || count>5 || !prior || !request || !prompt?.body || !staff(prompt) ||
      !matches(prior,request) || request.body!==prior.body || !request.reviewable ||
      !(request.nativeText || request.receiptOpening) || request.quote || request.quoteSender ||
      !request.original && !request.registered && !request.receiptOpening) return
  const chain=rows.slice(p-1), pending=rows.slice(p+1,end)
  const now=Date.now()
  if (new Set(chain.map(e=>e.id)).size!==chain.length || chain.some((e,i)=>!e.available ||
      !e.unowned || e.app!==prompt.app || !e.id || e.id.startsWith('local-') || !e.intact ||
      e.channel!=='whatsapp' || e.failed || !(+e.created_at<=now) ||
      i>0 && e.created_at<=chain[i-1].created_at) ||
      +t.received-+prompt.created_at>=86400_000 || now-+t.received>=maxWait ||
      rows.some(e=>e.failed || e.direction==='in' && e.body && risk(e.body))) return
  const form=isStaffForm(prompt.body)
  // With earlier vehicle and town answers, the upload reader verifies
  // the complete intake and asks for only the outstanding typed answers.
  if (form && count===1 && pending[0].originalType==='document' &&
      turns[count+1]?.reply==='Thanks for the details. Do you have your own vehicle?') return
  if (form) {
    // The established complete-form path has its own stricter checks for
    // interview offers. Never retry one that failed those checks here.
    if (!prior.team?.form || !prior.team.delivered || prior.team.id!==prompt.id ||
        +prior.team.at!==+prompt.created_at || prior.status || prior.claimed || prior.sent_at ||
        prior.outbound_id || prior.reply || prior.reason && !known.has(prior.reason) ||
        receipts && count===1 && receiptForm(t.body)) return
  } else if (receipts || prior.team || prior.reason || prior.status!=='sent' ||
      !prior.claimed || !prior.sent_at || prior.received>=prior.claimed ||
      prior.outbound_id!==prompt.id || prior.reply!==prompt.body || prior.claimed>prompt.created_at ||
      prompt.created_at>prior.sent_at || prior.sent_at>=pending[0].created_at) return
  if (rows.slice(0,p).some(e=>e.direction==='in' && (e.originalType==='revoke' ||
      e.originalType==='edit' && (!e.editedBody || risk(e.editedBody))))) return
  if (turns.slice(count+1).some(x=>x.team && !x.team.form ||
      x.reason && !(form && x.reason===attachmentHold) || x.status==='sent' &&
      (!x.sent_at || !x.outbound_id || !x.claimed || x.sent_at>=prior.received))) return
  if (receipts) {
    const last=rows.at(-1)!
    if (!rows.slice(end).every(e=>staffReceipt(e,t.inbound_id)) || t.team?.id!==last.id || !t.team.delivered ||
        +t.team.at!==+last.created_at || now-+last.created_at<120000) return
  }
  for (const [i,e] of pending.entries()) {
    const x=turns[count-i-1]
    if (!x || !matches(x,e) || x.status || x.sent_at || x.outbound_id || x.reply || x.claimed ||
        x.team && (x!==t || !receipts) || x.reason && !known.has(x.reason) &&
        !(x===t && x.reason===PRIVATE_REVIEW)) return
    if (plain(x,e,prompt,sender)) continue
    if (form && e.verifiedDocument && e.originalType==='document' && e.body===x.body && !receipts && count===1) continue
    if (form || x.body!=='[Attachment]' || e.body || e.quote || e.quoteSender || i===0) return
    if (e.originalType==='edit' && e.editTarget===pending[i-1].id && e.editedBody &&
        !risk(e.editedBody) && +e.created_at-+pending[i-1].created_at<=900_000) continue
    if (e.originalType==='image' && e.verifiedMedia || e.originalType==='reaction' && e.positiveTarget===prompt.id) continue
    return
  }
  const recent=turns.slice(0,count)
  let kind=form ? pending[0].verifiedDocument?'file':formKind(pending.map(e=>e.body??'')) :
    continuation(prompt.body,pending,recent)
  // A class or a vehicle description cannot establish current validity.
  // Only the original, delivered questionnaire plus its exact receipt(s)
  // may use these additional layouts, and only for a written clarification.
  if (!kind && form && receipts && count===1 && !pending[0].verifiedDocument && formClarification(t.body))
    kind='form'
  if (!kind) return
  if (kind==='work' && /\bpart[ -]?time\b/i.test(prior.body)) kind='hours'
  if (kind==='preference' && /\bfuel\b/i.test(pending[0].body??'')) kind='flexible'
  const events=chain.map(({id,direction,body,created_at,originalType})=>({id,direction,body,created_at,originalType}))
  return {events,count,kind,receipts}
}

const rateQuestion=' I can’t agree to a different rate here. Would you like to continue your application?'
// A previous clarification was sent on a verified turn. Require the same
// original proof again. The applicant's next yes can answer that question
// only, never the booking question on an offer that hasn't yet been sent.
function clarificationReply(turns:Turn[],rows:Event[],sender?:string):Evidence|undefined {
  const [t,previous]=turns, reply=rows.at(-2), answer=rows.at(-1)
  if (!reply || !answer || !staff(reply) || !answer.available || !reply.available ||
      answer.app!==reply.app || answer.app!==rows[0].app || answer.failed || !answer.intact ||
      !reply.intact || reply.failed || !plain(t,answer,reply,sender) || !answer.id ||
      answer.id.startsWith('local-') || t.team || t.claimed || t.status || t.sent_at || t.outbound_id ||
      t.reply || t.reason && !known.has(t.reason) && t.reason!==PRIVATE_REVIEW ||
      !/^yes+(?:[ ,]+(?:please|i(?:[’']ve| have| do| would)))? *[.!]*$/i.test(normal(t.body)) ||
      previous.status!=='sent' || previous.team || !previous.sent_at || !previous.claimed ||
      previous.reason || previous.outbound_id!==reply.id || previous.reply!==reply.body ||
      previous.received>=previous.claimed || previous.claimed>reply.created_at || reply.created_at>previous.sent_at ||
      previous.sent_at>=answer.created_at || +answer.created_at>Date.now() ||
      +answer.created_at-+previous.sent_at>=86400_000) return
  // Only the preceding, already claimed turn is reconstructed for proof.
  // Its actual claim is never cleared or submitted for another send.
  const checked:Turn={...previous,claimed:null,status:null,sent_at:null,outbound_id:null,reply:null}
  const before=[checked,...turns.slice(2)]
  if (reply.body?.endsWith(rateQuestion)) {
    if (!/^yes+(?:[ ,]+please)? *[.!]*$/i.test(normal(t.body)) ||
        verifiedRoutineQuestion(before,rows.slice(0,-2),sender)?.kind!=='negotiation' ||
        new Set(rows.map(e=>e.id)).size!==rows.length) return
    const events=rows.map(({id,direction,body,created_at,originalType})=>({id,direction,body,created_at,originalType}))
    return {events,count:1,receipts:0,kind:'rateInterest'}
  }
  const proof=receivedApplication(before,rows.slice(0,-2),sender)
  if (!proof || proof.events.some(e=>e.id===answer.id || e.id===reply.id) ||
      (proof.kind!=='licence' && proof.kind!=='interest' && proof.kind!=='area' && proof.kind!=='vehicle') ||
      questions[proof.kind]!==reply.body) return
  const photo=proof.kind==='licence'
  if (photo && !/^part[ -]?time(?: to start)?$/i.test(turns[2].body.trim())) return
  if (proof.kind==='vehicle' && !/^yes+(?:[ ,]+i (?:do|would))?[.!]*$/i.test(normal(t.body))) return
  if (!photo && proof.kind!=='vehicle' && !/^yes+(?:[ ,]+(?:i would|please))? *[.!]*$/i.test(normal(t.body))) return
  const events=[...proof.events,...[reply,answer].map(({id,direction,body,created_at,originalType})=>
    ({id,direction,body,created_at,originalType}))]
  return {kind:photo?'hours':proof.kind==='vehicle'?'vehicleLicence':'offer',count:1,receipts:0,events}
}

function confirmedFullTime(text:string) {
  return /^yes[,. ]+(?:i )?(?:do )?have a valid driving licen[cs]e[,. ]+full[ -]?time[.!]?$/i.test(normal(text))
}

// Staff receipts are ignored after our verified follow-up has gone out.
// Rebuild the exchange as it stood before that send and prove the original
// form, acknowledgement, written licence answer and subsequent region reply.
function regionAfterForm(turns:Turn[],rows:Event[],sender?:string):Evidence|undefined {
  const [t,prior]=turns, prompt=rows.at(-2), response=rows.at(-1)
  const original=rows.slice(0,-2), count=receiptCount(original), receipt=original.at(-1)
  if (!prompt || !response || !receipt || count<1 || !intakeRegionAnswer(t.body) ||
      !staff(prompt) || prompt.body!==preferredAreas || !answeredReceipt(prior,rows,rows.length-3) ||
      prior.team || prior.reason || !prior.sent_at || prior.sent_at>=response.created_at ||
      +response.created_at-+prior.sent_at>=86400000 || +response.created_at>Date.now() ||
      t.team || t.status || t.reply || t.outbound_id || t.sent_at || t.claimed || !plain(t,response,prompt,sender) ||
      rows.some((e,i)=>!e.available || !e.unowned || !e.intact || e.failed || e.channel!=='whatsapp' ||
        !e.id || e.id.startsWith('local-') || e.app!==prompt.app || (i>0 && rows[i-1].created_at>=e.created_at)) ||
      new Set(rows.map(e=>e.id)).size!==rows.length) return
  const checked:Turn={...prior,claimed:null,status:null,sent_at:null,outbound_id:null,reply:null,
    team:{form:false,id:receipt.id,at:receipt.created_at,delivered:true}}
  const proof=receivedApplication([checked,...turns.slice(2)],original,sender)
  if (proof?.kind!=='form' || proof.receipts!==count ||
      turns.slice(1,1+proof.count).some(x=>/\bpart[ -]?time\b/i.test(x.body)) ||
      !turns.slice(1+proof.count).some(x=>confirmedFullTime(x.body) && original.some(e=>
        matches(x,e) && e.body===x.body && e.original && e.nativeText && e.plainExchange && e.reviewable))) return
  const events=rows.map(({id,direction,body,created_at,originalType})=>({id,direction,body,created_at,originalType}))
  return {kind:'offer',count:1,receipts:0,events}
}

const preferredAreas='Thanks for your application. We accept full-time applications. Which areas would you prefer for deliveries? You can choose North, Centre, West, South or East. We can’t guarantee a route.'
const questions={
  vehicleLicence:'Thanks for confirming your vehicle. Do you have a valid driving licence?',
  partTime:'Yes, you can apply for part-time delivery work. Which days and times suit you? You can include weekends. We can’t guarantee a particular shift.',
  photo:'Thanks for your message. Could you type your question about rider recruitment here? Please keep ID documents out of chat.',
  flexible:'Thanks for explaining which areas would suit you. You can discuss the fuel arrangements and number of deliveries at the interview. Neither a route nor a shift is guaranteed. Which days could you work?',
  vehicle:'Just to make sure I understood, would you use your own vehicle for deliveries?',
  hours:'Thanks for confirming your licence. Which days and times could you work part-time? Weekends are fine to include. We can’t guarantee shifts.',
  preference:'Thanks for sharing your preferred areas. We can discuss routes at the interview. Which days and times would work for you?',
  work:'Thanks for confirming your licence. Are you looking for full-time or part-time delivery work?',
  area:'Thanks for the details. Would you like to attend an interview for the delivery role?',
  file:'Thanks for the file. Could you type your home town, whether you have a valid driving licence and whether you prefer full-time or part-time work? No documents are needed here.',
  licence:'Thanks for the photo. Could you confirm in text whether you have a valid driving licence? No licence photo is needed.',
  interest:'Thanks for confirming your licence and availability. Would you like to attend an interview for the delivery role?',
  form:'Thanks for your application. Is your driving licence currently valid?',
}
export function originalAnswer(a:RecordRow,turns:Turn[],c:Control,diary:Slot[],worker=false) {
  const t=turns[0], proof=t?.receivedApplication, s=c.settings
  if (!proof || a.stage!=='new' || a.slot_id || !a.contact || a.channel!=='whatsapp' ||
      a.owner_id || a.owner_name || a.details || s.mode!=='automatic' || !s.collect || !s.faq ||
      s.intake!=='open' || t.storedReason && t.storedReason!==t.reason ||
      (worker?t.reason!==PRIVATE_REVIEW:t.reason!==null && !known.has(t.reason)) ||
      Date.now()-+t.received>=maxWait || turns.slice(0,proof.count).some(x=>x.received<=c.mode_since ||
        x.resolved || x.restricted || x.unsafeHistory || x.status || x.reply || x.sent_at || x.claimed || x.outbound_id)) return null
  let draft:string
  if (proof.kind==='staffEnquiry') {
    const reply=enquiryAnswer(t,s,diary,'Is your driving licence currently valid?')
    if (!reply) return null
    draft=reply
  } else if (proof.kind==='offer' || proof.kind==='rateInterest') {
    if (proof.kind==='rateInterest') {
      const rate=payAnswer(s.rate,'own','en')
      if (!rate || turns[1].reply!==rate+rateQuestion) return null
    }
    const next=diary.filter(w=>w.autoInvite && w.end && !w.paused && Date.parse(w.end)>Date.parse(w.start) &&
      Date.parse(w.start)>Date.now()+3600000).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))[0]
    if (!next || !s.location.trim() || turns[1].received<=c.mode_since ||
        turns.some(x=>x.reply?.includes('You’re invited to a rider interview on '))) return null
    draft=invitation(next,s.location,'en')
  } else if (proof.kind==='office') {
    if (!s.location.trim()) return null
    draft='Our interview location is '+s.location.trim()+'. Which days and times are you available for part-time work?'
  } else if (proof.kind==='form') {
    const input=turns.slice(0,proof.count).reverse().map(x=>x.body)
    const question=staffFormReply({text:input,settings:s})
    const confirmedBefore=turns.slice(proof.count).some(x=>confirmedFullTime(x.body))
    const clarification=proof.receipts && proof.count===1 && !confirmedBefore ? formClarification(t.body) : null
    if (clarification) draft=clarification
    else if (confirmedBefore && proof.receipts && !/\bpart[ -]?time\b/i.test(input.join(' '))) {
      draft=preferredAreas
    } else if (!proof.receipts && question?.endsWith('?') && !question.includes('interview')) draft=question
    else if (/\bvalid\b/i.test(input.join(' '))) return null
    else draft=questions.form
  } else draft=questions[proof.kind]
  if (draft.length>1500 || turns.some(x=>x.reply===draft)) return null
  return {draft,proof}
}

// The claim already reconstructed the evidence. Check the native tail once
// more before the existing single sender reserves it.
export async function currentEvidence(db:Pick<Client,'query'>,owner:string,contact:string,proof:Evidence) {
  const expected=proof.events.slice().reverse()
  const {rows}=await db.query(`select id,direction,body,created_at,status,type
    from public.whatsapp_messages where phone_number_id=$1 and wa_id=$2
    order by created_at desc,id desc limit $3`,[owner,contact,expected.length])
  return rows.length===expected.length && rows.every((m,i)=>{
    const e=expected[i]
    return m.id===e.id && m.body===e.body && +m.created_at===+e.created_at &&
      m.type===e.originalType && m.direction===e.direction &&
      (m.direction==='out'?['read','delivered'].includes(m.status):m.status===null)
  })
}

// A verified, later answer from our own sender supersedes only the exact
// receipt pair. A different outside answer must remain visible.
export function answeredReceipt(t:Turn,rows:Event[],i:number) {
  if (t.status!=='sent' || !t.claimed || !t.sent_at || !t.reply || (t.reply!==questions.form && t.reply!==preferredAreas && t.reply!==formClarification(t.body))) return false
  const start=rows[i]?.body==='Will get back to you' ? i-1 : i
  const first=rows[start], last=rows[start+1]?.body==='Will get back to you'?start+1:start
  if (!first || first.app!==rows[i].app || start<0) return false
  const answer=rows[last+1]
  return !!answer && answer.app===first.app && answer.id===t.outbound_id && answer.direction==='out' &&
    answer.delivered && !answer.failed && answer.externalProof && answer.plainExchange && answer.body===t.reply &&
    t.claimed<=answer.created_at && t.sent_at>=answer.created_at && t.claimed>rows[last].created_at &&
    receiptCount(rows.slice(start,last+1))===last-start+1 && rows.slice(start,last+1).every(e=>
      e.app===first.app && staffReceipt(e,t.inbound_id) && e.created_at>t.received)
}
