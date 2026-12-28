import { riderQuestion, riderFaqReply } from './rider-faq'
import { enquiryAnswer } from './fresh-enquiry'
import { overlapAnswer } from './overlapping-enquiry'
import { completesWorkPreference, workApplicationPrompt, workEnquiryReply, workPreferenceReply } from './work-pattern'
import { intakeFollowup } from './intake-followup'
import { deferredRegionQuestions, needsRoutineProof, routineQuestionReply } from './routine-question'
import { availabilityReply } from './availability-reply'
import { interviewAvailability } from './interview-availability'
import { certificateEditReply } from './certificate-edit'
import { zoneForLocality } from '../ads-region-zones'
import type { Control, RecordRow, Turn } from './store'
import type { Settings, Slot } from './contract'
import { mauritiusNow, todayInMauritius } from '../business-date'
import { applicantFacts } from './conversation'
import { acceptedWindow, alternateDateReply, certificateGuidance, interviewConfirmation, invitation, isReceiptInvitation, languages, offeredInterview, windowText, type Lang } from './invitations'
import { directTopic, intakeQuestions, jobQuestion, payAnswer } from './questions'
import { termsAcknowledgement } from './terms'
import { confirmsRoseHill, isIntakePrompt, roseHillPrompt, type IntakeFacts } from './intake'
import { formLicencePrompt } from './licence-answer'
import { licenceFormFacts } from './licence-form'
import { receiptForm } from './staff-receipts'
import { staffFormReply } from './staff-form'
import { calendarInfo, privateFaq } from './private-faq'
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
const tentativeVisit=/^will try my best[.!]?(?: *👍[🏻-🏿]?\uFE0F?)?$/iu
const repeatedIntake='Thanks for the details. Do you have your own vehicle? Which town or village do you live in?'
// A paused offer still explains the message. Only the sender may use the
// current calendar to decide whether the question can be answered.
export function isTentativeVisit(text:string,previous:string,diary:Slot[],location:string):boolean {
  return tentativeVisit.test(text.trim()) &&
    !!offeredInterview(previous,diary.map(slot=>({...slot,paused:false})),location)
}
function available(slots:Slot[],settings:Settings) {
  if (!settings.location.trim()) return []
  return slots.filter(s=>s.autoInvite && s.end && !s.paused && Date.parse(s.end)>Date.parse(s.start) &&
    Date.parse(s.start)>Date.now()+3600000).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
}

// The entire unanswered turn must ask for a later time. A separate "yes",
// refusal, condition or request for another day must never match a fragment.
export function isLaterInterviewRequest(bodies:string[],previous:string,diary:Slot[],location:string):boolean {
  const text=bodies.map(body=>body.trim()).join(' ').replace(/\s+/g,' ')
  const pair=(bodies.length===1 || (bodies.length===2 && /^a bit later please[.!]?$/i.test(bodies[0].trim()))) &&
    /^a bit later please[.!]? as i am not available in the time frame provided[.!]?$/i.test(text)
  if (!pair) {
    if (bodies.length!==1 || !/^[a-z ,]+[?!.]?$/i.test(text)) return false
    const s=words(text).replace(/ (?:instead|please)$/,'')
    const attend=/^(?:(?:can|could|may) i (?:come|attend)(?: (?:for|to) the interview)? )?(?:(?:a (?:bit|little) )?later|(?:in the )?afternoon)$/
    const slot=/^(?:is there|do you have|(?:can|could) i (?:get|have)) (?:a later|another|a different|an afternoon) (?:interview )?(?:time|slot)$/
    if (!attend.test(s) && !slot.test(s)) return false
    if (/^(?:later|afternoon)$/.test(s) && !/(?:please|[?])/i.test(text)) return false
  }
  return offeredInterview(previous,diary,location)?.lang==='en'
}

