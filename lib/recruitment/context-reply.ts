import { formLicencePrompt } from './licence-answer'
import { licenceContinuation } from './licence-continuation'
import { todayInMauritius } from '../business-date'
import type { Slot } from './contract'
import type { Control, RecordRow, Turn } from './store'
import { conversation } from './conversation'
import { CHECKED, FOLLOWUP } from './pending'
import { reviewStatus } from './review-status'
import { acceptedWindow, invitation, isCertificateAcceptance, isExplicitFrenchAcceptance, offeredInterview, windowText } from './invitations'
import { canFollowup } from './followup-reader'
import { verifiedClosing } from './verified-closings'
import { recruitmentGreetingLanguage } from './routing'

const words=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/['’]/g,'').replace(/[^a-z0-9]+/g,' ').trim()

// Read a previous invitation even if it has since been paused. Never use a
// copy of the calendar for consent or to decide what is available now.
function originalOffer(text:string,diary:Slot[],place:string) {
  const matches=diary.filter(slot=>slot.end && offeredInterview(text,[{...slot,paused:false}],place))
  return matches.length===1 ? matches[0] : undefined
}

function openAfter(diary:Slot[],day:string,turns:Turn[],place:string) {
  const candidate=diary.filter(s=>s.autoInvite && !s.paused && s.end && Date.parse(s.start)>Date.now()+3600000 &&
    Date.parse(s.start)<Date.parse(s.end) && todayInMauritius(new Date(s.start))>day)
    .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))[0]
  if (!candidate || !place.trim() || turns.some(t=>t.reply && offeredInterview(t.reply,[candidate],place))) return null
  return candidate
}

