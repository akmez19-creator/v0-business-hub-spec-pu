import { INTAKE_RECEIPTS, isFollowUpInvitation } from './application'
import { isRecruitmentThanks } from './closing'
import type { Settings, Slot } from './contract'
import { isReceiptInvitation, languages, offeredInterview, windowText } from './invitations'
import { isIntakePrompt } from './intake'
import { CHECKED } from './pending'
import { protectedInput } from './protected-input'
import type { RecordRow, Turn } from './store'
import { isTermsAcknowledgement } from './terms'
import { isWorkRegionAcknowledgement, withWorkRegionPrompt, workRegionLanguage, workRegions } from './work-regions'

// Display only. A quiet chat must never change the application, resolve a
// turn, grant interview consent or prevent a later reply to the same offer.
const thankYou = (text:string) => isRecruitmentThanks(text) || /^(?:thnks|thanks a lot|noted,? (?:thanks|thank you)|ok alr|dacor|daccord)[.!]*$/iu.test(text)
const attendance = /^(?:i(?:['’]ll| will) be there|je serai l[àa]|mo pou vini)[.! ]*(?:🙏[🏻-🏿]?\uFE0F?)?$/iu
const later = /^(?:ok(?:ay)?[,.!]? )?(?:i(?:['’]ll| will) |will )let you know[.!]*$/iu

// Only recognize finished replies. Ordinary intake requests, questions
// about another date and qualified promises must still be followed up.
function finalAnswer(reply:string) {
  if (/[?？\r\n]/u.test(reply)) return false
  return isTermsAcknowledgement(reply) ||
    /^Thanks for letting me know you’re available after \d{1,2} [A-Za-z]+\. No interview is booked\. I don’t have a confirmed date for then yet\. You can check back here for the next opening\.$/u.test(reply) ||
    /^Thanks for letting me know\. We don’t have a confirmed interview on \d{1,2} [A-Za-z]+ at the moment\. The invitation asks you to bring your Certificate of Character, and I can’t confirm an exception\. No appointment has been booked\. You can check back here for a later date\.$/u.test(reply) ||
    /^Je comprends que vous souhaitez obtenir votre certificat de moralité avant l’entretien\. Je n’ai pas encore de créneau confirmé pour \p{L}+\. Aucun rendez-vous n’a été réservé\. Vous pouvez revenir dans cette conversation pour vérifier les prochaines dates\.$/u.test(reply)
}

function confirmation(reply:string,slot:Slot,location:string) {
  if (!location.trim() || !slot.end || !(Date.parse(slot.end)>Date.parse(slot.start))) return false
  if (reply==='You’re welcome to attend your confirmed interview. The recruitment team can discuss the rider role and any questions about the requirements with you there.') return true
  const prefix={
    en:'Thanks, your rider interview is confirmed for ',
    fr:'Merci, votre entretien de livreur est confirmé pour le ',
    mfe:'Mersi, ou interview pou travay livreur konfirme pou le ',
  }
  return languages.some(lang=>{
    const exact=prefix[lang]+windowText(slot,lang)+'.\n'+location.trim()
    return reply===exact || reply===withWorkRegionPrompt(exact,lang)
  })
}

// Only the optional region question can be deferred. After a preference
// was acknowledged, verify the exact region and its original appointment.
// These messages neither add regions nor confirm attendance.
function regionClosing(text:string,turns:Turn[],slot:Slot,place:string) {
  const [last,prior]=turns
  const deferred=/^i will answer this question in the interview,? thank you[.!]?$/i.test(text)
  const flexible=/^yes(?:,? if there['’]s other region also it['’]s not a problem)?[.!]?$/i.test(text)
  if ((!deferred && !flexible) || !slot.end || !(Date.parse(slot.end)>Date.now()) ||
      !prior.reply || last.received.getTime()>Date.now() ||
      turns.slice(1).some(t=>!t.status && t.body!=='Hello! Can I get more info on this?' && /[?？]/u.test(t.body))) return false
  const source=deferred ? prior : turns[2]
  if (!source?.reply || !workRegionLanguage(source.reply) || !confirmation(source.reply,slot,place) ||
      source.status!=='sent' || !source.claimed || source.claimed<=source.received ||
      !source.sent_at || source.sent_at<source.claimed || source.sent_at>=last.received ||
      +last.received-+source.sent_at>=7*86400000) return false
  return deferred || (isWorkRegionAcknowledgement(prior.reply) && workRegions([prior,source]).length>0)
}

function trackedOffer(reply:string,diary:Slot[],location:string) {
  const prefix=reply.split('\n\n')[0]
  if (!INTAKE_RECEIPTS.some(receipt=>receipt===prefix) && !isFollowUpInvitation(reply) &&
      !['Thanks for letting us know. Here’s another interview date.',
        'The previous interview time is no longer available. Please check the new date below.',
        'Here’s another interview date. Please confirm if you can come.',
        'We have another date available.','That fits the interview window. Please confirm below.'].includes(prefix)) return null
  if (reply.split('\n\n').length!==2) return null
  // A paused window may identify an earlier message for display. It never
  // becomes an available window for a new invitation or a booking.
  const matches=diary.filter(s=>s.end && Date.parse(s.end)>Date.parse(s.start) &&
    offeredInterview(reply,[{...s,paused:false}],location))
  return matches.length===1 ? matches[0] : null
}

export function verifiedClosing(a:RecordRow,turns:Turn[],diary:Slot[],settings:Settings):boolean {
  const last=turns[0]
  // A delivered application form predating a verified booking is not
  // an unanswered staff question. Only apply this to a courtesy after an
  // acknowledged work area, with every intervening turn verified.
  const formIndex=turns.findIndex(t=>t.team)
  const earlyForm=a.stage==='scheduled' && !!a.slot_id && last?.privateProof==='text' &&
    formIndex>2 && turns[formIndex].team?.form && turns[formIndex].team?.delivered &&
    !!turns[formIndex].team?.id && turns[formIndex].team!.at>turns[formIndex].received &&
    turns[formIndex].team!.at<turns[formIndex-1].received && !!turns[1]?.reply &&
    isWorkRegionAcknowledgement(turns[1].reply)
  if (!last?.recentExchange || !a.contact || a.channel==='manual' || a.owner_id || a.owner_name || a.details ||
      turns.some((t,i)=>(t.team && !(earlyForm && i===formIndex)) || t.restricted || t.resolved || t.unsafeHistory || t.reviewProof==='failed' ||
        t.reason && !(t===last && t.reason===CHECKED) ||
        (t.status ? t.status!=='sent' || !t.outbound_id || !t.sent_at || !t.reply || t.sent_at<=t.received :
          t.reply || t.outbound_id || t.claimed || t.sent_at))) return false
  const index=turns.findIndex(t=>t.status==='sent')
  if (index<1 || index>3) return false
  const before=turns[index]
  if (!before.sent_at || !before.reply || !(before.sent_at<turns[index-1].received) ||
      +last.received-+before.sent_at>=7*86400_000 || +last.received-+turns[index-1].received>60000 ||
      turns.slice(0,index).some((t,i)=>!(t.received>turns[i+1].received))) return false
  const messages=turns.slice(0,index).reverse().map(t=>t.body.trim().replace(/\s+/gu,' '))
  if (messages.some(m=>!m || m.length>72)) return false
  const text=messages.join(' ')
  if (a.stage==='scheduled' && a.slot_id) {
    const slot=diary.find(s=>s.id===a.slot_id)
    if (slot && index===1 && regionClosing(text,turns,slot,settings.location)) return true
    if (earlyForm) return false
    return !!slot && confirmation(before.reply,slot,settings.location) &&
      (thankYou(text) || attendance.test(text) || attendance.test(text.replace(/^(?:thank you|thanks|merci|mersi)[.,!]? /iu,'')) ||
        (messages.length===2 && thankYou(messages[0]) && attendance.test(messages[1])))
  }
  if (a.stage!=='new' || a.slot_id) return false
  if (/^yes\s*[.!]?\s*thanks anyway[.!]*$/iu.test(text) &&
      /^Thanks for clarifying when you’re available\. [^?\n]+ I can’t guarantee specific shifts yet\.$/u.test(before.reply)) return true
  // The applicant has explicitly chosen to come back later. Do not
  // ask them to keep applying or interpret the pause as a withdrawal.
  if (index===1 && last.privateProof==='text' &&
      /^let me get my morality and i will recontact you[.!]?$/i.test(text) &&
      before.reply==='Thanks for letting us know. The interview invitation asks you to bring your Certificate of Character. Our recruitment team needs to confirm what to do if it’s still pending. Please don’t send documents here.' &&
      !turns.slice(1).some(t=>!t.status && /[?？]/.test(t.body))) return true
  if (finalAnswer(before.reply)) return thankYou(text)
  // The private intake flow also sends an invitation after completing
  // the application. Only an explicit deferral can end that turn. Require
  // the entire original thread, including a sent answer to every earlier
  // message, and match the offer as it was when the applicant replied.
  const completed='Thanks for completing the rider application.'
  if (index===1 && later.test(text) && before.reply.startsWith(completed+'\n\n') &&
      settings.location.trim() && last.privateProof==='text' &&
      (last.reviewProof==='direct' || last.reviewProof==='registered') && turns.length<12 &&
      !turns.some(t=>t.hasUpload || t.displayEvent || t.correctedAnswer || t.storedReason || t.reason) &&
      turns.slice(1).every((t,i)=>t.status==='sent' && t.claimed && t.sent_at &&
        t.claimed>t.received && t.sent_at>=t.claimed && t.sent_at<turns[i].received &&
        (!i || !!t.reply && isIntakePrompt(t.reply)) && !protectedInput(t.body) &&
        (!/[?？]|\b(?:how|what|when|where|why|which|can i|could you|please|call|salary|rate|pay|fuel|interview|hours|maybe|unless|if|learner|expired)\b/iu.test(t.body) ||
          (t===turns.at(-1) && last.reviewProof==='registered' && t.body==='Hello! Can I get more info on this?')))) {
    return diary.filter(s=>s.autoInvite && s.end && Date.parse(s.end)>Date.parse(s.start) &&
      Date.parse(s.end)>+last.received && languages.some(lang=>
        isReceiptInvitation(before.reply!,[completed],s,settings.location,lang))).length===1
  }
  const offered=trackedOffer(before.reply,diary,settings.location)
  if (!offered) return false
  // A lone OK is ambiguous. Even an explicit refusal should remain visible
  // if there is a later interview we could still offer.
  if (/^(?:no|non)[.!]*$/iu.test(text)) {
    return !diary.some(s=>s.autoInvite && !s.paused && s.end && Date.parse(s.end)>Date.parse(s.start) &&
      Date.parse(s.start)>Date.parse(offered.start) && Date.parse(s.end)>Date.now())
  }
  return later.test(text) || thankYou(text) && /thanks|thnks|thank you|merci|mersi/iu.test(text)
}
