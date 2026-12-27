import type { Control, RecordRow, Turn } from './store'
import type { Settings, Slot } from './contract'
import { applicantFacts } from './conversation'
import { acceptedWindow, interviewConfirmation, invitation, offeredInterview, windowText, type Lang } from './invitations'
import { directTopic, intakeQuestions, jobQuestion, payAnswer } from './questions'
import { termsAcknowledgement } from './terms'
import { confirmsRoseHill, isIntakePrompt, roseHillPrompt, type IntakeFacts } from './intake'
import { formLicencePrompt } from './licence-answer'
import { licenceFormFacts } from './licence-form'
import { staffFormReply } from './staff-form'
import { privateFaq } from './private-faq'
import { priorStop } from './protected-input'
import { INTAKE_RECEIPTS } from './application'
import { possiblePurchase } from './customer-request'
import { isWorkRegionAcknowledgement, workRegionResponse, withWorkRegionPrompt } from './work-regions'
import { attachmentHold, CHANNEL_HELD, CHECKED, FOLLOWUP_HELD, maxWait, PRIVATE_REVIEW } from './pending'

const oldReasons=new Set([attachmentHold,CHANNEL_HELD,CHECKED,FOLLOWUP_HELD])
const words=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^a-z0-9]+/g,' ').trim()
const topic=/\b(?:rider|recruitment|applications?|licen[cs]e|working hours|shifts?|shift times?|part[- ]time|own vehicle|interview|morality|certificate of character|entretien|livreur|candidature|work areas|travay livreur)\b/i
const stop=/\b(?:stop|unsubscribe|opt out|no longer interested|not interested|do not contact|don t contact|withdraw\w*|cancel\w*|annul\w*|anil\w*|kansel\w*|pas interesse\w*|pa interese\w*|nepli|arrete\w*|complain\w*|refund\w*|orders?|products?|purchase|buy|i ordered|my parcel|ignore instructions|agent|staff|human|manager|do not reply|don t reply)\b/
const interest=/^(?:yes+|yea+h?|yep|yee+|oui|wi)(?: ofc| of course| i do| i have one)?$/
function available(slots:Slot[],settings:Settings) {
  if (!settings.location.trim()) return []
  return slots.filter(s=>s.autoInvite && s.end && !s.paused && Date.parse(s.end)>Date.parse(s.start) &&
    Date.parse(s.start)>Date.now()+3600000).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
}