function laterInterviewReply(text:string,previous:string,earlier:Turn[],diary:Slot[],settings:Settings) {
  const open=available(diary,settings)
  const original=offeredInterview(previous,open,settings.location)
  if (!original) return null
  const day=todayInMauritius(new Date(original.slot.start))
  const afternoon=/afternoon/i.test(text)
  // Don't cycle back to an earlier offer or contradict a prior restriction.
  if (earlier.some(turn=>{
    const s=words(turn.body)
    return (/\b(?:if|unless|except|not|cannot|can t|unable|unavailable|busy)\b/.test(s) &&
      /\b(?:afternoons?|later|\d+ ?pm)\b/.test(s)) || /\b(?:only (?:in the )?mornings?|mornings? only)\b/.test(s)
  })) return null
  const candidate=open.find(slot=>{
    if (Date.parse(slot.start)<Date.parse(original.slot.end!) ||
        todayInMauritius(new Date(slot.start))!==day || todayInMauritius(new Date(slot.end!))!==day) return false
    const hour=mauritiusNow(new Date(slot.start)).getHours()
    return !afternoon || (hour>=12 && hour<18)
  })
  const draft=candidate
    ? 'Here’s a later interview time on the same day. No visit has been booked yet.\n\n'+invitation(candidate,settings.location,'en')
    : alternateDateReply(previous,open,settings.location)
  const next=draft && offeredInterview(draft,open,settings.location)
  if (next && earlier.some(turn=>turn.reply && offeredInterview(turn.reply,[next.slot],settings.location))) return null
  // An unanswered request for a later time stays available for the
  // next calendar sweep. Never repeat the declined morning or ask for a day.
  return next ? draft : null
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
      isReceiptInvitation(previous,INTAKE_RECEIPTS,current,settings.location,'en'))
    return offer('Thanks for confirming your vehicle. No visit is booked yet. To confirm the interview, please reply YES on its own.',current)
  if (/^why no free you already booked me in batch \d{1,2} [a-z]+ \d{4}$/.test(s))
    return 'I’m sorry for the confusion. I can’t verify an earlier booking from this chat. No appointment has been changed.'+
      (current?' The open interview is '+windowText(current,'en')+' (Mauritius time).':'')
  if (/^no (?:too )?far thank you next time provide address of work$/.test(s))
    return 'Thanks for letting us know. The interview venue is separate from the delivery area. I don’t have a confirmed work area to share.'
  // A request to come in a later month is a question, never consent.
  // Use only current availability in Mauritius. Don't assume a year.
  const month=/^i need to get my (?:morality certificate|certificate of character) first can i (?:schedule|book) (?:the |an? )?(?:meeting|interview) in (january|february|march|april|may|june|july|august|september|october|november|december)$/.exec(s)
  if (month && settings.faq) {
    const name=month[1][0].toUpperCase()+month[1].slice(1)
    const match=open.find(slot=>windowText(slot,'en').includes(' '+name+' '))
    return match ? offer(certificateGuidance.en+' Nothing has been booked yet.',match) :
      certificateGuidance.en+' I don’t have an open interview in '+name+' yet. Nothing has been booked. You can check here again for new dates.'
  }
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
const eveningHours=/^(?:ok(?:ay)? so )?part[ -]?time after (?:18(?:[ :]?00)?(?: pm)?|6 ?pm)\s+and (?:weekends? free|free (?:on )?weekends?)[.!]?$/i
const weekendQuestion='Thanks for letting us know you’re free after 6 pm and on weekends. I can’t promise evening shifts. For part-time deliveries, which days suit you, Saturday, Sunday or both? Would you prefer 8 am to noon or the afternoon?'
const bothWeekendMornings=/^(?:(?:saturday(?: and)? sunday(?: both)?|both(?: days)?) mornings?(?: at)? 0?8(?::00)? ?am)[.!]?$/i
const weekendDay=/^(?:saturday|sunday|both|saturday and sunday)[.! ]*$/i
const weekendComplete=/^(?:saturday|sunday|both|saturday and sunday) (?:mornings?|afternoons?)[.! ]*$/i
const weekendPeriod='Would you prefer 8 am to noon or the afternoon for those deliveries?'
const weekendPeriodAnswer=/^(?:mornings?|afternoons?|0?8(?::00)? ?(?:am)? ?(?:to|-) ?(?:noon|12(?::00)?(?: ?pm)?))[.!]?$/i
const weekendPreference='Thanks, I’ve noted your preferred days and times for part-time deliveries. These are preferences. Would you like to continue your rider application?'
const partTimeQuestion='Part-time availability can be for specific days or times, including weekends. Which days suit you? Would you prefer 8 am to noon or the afternoon?'
const fullAndPartQuestion='I don’t have confirmed working hours for full-time riders. '+partTimeQuestion
const hoursQuestion='I don’t have confirmed working hours for full-time or part-time riders yet. Which days and times would suit you?'
const workQuestion='Thanks for getting in touch about rider recruitment. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
const contactAnswer='You can reach our recruitment team right here in this chat. I don’t have a verified phone number to share. I’ve noted your request for the team.'
const continueAfterHours='Thanks for sharing your availability. The working hours haven’t been confirmed, so I can’t guarantee those shifts. Would you like to continue your rider application?'