function answerQuestion(a:RecordRow,turns:Turn[],c:Control,diary:Slot[]) {
  const {pending,previous}=conversation(turns)
  const prompt=previous?.reply
  if (!prompt || !c.settings.faq || pending.some(t=>t.body.length>250 ||
      !/^[\p{Script=Latin}\d .,?!'’:\r\n-]+$/u.test(t.body))) return null
  const place=c.settings.location
  const text=words(pending.map(t=>t.body).join(' '))
  if (a.stage==='scheduled') {
    const visit=diary.find(s=>s.id===a.slot_id)
    if (!visit?.end || Date.parse(visit.end)<=Date.now() || !place.trim() ||
        !prompt.startsWith('Thanks, your rider interview is confirmed for '+windowText(visit,'en')+'.\n'+place.trim())) return null
    // An applicant requesting a different time is not cancelling. Give
    // current availability without offering to move the appointment.
    if (!/\b(?:can (?:we|i) (?:change|move) (?:the |my )?(?:time|timing|interview)|is (?:there )?another (?:time|day|date) (?:available|possible))\b/.test(text) ||
        /\b(?:cancel|withdraw|remove|book|call|instead|stop|not interested|no longer)\b/.test(text) ||
        pending.some(t=>(t.body.match(/\?/g)?.length??0)>1) ||
        !/^(?:(?:sorry|it was a mistake from my side) )*(?:can (?:we|i) (?:change|move) (?:the |my )?(?:time|timing|interview)|is (?:there )?another (?:time|day|date) (?:available|possible))(?: if possible)?(?: please)?(?: ill be in mauritius by \d{1,2} \d{2} that day it will be quite difficult)?(?: any other day after the \d{1,2} should be okay)?$/.test(text)) return null
    const day=todayInMauritius(new Date(visit.start))
    const after=/after the (\d{1,2})/.exec(text)
    if (after && Number(after[1])!==Number(day.slice(-2))) return null
    if (diary.some(s=>s.end && !s.paused && s.autoInvite && s.id!==visit.id && Date.parse(s.start)>Date.now())) return null
    return 'Thanks for letting us know. There isn’t another interview time open at the moment. Your booking for '+windowText(visit,'en')+' is unchanged. Please check back here for a later date.'
  }
  const prior=originalOffer(prompt,diary,place)
  if (/\b(?:no confirmed|don’t have a confirmed|don't have a confirmed) (?:shift time|working hours|schedule)\b/i.test(prompt) &&
      /^(?:ok(?:ay)? )?(?:if ever you know the time )?(?:can|could) you (?:plz |please )?(?:reach out to me|let me know|message me)(?: when you know the time)?$/.test(text))
    return 'I can’t schedule a callback or promise a message later. The working hours are still unconfirmed. You can check back in this chat before deciding whether to apply.'
  if (prior && /^(?:what is|whats|what does) (?:a |the )?brn(?: certificate| mean)?(?: plz| pls| please)?$/.test(text)) {
    const intro='BRN means Business Registration Number. Please bring your business registration certificate if you have one. You can attend without it if you’re willing to apply. Please don’t send documents in this chat.'
    // Keep the invitation linked to the next explicit answer.
    const offered=offeredInterview(prompt,diary,place)
    const next=offered?.slot??openAfter(diary,todayInMauritius(new Date(prior.start)),turns,place)
    return next ? intro+'\n\n'+invitation(next,place,'en') : intro
  }
  if (prior && /^(?:i (?:dont|dnt|do not) ride (?:a )?motorcycle )?i have (?:a )?car licen[cs]e only is that ok(?:ay)?$/.test(text)) {
    const intro='Thanks for clarifying. You can discuss your car licence at the interview. I can’t confirm eligibility for a vehicle here.'
    const offer=offeredInterview(prompt,diary,place)
    return offer ? intro+'\n\n'+invitation(offer.slot,place,offer.lang) : intro
  }
  if (prior && /^(?:no )?(?:sorry )?im free (?:as )?from (?:1[3-9]|2[0-3])(?:h|hrs)(?: thats why i asked for (?:a )?part time job)?$/.test(text)) {
    if (diary.some(s=>s.autoInvite && s.end && !s.paused && Date.parse(s.end)>Date.now() &&
      Number(new Date(s.end).toLocaleTimeString('en-GB',{timeZone:'Indian/Mauritius',hour:'2-digit',hourCycle:'h23'}))>12)) return null
    return 'Thanks for explaining. The interview time is separate from your working hours. There’s no afternoon interview open at the moment. Would a morning on another day be possible?'
  }
  if (prior && /^(?:sorry|sry) im still working (?:im a [a-z ]{1,40} )?i (?:dont|dnt) think it will be? possible i will be? on duty(?: however im free for a call chat at any time (?:and|n) meet afterwards(?: tks for reply)?)?$/.test(text)) {
    const alternative=openAfter(diary,todayInMauritius(new Date(prior.start)),turns,place)
    if (alternative) return 'Thanks for letting us know. I can’t arrange a phone interview here, but there’s a later date available.\n\n'+invitation(alternative,place,'en')
  }
  if (/^(?:no|unfortunately no|sorry no)$/.test(text)) {
    const old=prior??diary.find(s=>s.end && s.paused &&
      prompt.endsWith('Nothing has been booked. Would that date suit you?') &&
      prompt.includes('The only open interview is '+new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',weekday:'long',day:'numeric',month:'long'}).format(new Date(s.start)).replace(',','')+' between 10 am and noon'))
    if (!old) return null
    const next=openAfter(diary,todayInMauritius(new Date(old.start)),turns,place)
    if (next) return 'Thanks for letting us know. Here’s another interview date.\n\n'+invitation(next,place,'en')
  }
  if (text==='yes' && prompt.endsWith('I don’t have a confirmed fixed salary. Would you like to continue on that basis?') &&
      prompt.includes('Rs '+c.settings.rate+' per successful customer delivery with your own vehicle.') &&
      !turns.some(t=>t.reply && /interview|entretien/i.test(t.reply)))
    return 'Thanks for confirming you’d like to continue. Which days and hours would you be available for deliveries?'
  return null
}

// A weekday can disambiguate the reply to our second invitation, but it
// must never pick a new slot. Check both tracked sends, the applicant's
// full answer and the current diary again under the sender lock.
export function weekdayAcceptance(history:Turn[],diary:Slot[],place:string) {
  const latest=history[0]
  const [last,repeat,first]=latest.weekdayPair ? history.slice(1) : history
  const match=/^(yes,? i can attend) on (monday|tuesday|wednesday|thursday|friday|saturday|sunday)[.!]?$/i.exec(last?.body.trim())
  if (!match || !(latest.weekdayPair || latest.recentExchange) || !['registered','direct'].includes(latest.reviewProof??'') ||
      (latest.weekdayPair && !/^yes$/i.test(latest.body.trim())) ||
      !repeat?.reply || !first?.reply || !/^yes i can[.!]?$/i.test(repeat.body.trim()) ||
      [first,repeat].some(t=>t.team || t.status!=='sent' || !t.outbound_id || !t.sent_at || !t.claimed ||
        t.reason || t.claimed<=t.received || t.sent_at<t.claimed) ||
      !first.sent_at || !repeat.sent_at || first.sent_at>=repeat.received || repeat.sent_at>=last.received ||
      +last.received-+first.sent_at>=7*86400000) return null
  const weekday=new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',weekday:'long'})
  const candidates=diary.filter(s=>s.autoInvite && !s.paused && s.end && Date.parse(s.end)>Date.now() &&
    Date.parse(s.start)<Date.parse(s.end) && weekday.format(new Date(s.start)).toLowerCase()===match[2].toLowerCase())
  if (candidates.length!==1 || Date.parse(candidates[0].start)<=Date.now()) return null
  const suffix='\n\n'+invitation(candidates[0],place,'en')
  if (first.reply!=='Thanks for completing the rider application.'+suffix ||
      repeat.reply!=='Just to make sure I have the right date, please reply YES on its own to the invitation below. Nothing has been booked yet.'+suffix) return null
  // Only after proving the day do we pass the explicit assent to the
  // original consent checker. Never manufacture a yes or call a model.
  return acceptedWindow(latest.weekdayPair ? latest.body : match[1],repeat.reply,candidates,place)
}

// Re-enter only when a *new supported action* exists. A previous check is
// not proof of an unchanged channel. Rebuild that proof at every stage.
export function contextualAction(a:RecordRow,turns:Turn[],c:Control,diary:Slot[],worker=false) {
  const t=turns[0]
  if (!t || (worker ? t.reason!==FOLLOWUP : (t.reason!==null && t.reason!==CHECKED)) ||
      (t.storedReason && t.storedReason!==t.reason) || t.verifiedIntakeQuote || t.verifiedLicenceQuote ||
      verifiedClosing(a,turns,diary,c.settings)) return null
  const history=[{...t,reason:null},...turns.slice(1)]
  if (t.weekdayPair && a.stage==='new' && !a.slot_id && reviewStatus(a,history,c,false,'weekday')==='eligible' &&
      weekdayAcceptance(history,diary,c.settings.location))
    return {kind:'accept' as const,history,weekday:true as const}
  const intake=reviewStatus(a,history,c)==='eligible'
  const exchange=t.recentExchange && reviewStatus(a,history,c,false,'exchange')==='eligible'
  if (!intake && !exchange) return null
  const licence=intake && licenceContinuation(a,history,c,diary)
  if (licence) return {kind:'answer' as const,history,draft:licence}
  const {pending,previous}=conversation(history)
  // A registered ad's single standard greeting already has a deterministic
  // first response with its own live source check.
  if (history.length===1 && recruitmentGreetingLanguage(t.body)) return null
  // Answer the question, not the generic ad greeting. Require both
  // original messages, an exact registered source and no prior exchange.
  if (intake && c.settings.faq && !previous && history.length===2 && pending.length===2 &&
      t.reviewProof==='registered' && recruitmentGreetingLanguage(pending[0].body)==='en' &&
      /^(?:working hours|hours working|what are the working hours)(?: please| pls| plz)?[?.!]*$/i.test(t.body.trim()))
    return {kind:'answer' as const,history,draft:'I don’t have confirmed working hours for riders yet. Are you looking for full-time or part-time work?'}
  if (previous?.reply && !previous.team) {
    if (intake && exchange && pending.length===1 && a.stage==='new' && !a.slot_id &&
        weekdayAcceptance(history,diary,c.settings.location))
      return {kind:'accept' as const,history,weekday:true as const}
    const answer=t.body.trim()
    const certificate=isCertificateAcceptance(answer) && (intake || exchange) &&
      !t.team && !t.verifiedIntakeQuote && !t.verifiedLicenceQuote && !t.restricted && !previous.reason &&
      previous.status==='sent' && previous.outbound_id && previous.sent_at && previous.sent_at<t.received
    if (pending.length===1 && a.stage==='new' && !a.slot_id &&
        (certificate || (intake && isExplicitFrenchAcceptance(answer))) &&
        acceptedWindow(answer,previous.reply,diary,c.settings.location))
      return {kind:'accept' as const,history}
    const draft=answerQuestion(a,history,c,diary)
    if (draft && !turns.some(x=>x.reply===draft)) return {kind:'answer' as const,history,draft}
  }
  if (intake && previous?.team?.form && previous.team.delivered && pending.length===1 && t.body.length<700 &&
      !/[?@<>]|https?:|\b(?:no licence|invalid|suspend\w*|expired|cancel|stop|withdraw\w*|not interested|not valid)\b/iu.test(t.body) &&
      /^(?:DL|Drivers? licen[cs]e)\s*:\s*(?:private )?car(?: licen[cs]e)?\s*$/imu.test(t.body) &&
      /^Own (?:car|vehicle\s*:\s*yes)\s*$/imu.test(t.body) && /^(?:Avl|Availability)\s*:\s*(?:full|part)[ -]time\s*$/imu.test(t.body) &&
      !turns.some(x=>x.reply && /valid (?:driving )?licen[cs]e|interview|entretien/i.test(x.reply)))
    return {kind:'answer' as const,history,draft:formLicencePrompt}
  if (intake && canFollowup(history,c.settings,diary)) return {kind:'reader' as const,history}
  return null
}