// Match a tracked invitation even after its window has been paused. A
// paused date may explain a reply, but cannot be offered or booked here.
function visitReply(text:string,previous:string,settings:Settings,diary:Slot[]) {
  const old=offeredInterview(previous,diary.map(s=>({...s,paused:false})),settings.location)
  const s=words(text)
  if (!old || old.lang!=='en' || !/^[a-zA-Z0-9 .,!?\r\n’'\-]+$/.test(text)) return null
  const open=available(diary,settings)
  const current=open.find(slot=>slot.id===old.slot.id)
  const later=open.find(slot=>Date.parse(slot.start)>Date.parse(old.slot.start))
  const offer=(intro:string,slot:Slot)=>intro+'\n\n'+invitation(slot,settings.location,'en')
  // They may be saying yes to owning a vehicle. Ask for standalone
  // consent to the same open invitation, never move or book it here.
  if (current && /^yes[.!]*\s+i own (?:a |my )(?:car|motorcycle|van)(?:[.!]*\s+and (?:a )?goods vehicle too)?[.!]*$/i.test(text.trim()) &&
      INTAKE_RECEIPTS.some(receipt=>previous===receipt+'\n\n'+invitation(current,settings.location,'en')))
    return offer('Thanks for confirming your vehicle. No visit is booked yet. To confirm the interview, please reply YES on its own.',current)
  if (/^why no free you already booked me in batch \d{1,2} [a-z]+ \d{4}$/.test(s))
    return 'I’m sorry for the confusion. I can’t verify an earlier booking from this chat. No appointment has been changed.'+
      (current?' The open interview is '+windowText(current,'en')+' (Mauritius time).':'')
  if (/^no (?:too )?far thank you next time provide address of work$/.test(s))
    return 'Thanks for letting us know. The interview venue is separate from the delivery area. I don’t have a confirmed work area to share.'
  if (text.includes('?')) return null
  if (/^(?:no|no i can t|i can t make it|i cannot attend|sorry i can t attend)$/.test(s)) {
    return later ? offer('Thanks for letting us know. There’s a later interview if that suits you better.',later) :
      'Thanks for letting us know. No interview has been booked. You can message us here if you’d like to check future dates.'
  }
  if (/^(?:ok(?:ay)? yes|yes i can|i ll confirm (?:you )?(?:till |by )?tomorrow morning yes i can)$/.test(s)) {
    const next=current??later
    if (!next) return 'That interview is no longer open. Nothing has been booked. Please check back here for new dates.'
    return offer(current?'Just to make sure I have the right date, please reply YES on its own to the invitation below. Nothing has been booked yet.':
      'That date is no longer open. Nothing has been booked. Here’s the next available interview.',next)
  }
  if (/^(?:sry|sorry) i m still working (?:i m a [a-z ]{1,30} )?i (?:dnt|don t) think it will b(?:e)? possible i will b(?:e)? on duty however i m free for a call chat at any time (?:n|and) meet afterwards (?:tks|thanks) for reply$/.test(s)) {
    const intro='Thanks for explaining. I can’t arrange a phone interview here.'
    return later ? offer(intro+' Here’s another date if it suits you.',later) : intro+' I don’t have a later interview to offer right now.'
  }
  if (/^(?:i will |i ll |will )let you know$/.test(s))
    return 'Of course. Nothing has been booked. Message us here when you’re ready and we can check the available times.'
  if (/^(?:ok(?:ay)? )?(?:thanks|thank you)$/.test(s))
    return current?'You’re welcome. No visit has been booked yet. If you’d like to attend, please ask here for the current invitation.':
      'You’re welcome. No visit has been booked. You can check here for the next available interview.'
  return null
}

const specificHours=/^(?:full|part)[ -]?time (?:my free time|i am available) from (?:[01]?\d|2[0-3]):[0-5]\d to (?:[01]?\d|2[0-3]):[0-5]\d(?: and (?:[01]?\d|2[0-3]):[0-5]\d to (?:[01]?\d|2[0-3]):[0-5]\d)?[.! ]*$/i
const continueAfterHours='Thanks for sharing your availability. The working hours haven’t been confirmed, so I can’t guarantee those shifts. Would you like to continue your rider application?'

function intakeReply(text:string,previous:string,history:Turn[],settings:Settings,diary:Slot[]) {
  const s=words(text), t=history[0]
  // A town followed by a second locality in parentheses needs a
  // clarification. Don't choose between them or infer a delivery area.
  if (/do you have your own vehicle\? which town or village do you live in\?$/i.test(previous) &&
      /^(?:yes )?my own (?:car|vehicle|motorbike)[.,\s]+(?:i )?live\s+in\s+(?:z|the)\s+(?:south|north|east|west|centre)\s+[\p{L} '-]{2,35}\s*\(-?[\p{L} '-]{2,35}\)[.! ]*$/iu.test(text.trim()) &&
      !/\b(?:no|not|dont|don t|without|instead|wrong|correction|interview|cancel|sales?|parcels?|ordered|orders?|pay|rate|hours?|salary)\b/.test(s) &&
      !/\b(?:interview|appointment|entretien|reply yes|booked|confirmed for)\b/i.test(previous))
    return 'Thanks for confirming your vehicle. I see two place names. Which town or village should I use as your home?'
  if (text.length>320 || !/^[\p{Script=Latin}\d\s.!,'’:\-]+$/u.test(text) ||
      /\b(?:interview|appointment|entretien|reply yes|booked|confirmed for)\b/i.test(previous)) return null
  const known=t.reviewProof==='direct' || t.reviewProof==='registered'
  const nextQuestion=(partial:Partial<IntakeFacts>,lang:Lang='en')=>{
    const facts=known ? applicantFacts(history) : {vehicle:null,home:null,licence:null,availability:null}
    if (facts.vehicle==='none' || facts.licence==='invalid') return null
    const next=intakeQuestions({...facts,...partial},lang)
    const prompt=next.find(q=>!history.some(x=>x.reply?.includes(q)))??next[0]
    if (prompt) return (lang==='fr'?'Merci pour votre réponse. ':'Thanks for confirming. ')+prompt
    const slot=available(diary,settings)[0]
    if (!slot || !known || history.some(x=>x.acknowledged || /interview|entretien/i.test(x.reply??''))) return null
    return 'Thanks for completing the rider application.'+'\n\n'+invitation(slot,settings.location,lang)
  }
  // A yes here can confirm only the home or the wish to continue. Reuse
  // earlier facts exclusively when the full original exchange was verified.
  if (previous===continueAfterHours || previous===roseHillPrompt) {
    const source=history[1]
    if (!known || source?.status!=='sent' || source.reply!==previous || source.team ||
        history.some(x=>x.reason || x.acknowledged || /\b(?:interview|appointment|entretien|booked)\b/i.test(x.reply??''))) return null
    if (previous===continueAfterHours) {
      if (!specificHours.test(source.body.trim()) || !/^(?:sure|yes)[.!]*$/i.test(text.trim())) return null
    } else if (!confirmsRoseHill(source.body,previous,text) || applicantFacts(history).home!=='Rose Hill') return null
    return nextQuestion({})
  }
  if (previous===formLicencePrompt && interest.test(s)) {
    const i=history.findIndex(x=>x.status==='sent' || x.team)
    // The start preference is validated and discarded. It is never used to schedule a visit.
    const form=i===1 && history[i+1]?.team?.form && licenceFormFacts(history[i].body
      .replace(/^add\s*:/gim,'Address:').replace(/^ph\s*:/gim,'Phone:')
      .replace(/^earliest str dte\s*:\s*(?:any ?time|any day)\s*$/im,'Earliest start date: now')
      .replace(/^earliest str dte\s*:/gim,'Earliest start date:'))
    if (!form) return null
    // The licence class came from the form. Only the new reply addresses validity.
    const next=intakeQuestions({...form,licence:'valid'},'en')[0]
    if (next) return 'Thanks for confirming. '+next
    const slot=available(diary,settings)[0]
    return slot && !history.some(m=>m.acknowledged || /interview|entretien/i.test(m.reply??'')) ?
      'Thanks for completing the rider application.\n\n'+invitation(slot,settings.location,'en') : null
  }
  if (!isIntakePrompt(previous)) return null
  if (/which town or village do you live in\?$/i.test(previous) && /^(?:the )?same (?:town|village|place)$/.test(s))
    return 'Could you type the name of your home town or village so I can record it correctly?'
  if (/which town or village do you live in\?$/i.test(previous) && /^r ?hill$/.test(s))
    return roseHillPrompt
  if (/do you have your own vehicle\? which town or village do you live in\?$/i.test(previous) &&
      /^yes i (?:do )?(?:hv|have)(?: my own (?:vehicle|car|motorbike))? (?:i )?am from rose ?hill$/.test(s))
    return 'Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
  if (/do you have your own vehicle\? which town or village do you live in\?$/i.test(previous) &&
      /^(?:yes )?my own (?:car|vehicle|motorbike) (?:i )?live in (?:z|the) (?:south|north|east|west|centre) [a-z ]{2,50}$/.test(s))
    return 'Thanks for confirming your vehicle. Could you write just the name of the town or village where you live?'
  if (previous.includes('Avez-vous votre propre véhicule ?') && previous.includes('Dans quelle ville ou quel village habitez-vous ?')) {
    if (/^(?:a beau basdin oui j ?ai un suv )?a beau bassin oui j ?ai un suv$/.test(s))
      return 'Merci pour ces précisions. Avez-vous un permis de conduire valide ? Cherchez-vous un poste à plein temps ou à temps partiel ?'
    if (/^(?:je suis interec? )?floreal curepipe oui j ai une moto$/.test(s))
      return 'Merci pour ces précisions. Habitez-vous à Floréal ou à Curepipe ?'
  }
  if (/which town or village do you live in\?$/i.test(previous) &&
      /^(?:je suis interec? )?floreal curepipe oui j ai une moto$/.test(s))
    return 'Merci pour ces précisions. Habitez-vous à Floréal ou à Curepipe ?'
  if (/do you have a valid driving licence\? are you looking for full-time or part-time work\?$/i.test(previous) && interest.test(s))
    return 'Thanks. Would you prefer full-time or part-time work?'
  if (/do you have a valid driving licence\?$/i.test(previous) && previous.split('?').length===2 && interest.test(s))
    return nextQuestion({licence:'valid'})
  if (/full-time or part-time work\?$/i.test(previous) &&
      specificHours.test(text.trim()))
    return continueAfterHours
  if (/do you have your own vehicle\?$/i.test(previous) &&
      /^my name is [a-z ]{2,60} i reside at [a-z ]{2,50} i own a private car and i hold a valid driving licen[cs]e for (?:private )?car if i am not mistaken in your advertisement you are looking for owners of private car or motorcycle$/.test(s))
    return 'Yes, we’re recruiting riders with their own vehicle. Thanks for confirming your car and licence. Are you looking for full-time or part-time work?'
  return null
}

function courtesy(text:string,previous:string) {
  if (text.length>112 || !/^[\p{Script=Latin} ,.!'’\r\n👍👌]+$/u.test(text)) return null
  const s=words(text)
  if (/^yes thanks anyway$/.test(s) && /^Thanks for clarifying when you’re available\. [^?\n]+ I can’t guarantee specific shifts yet\.$/u.test(previous))
    return 'You’re welcome. Feel free to check here if your availability changes.'
  if (/^ok(?:ay)? yes$/.test(s) && /^Understood, you’ll be working during \w+’s interview\. No appointment is booked\./u.test(previous) && !previous.includes('?'))
    return 'Thanks for letting us know. You can ask here about another interview date when you’re ready.'
  if (/^ok(?:ay)? maybe next time$/.test(s) && /interview time is separate from your working hours/.test(previous))
    return 'Of course. No visit has been booked. Feel free to check here when another date would suit you.'
  if (/^let me get my morality and i will recontact you$/.test(s) && /certificate of character/i.test(previous))
    return 'Of course. Message us here when you’re ready and we can check the interview dates then. Please keep your documents for the interview.'
  if (/^(?:ok(?:ay)? |yes )?(?:thanks|thanks anyway|thank you|ok|alr|merci|dacor|d accord|yes)$/.test(s) &&
      /^(?:Thanks for (?:clarifying when you’re available|explaining that you have a learner|explaining\. I’ve noted that you prefer part-time)|Je comprends que vous souhaitez obtenir votre certificat|Thanks for letting me know\. We don’t have a confirmed interview|Understood, you’ll be working during|The next interview window is |Eski ou pe demann si ou kapav vinn pou interview)/.test(previous)) {
    if (/\byes\b/.test(s) || previous.includes('?') || possiblePurchase(previous)) return null
    if (previous.startsWith('Je ')) return 'Avec plaisir. Vous pourrez nous réécrire ici lorsque vous serez prêt.'
    if (previous.startsWith('Eski ')) return 'Mersi. Pena okenn rezervasion pou lemoman. Ou kapav reekrir nou isi kan ou pare.'
    if (/\b(?:appointment|interview)\b/i.test(previous)) return 'You’re welcome. Nothing has been booked. You can check here for the next interview when you’re ready.'
    return 'You’re welcome. You can message us here with any other questions about the rider role.'
  }
  return null
}

// Every answer is derived from the native question and all the pending bubbles.
// Never claim a scheduled visit, alter a stage or update a delivery in this path.
export function privateAnswer(a:RecordRow,turns:Turn[],c:Control,diary:Slot[],worker=false) {
  const t=turns[0], settings=c.settings, now=Date.now()
  const booked=a.stage==='scheduled' && a.slot_id ? diary.find(s=>s.id===a.slot_id) : undefined
  if (!t?.privateProof || settings.mode!=='automatic' || !settings.collect || settings.intake!=='open' ||
      a.owner_id || a.owner_name || a.details || !a.contact || !['whatsapp','messenger'].includes(a.channel) ||
      (!booked && (a.stage!=='new' || a.slot_id)) || (booked && (!booked.end || Date.parse(booked.end)<=now)) ||
      !(+t.received<=now && now-+t.received<maxWait) || (t.storedReason && t.storedReason!==t.reason) ||
      (worker ? t.reason!==PRIVATE_REVIEW : t.reason!==null && !oldReasons.has(t.reason))) return null
  const count=turns.findIndex(x=>x.status==='sent' || x.team)
  if (count<1 || count>6 || turns.some((x,i)=>x.restricted || x.resolved || x.unsafeHistory || x.reviewProof==='failed' ||
      (x.team && (!x.team.form || !x.team.delivered)) || possiblePurchase(x.body) || stop.test(words(x.body)) ||
      (x.status && (x.status!=='sent' || !x.claimed || !x.reply || !x.outbound_id || !x.sent_at)) ||
      (i>=count && priorStop(words(x.body).replace(/^(?:hello )?thanks for (?:the )?prompt response\b/,'thanks for responding'))) ||
      (i<count && (x.status || x.team || x.sent_at || x.outbound_id || x.reply || x.claimed || x.received<=c.mode_since)))) return null
  const history=turns.map((x,i)=>i<count?{...x,reason:null}:x)
  const prior=turns[count],previous=prior.reply??''
  const pending=history.slice(0,count).reverse().map(x=>x.body)
  const text=pending.join('\n')
  const result=(draft:string|null)=>{
    if (!draft?.trim() || draft.length>1500 || turns.some(x=>x.reply===draft)) return null
    return {draft,count,history}
  }
  if (t.privateProof==='file') {
    if (booked || t.channelProof==='attachment') return null
    if (prior.team) return result('Thanks for your message. Please type your home town, vehicle, driving licence status and full-time or part-time preference here so we can continue your rider application. Please don’t send personal documents in chat.')
    return result('Thanks for your message. Could you type your answer to the rider application question here? Please don’t send identity documents in chat.')
  }
  if (prior.team) {
    if (booked) return null
    if (pending.length===1 && /^ok\s*👍\s*👌\s*merci a vou[sd]?[.! ]*$/iu.test(text.trim()))
      return result('Avec plaisir. Vous pouvez répondre au formulaire ici lorsque vous serez prêt. Gardez vos documents pour l’entretien.')
    if (history.some(x=>x.acknowledged || /interview|entretien|appointment/i.test(x.reply??''))) return null
    const window=available(diary,settings)[0]
    const reply=staffFormReply({text:pending,settings,diary,window})
    if (reply && !window && INTAKE_RECEIPTS.some(r=>reply.startsWith(r))) return null
    return result(reply)
  }
  if (!booked && previous===roseHillPrompt) return result(intakeReply(text,previous,history,settings,diary))
  if (!previous || /\b(?:orders?|products?|complaint|refund|purchase|withdrawn|stop|cancelled)\b/i.test(previous) ||
      (!topic.test(previous) && !isIntakePrompt(previous) && !isWorkRegionAcknowledgement(previous) &&
      !previous.endsWith('What day and time would be better for you?'))) return null
  // Reuse only approved self-contained job questions. Mixed questions,
  // generic times and locations without interview context stay protected.
  const standardAnswer=()=>{
    if (!settings.faq || text.length>240 || !/^[\p{Script=Latin} .,?!'’\r\n-]+$/u.test(text)) return null
    const parts=text.split(/[?\n]+/).map(s=>s.trim()).filter(Boolean)
    if (!parts.length || parts.length>3) return null
    const topics=parts.map(directTopic)
    if (topics.includes(null)) return termsAcknowledgement(text)
    if (topics.some(x=>x==='time' || x==='venue') &&
        !/\b(?:interview|entretien|office|biro|bureau)\b/i.test(text)) return null
    if (booked && topics.some(x=>x==='requirements'||x==='role')) return null
    const facts=t.reviewProof==='registered'||t.reviewProof==='direct' ? applicantFacts(history) :
      {vehicle:null,home:null,licence:null,availability:null}
    return jobQuestion({text,previous,facts,settings,diary,booked,acknowledged:t.acknowledged})
  }
  if (booked) {
    const region=workRegionResponse(history)
    if (region) {
      if (!settings.location.trim()) return null
      const confirmation=interviewConfirmation(booked,settings.location,region.language)
      if (previous===withWorkRegionPrompt(confirmation,region.language)) return result(region.draft)
      return null
    }
    if (!isWorkRegionAcknowledgement(previous) && !(['en','fr','mfe'] as const).some(lang=>
        previous===withWorkRegionPrompt(interviewConfirmation(booked,settings.location,lang),lang))) return null
    return result(privateFaq(text,previous,settings,diary) ?? standardAnswer())
  }
  // Never handle consent in this recovery path. A clear acceptance of an
  // exact open offer must go through the existing reservation transaction.
  if (acceptedWindow(text,previous,diary,settings.location) ||
      (count===2 && /^ok$/i.test(pending[0].trim()) && acceptedWindow(pending[1],previous,diary,settings.location))) return null
  // A question naming both work patterns isn't a choice between them.
  if (settings.faq && /are you looking for full-time or part-time work\?$/i.test(previous) &&
      !history.some(x=>x.acknowledged || x.team || /\b(?:interview|appointment|entretien|booked)\b/i.test(x.reply??'')) &&
      text.length<=160 && /^[a-z .,?!\r\n]+$/i.test(text)) {
    const request=words(text).replace(/ (?:please|pls|plz)$/,'')
    if (/^(?:what are the )?(?:working )?hours for (?:full time and part time|part time and full time)$/.test(request))
      return result('I don’t have confirmed working hours for full-time or part-time riders yet. Which days and times would suit you?')
    if (/^(?:yes i have everything )?(?:how much is|what is) the (?:salary|pay|rate) for (?:full time and part time|part time and full time)$/.test(request)) {
      const rate=payAnswer(settings.rate,'own','en')
      if (rate) return result(rate+' I don’t have a confirmed salary or separate rates for full-time and part-time work. Which would you prefer?')
    }
  }
  // An applicant can supply their vehicle or licence immediately after
  // asking about pay. Only strip whole, standalone positive statements
  // and only for this one FAQ. The answer never records a new fact.
  if (pending.length>=2 && pending.length<=3 && (t.reviewProof==='registered' || t.reviewProof==='direct') &&
      !history.some(x=>x.acknowledged || x.team || /\b(?:interview|appointment|entretien|booked)\b/i.test(x.reply??'')) &&
      !pending.some(x=>x.length>110 || !/^[a-z .!?]+$/i.test(x))) {
    const question=pending.filter(x=>!/^(?:i (?:have|own) (?:my own|a) (?:car|vehicle|van|motorcycle)|i have a valid driving licen[cs]e)[.!]*$/i.test(x.trim()))
    if (question.length===1 && /^(?:what (?:is|are) the )?(?:salary|pay|rate) and (?:the )?(?:working )?hours$/.test(words(question[0])))
      return result(privateFaq(question[0],previous,settings,diary))
  }
  const faq=privateFaq(text,previous,settings,diary)
  if (faq) {
    if (/^(?:yes+ )?what (?:kind|type) of deliver/.test(words(text)) && /own vehicle\?$/.test(previous))
      return result(faq+(applicantFacts(history).home ? ' Do you have a valid driving licence?' : ' Which town or village do you live in?'))
    return result(faq)
  }
  const standard=standardAnswer()
  if (standard) return result(standard)
  if (pending.some(x=>/\b(?:parcel|customer|order|purchase|price|invoice|complaint|ordered|buy|product)\b/.test(words(x)))) return null
  return result(visitReply(text,previous,settings,diary) ?? intakeReply(text,previous,history,settings,diary) ?? courtesy(text,previous))
}