// Only original private work questions can resume intake. Don't read a
// day or time as a request for an interview or as a promise of a shift.
const availabilityPrompts=new Set([
  workApplicationPrompt,partTimeQuestion,fullAndPartQuestion,hoursQuestion,
  'You can indicate a preference for part-time work, including weekends. I don’t have confirmed shifts to promise. Which days suit you, and would you prefer 8 am to noon or the afternoon?',
  'Thanks for confirming you’d like to continue. Which days and hours would you be available for deliveries?',
])
function verifiedPreferences(history:Turn[],count:number) {
  const [t]=history
  return count<=2 && t.privateProof==='text' && (t.reviewProof==='direct' || t.reviewProof==='registered') &&
    history[count]?.status==='sent' && !history.some((x,i)=>x.team || x.reason || x.acknowledged ||
      x.hasUpload || x.storedReason===attachmentHold || /\b(?:interview|appointment|entretien|booked)\b/i.test(x.reply??'') ||
      (i>=count && x.status && (!x.claimed || !x.sent_at || x.received>=x.claimed || x.claimed>x.sent_at || x.sent_at>=history[i-1].received ||
        +history[i-1].received-+x.sent_at>=86400000)))
}
function choseWeekendDay(day:Turn,question:Turn|undefined) {
  return day.reply===weekendPeriod && weekendDay.test(day.body.trim()) &&
    question?.status==='sent' && question.reply===weekendQuestion && eveningHours.test(question.body.trim())
}
function preferenceAnswer(text:string,history:Turn[],count:number) {
  if (!verifiedPreferences(history,count)) return null
  const prior=history[count], previous=prior.reply!, earlier=history[count+1]
  if (count===1 && choseWeekendDay(prior,earlier) && weekendPeriodAnswer.test(text.trim())) return weekendPreference
  // For an answer in two steps, prove that the original question and
  // first answer produced exactly the follow-up that was really sent.
  const combined=availabilityPrompts.has(previous)
  if (!combined && !(earlier?.status==='sent' && availabilityPrompts.has(earlier.reply!) &&
      completesWorkPreference(prior.body,previous,text))) return null
  const facts=applicantFacts(history.slice(count))
  if (facts.vehicle==='none' || facts.licence==='invalid' || facts.availability==='full') return null
  const next=intakeQuestions(facts,'en').find(q=>!history.some(x=>x.reply?.includes(q)))
  return workPreferenceReply(text,combined?workApplicationPrompt:previous,next)
}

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
  // Sometimes the vehicle/town prompt is repeated after the applicant
  // answered the licence and work questions in two bubbles. Reuse those
  // answers only after the original channel verifies the full transcript.
  const repeatedTown=/^(?:i )?am from ([a-z ]{2,45})[.!]?$/i.exec(t.body.trim())?.[1]?.toLowerCase()
  if (previous===repeatedIntake && history.length===7 && t.privateProof==='text' &&
      history.every(x=>!x.acknowledged && !x.team && !x.reason) &&
      /^yes i (?:hv|have) my own (?:vehicle|car|motorcycle)$/i.test(history[1].body.trim()) &&
      repeatedTown && (repeatedTown==='rosehill' || zoneForLocality(repeatedTown)) && !/^(?:fuel|modern)$/.test(repeatedTown) &&
      history[2].reply===previous && /^(?:full|part) time$/i.test(history[2].body.trim()) &&
      !history[3].status && /^yes i have my driving licen[cs]e$/i.test(history[3].body.trim()) &&
      history[4].reply==='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?' &&
      words(history[4].body)===words(t.body) && !history[5].status && /^yes i do (?:hv|have)$/i.test(history[5].body.trim()) &&
      history[6].reply==='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?' &&
      history[6].body==='Hello! Can I get more info on this?' && t.reviewProof==='registered') {
    const slot=available(diary,settings)[0]
    return slot ? 'Thanks for completing the rider application.\n\n'+invitation(slot,settings.location,'en') : null
  }
  // A yes here can confirm only the home or the wish to continue. Reuse
  // earlier facts exclusively when the full original exchange was verified.
  if (previous===continueAfterHours || previous===weekendPreference || previous===roseHillPrompt) {
    const source=history[1]
    if (!known || source?.status!=='sent' || source.reply!==previous || source.team ||
        history.some(x=>x.reason || x.acknowledged || /\b(?:interview|appointment|entretien|booked)\b/i.test(x.reply??''))) return null
    if (previous===continueAfterHours) {
      if (!(specificHours.test(source.body.trim()) || eveningHours.test(source.body.trim())) || !/^(?:sure|yes)[.!]*$/i.test(text.trim())) return null
    } else if (previous===weekendPreference) {
      const earlier=history[2], preference=source.body.trim()
      const together=earlier?.status==='sent' && earlier.reply===weekendQuestion
      if (!/^(?:sure|yes)[.!]*$/i.test(text.trim())) return null
      if (!(together && bothWeekendMornings.test(preference))) {
        const complete=together && eveningHours.test(earlier.body.trim()) && weekendComplete.test(preference)
        const split=earlier?.status==='sent' && choseWeekendDay(earlier,history[3]) && weekendPeriodAnswer.test(preference)
        if (!settings.faq || !verifiedPreferences(history,1) || (!complete && !split)) return null
      }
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
  // A past residence, an abbreviation or two different locations
  // cannot establish a current home. Ask for one unambiguous answer.
  if ((previous===repeatedIntake || previous==='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?') &&
      !history.some(x=>x.team || x.acknowledged || /interview|entretien|appointment/i.test(x.reply??''))) {
    if (/^yes i lived (?:in|at) [a-z ]{2,42}$/.test(s))
      return 'Thanks. Which town or village do you live in now?'
    if (/^yes (?:[a-z ]{2,32}) (?:and|or) [a-z ]{2,32}$/.test(s) &&
        !/\b(?:work|job|time|salary|pay|hours|days|vehicle|car|bike|licen[cs]e|not|no|need|want|call|interested|shift|later|instead|appointment|interview)\b/.test(s)) {
      const places=s.slice(4).split(/ (?:and|or) /)
      if (places.length===2 && places.every(place=>zoneForLocality(place) || place==='flacq'))
        return 'Thanks. You mentioned two places. Which one is your home town or village?'
    }
    if (/^yes(?: i (?:have|hv) my own (?:car|vehicle|motorcycle))? (?:q ?bornes?|p magnien)$/.test(s))
      return 'Thanks. Could you write the full name of your home town or village?'
    if (/^yes i (?:have|hv) my own (?:car|vehicle|motorcycle) (?:i )?am from rose ?hill$/.test(s)) {
      const facts=known ? applicantFacts(history) : null
      if (facts?.vehicle==='none' || facts?.licence==='invalid' || (facts?.home && facts.home!=='Rose Hill')) return null
      if (facts?.availability && !facts.licence) return 'Thanks for the details. Do you have a valid driving licence?'
    }
  }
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
    return 'Of course. '+certificateGuidance.en+' Message us here when you’re ready and we can check the interview dates then. Please don’t send documents in chat.'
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

// "Customer" normally protects a sales conversation. Only an exact rider
// rate question and its tracked answer can explain this pickup follow-up.
// Keep the exception local to the immediately preceding turn and this reply.
function pickupAfterRate(turns:Turn[],settings:Settings) {
  const [latest,prior]=turns
  if (!settings.faq || latest.privateProof!=='text' || prior?.status!=='sent' || prior.reason ||
      turns.some(x=>x.acknowledged || x.team || /\b(?:interview|appointment|entretien|booked)\b/i.test(x.reply??'')) ||
      !/^where to (?:take|collect|pick up) (?:the )?parcels[.?!]?$/i.test(latest.body.trim()) ||
      !/^what (?:do you |you )?mean by (?:a )?successful customer delivery(?: pls| please)?[.? ]*$/i.test(prior.body.trim())) return false
  const rate=payAnswer(settings.rate,'own','en')
  return !!rate && prior.reply==='A successful delivery means the customer has received the parcel. '+rate
}

// Every answer is derived from the native question and all the pending bubbles.
// Never claim a scheduled visit, alter a stage or update a delivery in this path.
export function privateAnswer(a:RecordRow,turns:Turn[],c:Control,diary:Slot[],worker=false) {
  const t=turns[0], settings=c.settings, now=Date.now()
  const booked=a.stage==='scheduled' && a.slot_id ? diary.find(s=>s.id===a.slot_id) : undefined
  if ((!t?.riderFaq && !t?.privateProof && !t?.uploadIntake && !t?.routineQuestion && !t?.staffReceipts && !t?.workPair && !t?.shiftExchange && !t?.overlap && !t?.noticeOpening) || settings.mode!=='automatic' || !settings.collect || settings.intake!=='open' ||
      a.owner_id || a.owner_name || a.details || !a.contact || !['whatsapp','messenger'].includes(a.channel) ||
      (!booked && (a.stage!=='new' || a.slot_id)) || (booked && (!booked.end || Date.parse(booked.end)<=now)) ||
      !(+t.received<=now && now-+t.received<maxWait) || (t.storedReason && t.storedReason!==t.reason) ||
      (worker ? t.reason!==PRIVATE_REVIEW : t.reason!==null && !oldReasons.has(t.reason))) return null
  if (riderQuestion(turns)) {
    if (t.status || t.team || t.claimed || t.reply || t.sent_at || t.outbound_id || t.received<=c.mode_since ||
        turns.some(x=>x.restricted || x.resolved || x.unsafeHistory || x.reviewProof==='failed')) return null
    const draft=riderFaqReply(turns,settings,booked)
    return draft && !turns.some(x=>x.reply===draft) ? {draft,count:1,history:turns} : null
  }
  if (t.uploadIntake) {
    const {count,draft}=t.uploadIntake
    if (booked || !settings.faq || t.status || t.team || turns.slice(0,count).some(x=>x.received<=c.mode_since)) return null
    return {draft,count,history:turns}
  }
  if (t.routineQuestion) {
    const {count}=t.routineQuestion
    if (!!booked!==(t.routineQuestion.kind==='bookedContents') || a.channel!=='whatsapp' || !settings.faq || t.status || t.team ||
        turns.some((x,i)=>x.restricted || x.resolved || x.unsafeHistory || x.reviewProof==='failed' ||
          (i<count && (x.received<=c.mode_since || x.status || x.sent_at || x.claimed || x.team || x.reply || x.outbound_id)))) return null
    const draft=routineQuestionReply(turns,settings,diary,booked)
    return draft && draft.length<=1500 && !turns.some(x=>x.reply===draft) ? {draft,count,history:turns} : null
  }
  if (a.channel==='whatsapp' && needsRoutineProof(turns)) return null
  if (t.overlap) return overlapAnswer(a,turns,c,worker)
  if (t.noticeOpening) {
    if (booked || !settings.faq || a.channel!=='messenger' || !t.team ||
        !t.noticeOpening.notices.includes(t.team.id) || turns.some(x=>x.received<=c.mode_since)) return null
    return {draft:t.noticeOpening.draft,count:turns.length,history:turns}
  }
  if (t.shiftExchange) {
    if (booked || !settings.faq || a.channel!=='whatsapp' || turns.slice(0,3).some(x=>x.received<=c.mode_since)) return null
    const draft=availabilityReply([{...t,privateProof:'text'},...turns.slice(1)],3)
    return draft ? {draft,count:3,history:turns} : null
  }
  if (t.workPair) {
    if (booked || !settings.faq || a.channel!=='whatsapp' || t.received<=c.mode_since ||
        turns.length!==2 || t.received.getTime()!==turns[1].received.getTime() ||
        (!worker && t.reason!==null)) return null
    const draft=workEnquiryReply(t.body,'Do you have your own vehicle?') ??
      workEnquiryReply(turns[1].body,'Do you have your own vehicle?')
    return draft ? {draft,count:2,history:turns} : null
  }
  if (t.staffReceipts) {
    const last=t.staffReceipts[1]
    if (booked || turns.length!==2 || !t.team || !last || last.id!==t.team.id || t.received<=c.mode_since ||
        now-+last.at<120000 || t.status || t.claimed || t.sent_at || t.outbound_id || t.reply ||
        turns.some(x=>x.unsafeHistory || x.restricted || x.resolved || x.acknowledged)) return null
    const checked=receiptForm(t.body)
    const window=available(diary,settings)[0]
    if (!checked || !window) return null
    const draft=staffFormReply({text:checked.form,settings,window})
    return draft && draft.length<=1500 ? {draft,count:1,history:turns} : null
  }
  const count=turns.findIndex(x=>x.status==='sent' || x.team)
  const pickup=!booked && count===1 && pickupAfterRate(turns,settings)
  if (count<1 || count>6 || turns.some((x,i)=>x.restricted || x.resolved || x.unsafeHistory || x.reviewProof==='failed' ||
      (x.team && (!x.team.form || !x.team.delivered)) || possiblePurchase(x.body) || stop.test(words(x.body)) ||
      (x.status && (x.status!=='sent' || !x.claimed || !x.reply || !x.outbound_id || !x.sent_at)) ||
      (i>=count && !(pickup && i===count) && priorStop(words(x.body).replace(/^(?:hello )?thanks for (?:the )?prompt response\b/,'thanks for responding'))) ||
      (i<count && (x.status || x.team || x.sent_at || x.outbound_id || x.reply || x.claimed || x.received<=c.mode_since)))) return null
  const history=turns.map((x,i)=>i<count?{...x,reason:null}:x)
  const prior=turns[count],previous=prior.reply??''
  const pending=history.slice(0,count).reverse().map(x=>x.body)
  const text=pending.join('\n')
  const result=(draft:string|null)=>{
    if (!draft?.trim() || draft.length>1500 || turns.some(x=>x.reply===draft)) return null
    return {draft,count,history}
  }
  if (t.correctedAnswer) return result(!booked && settings.faq && a.channel==='whatsapp' && count===3
    ? certificateEditReply(history) : null)
  if (pickup) return result('At the interview, we’ll confirm where riders collect parcels. You can apply for full-time or part-time work. If you prefer part-time, which days and times would suit you? We can’t guarantee specific shifts.')
  if (t.repeatGreeting) {
    if (booked || count!==4 || history.length!==5 || a.channel!=='whatsapp' || t.privateProof!=='text') return null
    return result('Merci, j’ai bien noté que vous avez une moto. Vous avez mentionné deux localités. Dans quelle ville ou quel village habitez-vous ?')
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
    if (!reply && count===1 && t.privateProof==='text' && !prior.status)
      return result(enquiryAnswer(t,settings,diary,'You can answer the rider questions here in writing. Please keep personal documents for the interview.'))
    return result(reply)
  }
  if (!booked && settings.faq && t.privateProof==='text') {
    const availability=availabilityReply(history,count) ?? intakeFollowup(history,count) ?? preferenceAnswer(text,history,count)
    if (availability) return result(availability)
  }
  // A relative day can cross midnight while the reply is waiting.
  // Quote only dated availability. Never bind "tomorrow" to a slot.
  if (!booked && count===1 && settings.faq && t.privateProof==='text' &&
      /^ok(?:ay)? for tomorrow around (?:0?[1-9]|1[0-2])[:rh][0-5]\d(?: ?[ap]m)?[.!]?$/i.test(text.trim()) &&
      previous.startsWith('The interview calendar shows ') &&
      previous.endsWith(' (Mauritius time). I can’t arrange a different time here.') &&
      !/[?\n]/.test(previous)) {
    const calendar=calendarInfo(settings,diary)
    return result(calendar ? 'No visit has been booked. To avoid any mix-up about the date, here are the current interview details. '+calendar : null)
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
    const confirmed=(lang:Lang)=>{
      const confirmation=interviewConfirmation(booked,settings.location,lang)
      return previous===withWorkRegionPrompt(confirmation,lang) ||
        (lang==='en' && previous===withWorkRegionPrompt(confirmation+'\n'+certificateGuidance.en,lang))
    }
    if (count===1 && settings.faq && t.privateProof==='text' && a.channel==='whatsapp' &&
        confirmed('en') && deferredRegionQuestions(history)) {
      const rate=payAnswer(settings.rate,'own','en')
      if (!rate || !offeredInterview(history[2].reply!,[{...booked,paused:false}],settings.location)) return null
      return result('Of course, you can discuss your preferred area at the interview. '+rate+
        ' For part-time work, you can share your available days, including weekends, and whether 8 am to noon or afternoons suit you. I can’t guarantee specific shifts or a fixed salary.')
    }
    const region=workRegionResponse(history)
    if (region) {
      if (!settings.location.trim()) return null
      if (confirmed(region.language)) return result(region.draft)
      return null
    }
    if (!isWorkRegionAcknowledgement(previous) && !languages.some(confirmed)) return null
    return result(privateFaq(text,previous,settings,diary) ?? standardAnswer())
  }
  // Never handle consent in this recovery path. A clear acceptance of an
  // exact open offer must go through the existing reservation transaction.
  if (acceptedWindow(text,previous,diary,settings.location) ||
      (count===2 && /^ok$/i.test(pending[0].trim()) && acceptedWindow(pending[1],previous,diary,settings.location))) return null
  // A driver asking about the role is continuing an application. The first
  // line is neither a vehicle answer nor consent to an interview. Only reuse
  // facts predating the two lines when the entire exchange was verified.
  if (previous===weekendPreference && count===2 && /^yes,? driver[.!]?$/i.test(pending[0].trim()) &&
      /^can i have more details on the job[.?!]?$/i.test(pending[1].trim())) {
    if (!settings.faq || a.channel!=='whatsapp' || t.privateProof!=='text' || prior.status!=='sent' ||
        !prior.claimed || !prior.sent_at || prior.claimed<=prior.received || prior.sent_at<prior.claimed ||
        prior.sent_at>=history[1].received || +t.received-+prior.sent_at>=86400000 ||
        t.received<=history[1].received || +t.received-+history[1].received>15*60000 ||
        history.some(x=>x.team || x.reason || x.acknowledged || /\b(?:interview|appointment|entretien|booked)\b/i.test(x.reply??''))) return null
    const facts=t.reviewProof==='registered' || t.reviewProof==='direct' ? applicantFacts(history.slice(count)) : null
    const rate=payAnswer(settings.rate,facts?.vehicle==='none'?'none':'own','en')
    const role='Riders deliver parcels to customers.'+(rate?' '+rate:'')+' We confirm parcel collection details at the interview.'
    if (facts?.vehicle==='none' || facts?.licence==='invalid') return result(role)
    const missing=facts ? intakeQuestions(facts,'en')[0] : 'Do you have your own vehicle?'
    if (missing) return result(role+' '+missing)
    const slot=available(diary,settings)[0]
    return result(slot ? role+'\n\n'+invitation(slot,settings.location,'en') : role+' You can check here for new interview dates.')
  }
  if (settings.faq && t.privateProof==='text' && !prior.team && (count===1 || count===3)) {
    const availability=interviewAvailability(pending,previous,diary,settings.location,
      history.slice(count+1).map(turn=>turn.reply??''))
    if (availability) return result(availability)
  }
  if (settings.faq && isLaterInterviewRequest(pending,previous,diary,settings.location))
    return result(laterInterviewReply(text,previous,history.slice(count),diary,settings))
  if (settings.faq && count===1 && !prior.team) {
    if ((previous===hoursQuestion || previous===partTimeQuestion || previous===fullAndPartQuestion) && eveningHours.test(text.trim())) return result(weekendQuestion)
    if (previous===weekendQuestion && bothWeekendMornings.test(text.trim().replace(/\s+/g,' '))) {
      if (history.some(x=>x.team || x.acknowledged || x.reason || /interview|appointment|entretien/i.test(x.reply??''))) return null
      const facts=t.reviewProof==='direct'||t.reviewProof==='registered' ? applicantFacts(history) : null
      const slot=available(diary,settings)[0]
      if (slot && facts?.home && facts.vehicle==='own' && facts.licence==='valid' && facts.availability==='part' &&
          eveningHours.test(prior.body.trim()))
        return result('Thanks, I’ve noted your preference for Saturday and Sunday mornings from 8 am. We can’t guarantee specific shifts. The interview time is separate.\n\n'+invitation(slot,settings.location,'en'))
      return result(weekendPreference)
    }
    if (previous===weekendQuestion && weekendComplete.test(text.trim())) return result(weekendPreference)
    if (previous===weekendQuestion && weekendDay.test(text.trim())) return result(weekendPeriod)
    if (previous===workQuestion && /^i['’]m looking for part timer[.!]?$/i.test(text.trim()))
      return result('Thanks for explaining that you prefer part-time work. Do you have a valid driving licence?')
    if (previous.startsWith('You can reach our recruitment team right here in this chat.') &&
        /^can i come earlier like 8am\??$/i.test(text.trim())) {
      const earlier=history[2]
      const context=/\b(?:interview|entretien)\b/i.test(prior.body) ||
        ((t.reviewProof==='direct' || t.reviewProof==='registered' || t.contactAfterOffer) && earlier?.status==='sent' &&
          earlier.reply && !earlier.team && !earlier.reason && earlier.sent_at && earlier.sent_at<prior.received &&
          offeredInterview(earlier.reply,diary,settings.location))
      return result(previous===contactAnswer && context ? privateFaq(text,previous,settings,diary) : null)
    }
    // The native check covers the repeated question and the tentative
    // message that triggered it. Only full proof can recover a prior offer.
    const repeat=previous===repeatedIntake && tentativeVisit.test(prior.body.trim()) &&
      /^already (?:forward(?:ed)?|sent|provided) (?:these|the|my) details[.!]?$/i.test(text.trim())
    const tentative=isTentativeVisit(text,previous,diary,settings.location)
    const another=/^(?:(?:can|could) i (?:get|have|come on) )?(?:another|a different) (?:interview )?(?:date|day)(?: please)? *[?!.]?$/i.test(text.trim())
    if (repeat || tentative || another) {
      const older=history[2]
      const verified=(t.repeatedOffer || t.reviewProof==='registered' || t.reviewProof==='direct') && older?.status==='sent' &&
        !older.team && !older.reason && older.sent_at && older.sent_at<prior.received
      const sent=repeat ? (verified ? older.reply : null) : previous
      const open=available(diary,settings)
      const offered=sent && offeredInterview(sent,open,settings.location)
      if (another) return result(offered ? alternateDateReply(previous,open,settings.location) : null)
      const apology='Sorry for asking again. You don’t need to resend your application details.'
      if (!offered || offered.lang!=='en') return result(repeat
        ? apology+' I can’t verify the earlier invitation here. You can ask for the current interview dates in this chat.' : null)
      // Keep the complete offer attached so only a new explicit answer
      // can confirm this still-open visit through the normal booking path.
      return result((repeat ? apology : 'Thanks for letting us know.')+
        ' No visit has been booked yet. If you can attend, please confirm below.\n\n'+invitation(offered.slot,settings.location,'en'))
    }
  }
  // A question naming both work patterns isn't a choice between them.
  if (settings.faq && /are you looking for full-time or part-time work\?$/i.test(previous) &&
      !history.some(x=>x.acknowledged || x.team || /\b(?:interview|appointment|entretien|booked)\b/i.test(x.reply??'')) &&
      text.length<=160 && /^[a-z .,?!\r\n]+$/i.test(text)) {
    const request=words(text).replace(/ (?:please|pls|plz)$/,'')
    if (/^(?:what are the )?(?:working )?hours for (?:full time and part time|part time and full time)$/.test(request))
      return result(fullAndPartQuestion)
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
  // Keep the existing interview, intake and FAQ paths first. A question
  // about a date isn't consent. Resume with the last unanswered prompt.
  if (count===1 && t.privateProof==='text' && prior.status==='sent' && prior.sent_at &&
      prior.sent_at<t.received && +t.received-+prior.sent_at<86400000 &&
      !history.some(x=>x.team || x.acknowledged || x.reason || x.storedReason===attachmentHold ||
        /appointment|interview|entretien|booked/i.test(x.reply??'')) &&
      (isIntakePrompt(previous) || previous===weekendPreference)) {
    const next=previous===weekendPreference ? 'Would you like to continue your rider application?' :
      intakeQuestions({vehicle:null,licence:null,availability:null,home:null},'en').find(q=>previous.endsWith(q))
    const followup=next && enquiryAnswer(t,settings,diary,next)
    if (followup) return result(followup)
  }
  if (pending.some(x=>/\b(?:parcel|customer|order|purchase|price|invoice|complaint|ordered|buy|product)\b/.test(words(x)))) return null
  return result(visitReply(text,previous,settings,diary) ?? intakeReply(text,previous,history,settings,diary) ?? courtesy(text,previous))
}
