import type { Settings } from './contract'
import { isTermsAcknowledgement, termsAcknowledgement } from './terms'
import { classifyRecruitment, recruitmentGreetingLanguage } from './routing'
import { isAfterSalesMessage } from '../inbox/after-sales'
import { isCancellationRequest } from '../inbox/cancellation-review'
import { zoneForLocality } from '../ads-region-zones'
import { intakeQuestions } from './questions'
import type { IntakeFacts } from './intake'

const receipt = 'Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
const formHold = 'Details received. Review the original application and follow up in the original conversation. No interview booked.'
const termsHold = 'Confirm the working terms with the applicant in the original conversation. Their question has been acknowledged.'

export function reviewAfterReply(text:string) {
  return text===receipt ? formHold : isTermsAcknowledgement(text) ? termsHold : null
}

// Real forms sometimes arrive as individual lines without field labels.
// Never extract names, numbers or age, infer qualifications or book on them.
// Only acknowledge receipt. The team still has to check the original form.
function isApplicationList(text:string) {
  if (/[?@#]|https?:/i.test(text) || text.length>1800 ||
      /\b(?:change|interview|cancel|confirm|reschedule|decline|withdraw|stop|not interested|call me|contact me|order|produit|product|complaint|complain|price|prix|pay|salary|fuel|when|why|where|how|please|ignore|instructions?|nic|passport|bank|photo|attachment)\b/i.test(text)) return false
  const lines=text.split(/\n/).map(line=>line.trim()).filter(Boolean)
  const labels=lines.flatMap(line=>line.includes(':')?[line.split(':')[0].toLowerCase().replace(/\(.*?\)/g,'').replace(/[^a-z]/g,'')
    .replace(/^(?:residence|locality|residentialarea|hometown)$/,'home').replace(/^(?:driving|drivers)?licen[sc]e$/,'licence')
    .replace(/^(?:contactno|contactnumber|phonenumber)$/,'phone')]:[])
  if (labels.length!==new Set(labels).size) return false
  const answers=lines.map(line=>line.slice(line.indexOf(':')+1)
    .replace(/[-•*]/g,' ').replace(/\s+/g,' ').trim().replace(/[.,;]$/,''))
  const availability=answers.filter(s=>/^(?:(?:availability|available|availabilty|prefer|work|yes) )?(?:part ?time|full ?time|partime|temps partiel|plein temps)(?: work| basis)?$/i.test(s))
  const contact=answers.filter(s=>/^(?:(?:contact|tel|mobile|phone)(?: no\.?| number)? )?(?:\+?230[ ]?)?5(?:[ ]?\d){7}$/i.test(s))
  return lines.length>=5 && lines.length<=22 &&
    availability.length===1 && contact.length===1 &&
    answers.some(s=>/\b(?:vehicle|car|motorcycle|bike|van|scooter|voiture|moto|licen[cs]e|permis)\b/i.test(s))
}

// Used only on an already recognised application. The sending layer still
// verifies the original exchange, latest message, staff ownership and limits.
export function routineReply(input:{
  bodies:string[], previous:string|null, staffForm:boolean, facts:IntakeFacts, settings:Settings,
  acknowledged:boolean, hasNotes:boolean
}) {
  const {bodies,previous,staffForm,facts,settings,acknowledged,hasNotes}=input
  if (settings.mode==='paused'||settings.intake!=='open'||!bodies.length||bodies.length>8||hasNotes) return null
  const text=bodies.join('\n')
  if (classifyRecruitment({text,recentJob:true})!=='job'||isAfterSalesMessage(text)||isCancellationRequest(text)) return null
  if (acknowledged) return null
  const parts=bodies.slice()
  while(parts.length>1 && recruitmentGreetingLanguage(parts[0])) parts.shift()
  if (parts.length!==1) return null
  const q=parts[0].trim()
  if (settings.collect && isApplicationList(q)) return receipt
  if (!settings.faq) return null
  if (previous || staffForm || bodies.length>1) {
    const referred=termsAcknowledgement(q)
    if (referred) return referred
  }
  if (staffForm || !settings.collect || /[\d@#:/]/.test(q) || q.length>180) return null
  const s=q.toLowerCase().replace(/[^\p{L}]+/gu,' ').trim().replace(/^(?:hello|hi|please) /,'').replace(/ (?:thank you|please|pls|plz|thanks)$/,'')
  const how=/^(?:i saw that you are hiring for riders? )?(?:can i ask you )?how (?:does (?:it|this|the job)|it|this) (?:really )?works?$/.test(s)
  const details=/^(?:i ?m |i am |am )?(?:interested|searching for a part time job|looking for a (?:full|part) time job)$/.test(s)
  if ((how||details) && !previous) {
    const ask=intakeQuestions(facts,'en').slice(0,2)
    if (!ask.length) return null
    return 'We’re recruiting riders to deliver parcels to customers. You can apply right here in this chat. '+ask.join(' ')
  }
  // Ask for clarification only if each extra line is itself a place,
  // never when it is a question, a condition or an instruction.
  const lines=q.split(/\n/).map(x=>x.trim())
  if (previous && /own vehicle|town or village/i.test(previous) && !facts.home &&
      /^(?:yes )?(?:own |a )?(?:car|van|motorcycle|bike)$/i.test(lines[0]) && lines.length===3 &&
      lines.slice(1).every(place=>/^[\p{L} .'-]+$/u.test(place) &&
        (zoneForLocality(place)||/^bel air r\.?s\.?$|^pont lardier$/i.test(place)))) {
    return 'Thanks. To make sure we have your home area right, which town or village do you live in?'
  }
  return null
}
