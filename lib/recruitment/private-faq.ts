import { todayInMauritius } from '../business-date'
import type { Settings, Slot } from './contract'
import { certificateGuidance, windowText } from './invitations'
import { payAnswer } from './questions'
import { isWorkRegionAcknowledgement } from './work-regions'

// The caller verifies the private thread, exact preceding sent message and
// sender again before sending. Match the whole applicant turn, including
// split lines. No applicant text becomes reply text, facts or consent.
const rolePrompt=/\b(?:riders?|recruitment|application|own vehicle|driving licen[cs]e|part[ -]time|working hours|successful customer delivery|shifts?|shift time|interview|entretien)\b/i
const interviewPrompt=/\b(?:interview|entretien|certificate of character|morality|what day and time would be better for you)\b|^You can reach our recruitment team right here in this chat\./i
const day='(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)'
const requestedDays=new RegExp('^'+day+' or '+day+'$')
const hour='(?:0?[1-9]|1[0-2]) ?(?:am|pm)'
const options=new RegExp('^(?:on )?'+day+'(?: morning| afternoon| evening)? is it possible(?: or (?:on )?'+day+'(?: morning| afternoon| evening)?)?$')
const earlier=new RegExp('^(?:can|could|may) i (?:come|attend) (?:earlier|later)(?: (?:like|at|around) '+hour+')?$')
const afterWork=new RegExp('^(?:i work (?:from )?'+hour+' (?:to )?'+hour+' )?can (?:it|we|i) (?:be )?reschedule(?:d)? (?:after|before) '+hour+'$')
const afternoon=new RegExp('^(?:on )?'+day+' afternoon works? for me (?:as of|from) noon (?:till|until) anytime$')

export function calendarInfo(settings:Settings,diary:Slot[]) {
  if (!settings.location.trim()) return null
  const threshold=Date.now()+3600000
  const times=diary.filter(s=>s.autoInvite===true && !s.paused && s.end &&
    Date.parse(s.start)>threshold && Date.parse(s.end)>Date.parse(s.start) &&
    todayInMauritius(new Date(s.start))===todayInMauritius(new Date(s.end)))
    .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
  if (!times.length) return 'I don’t have another published interview time to share right now. You can check back here for new dates.'
  const upcoming=[...new Set(times.slice(0,2).map(s=>windowText(s,'en')))]
  return 'The interview calendar shows '+upcoming.join(' and ')+' (Mauritius time). I can’t arrange a different time here.'
}

export function privateFaq(text:string,previous:string,settings:Settings,diary:Slot[]):string|null {
  if (settings.mode!=='automatic' || settings.intake!=='open' || !settings.collect || !settings.faq ||
      !text || text.length>250 || !/^[a-zA-Z0-9 .,?!'’()\r\n-]+$/.test(text) ||
      (!rolePrompt.test(previous) && !interviewPrompt.test(previous) && !isWorkRegionAcknowledgement(previous)) ||
      /\b(?:orders?|products?|refund|complaint|purchase|cancell?ed|withdrawn|stop)\b/i.test(previous)) return null
  const s=text.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()
    .replace(/^(?:hi|hello|please) /,'').replace(/ (?:please|pls|plz|thanks)$/,'')
  // An affirmative following an invitation or appointment is never a FAQ.
  if (/^(?:yes+|ok(?:ay)?)\b/.test(s) && /\b(?:attend|reply yes|booked|appointment|interview|entretien)\b/i.test(previous)) return null
  if (/^(?:yes+ )?what (?:kind|type) of deliver(?:y|ies)(?: is it| do you do)?$/.test(s) ||
      /^(?:yes my private car )?is it foodstuff or (?:ordered )?parcel delivery$/.test(s)) {
    return 'Riders deliver parcels to customers. I can’t confirm the contents of individual parcels.'
  }
  const payAndHours=/^(?:ok(?:ay)? )?(?:(?:i need to know|what are) the conditions? )?(?:about |what (?:is|s) the )?(?:salary|pay|rate) (?:and )?(?:the )?(?:work|working) hours(?: for (?:a )?(?:part|full) ?timers?)?$/.test(s)
  if (payAndHours) {
    const rate=payAnswer(settings.rate,'own','en')
    return rate ? rate+' I don’t have confirmed working hours or a fixed salary to quote. Which days and hours would suit you?' : null
  }
  const conditions=/^(?:i can use (?:my (?:sister|brother)(?: s)?|a family member s) car )?(?:can|may|could) i know the conditions? and (?:remuneration|remunation|pay)$/.test(s)
  const success=/^(?:yes )?what (?:do you |you )?mean by (?:a )?successful customer delivery$/.test(s)
  if (conditions || success || /^(?:ok(?:ay)? )?(?:and )?(?:what is the )?(?:rate|pay) per (?:delivery|parcel)$/.test(s)) {
    const rate=payAnswer(settings.rate,'own','en')
    if (!rate) return null
    if (conditions) return rate+(s.startsWith('i can use ')
      ? ' I can’t confirm whether a borrowed car qualifies or what other terms would apply.'
      : ' I don’t have confirmed details about other working conditions yet.')
    if (success) return 'A successful delivery means the customer has received the parcel. '+rate
    return rate
  }
  if (/^(?:ok(?:ay)? )?(?:if ever you know the time )?(?:can|could) you (?:plz |please |pls )?(?:reach out to me|let me know|message me|call me)(?: when you know the time)?$/.test(s) &&
      /\b(?:working hours|shift times?|shifts)\b/i.test(previous)) {
    return 'The working hours are still unconfirmed. I can’t arrange a callback or send a later update. You can check back in this chat.'
  }
  if (/^(?:ok(?:ay)? )?(?:can|may|could) i call (?:on )?this number(?: tomorrow(?: morning| afternoon)?)?(?: for more details)?(?: please| pls| plz)?(?: yes i (?:do )?have (?:my |a )?valid driving licen[cs]e(?: car)?)?$/.test(s)) {
    return 'I can’t confirm whether this number accepts calls. You can ask your questions about the rider role right here.'
  }
  if (/^(?:can (?:it|this|the job) be part ?time|is part ?time (?:work )?(?:possible|available))$/.test(s)) {
    return 'You can indicate a preference for part-time work, including weekends. I don’t have confirmed shifts to promise. Which days suit you, and would you prefer 8 am to noon or the afternoon?'
  }
  if (!interviewPrompt.test(previous)) return null
  if (/^(?:i (?:dnt|dont|don t|do not) (?:hv|have) (?:my |the |a )?(?:morality|certificate of character)(?: yet)?|(?:can|may) i (?:come|attend) without (?:my |a )?(?:morality|certificate of character))$/.test(s)) {
    return certificateGuidance.en+' Please don’t send documents in this chat.'
  }
  // Alternatives are preferences only. Use dated windows from the
  // current calendar instead of interpreting "tomorrow" after midnight.
  if (requestedDays.test(s) && previous.startsWith('The only interview date I can offer right now is ') &&
      previous.endsWith('Which day would suit you better?')) return calendarInfo(settings,diary)
  if (options.test(s) || earlier.test(s) || afterWork.test(s) ||
      (afternoon.test(s) && /\bwhat day and time would be better for you\?/i.test(previous))) return calendarInfo(settings,diary)
  return null
}
