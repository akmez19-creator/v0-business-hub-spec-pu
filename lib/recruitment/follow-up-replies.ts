import type { Settings } from './contract'
import { isTermsAcknowledgement, termsAcknowledgement } from './terms'
import { classifyRecruitment, recruitmentGreetingLanguage } from './routing'
import { isAfterSalesMessage } from '../inbox/after-sales'
import { isCancellationRequest } from '../inbox/cancellation-review'
import { zoneForLocality } from '../ads-region-zones'
import { intakeQuestions } from './questions'
import { LEGACY_STAFF_FORM } from './staff-form'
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
const formStart = LEGACY_STAFF_FORM.slice(0, LEGACY_STAFF_FORM.indexOf('- Full name:')).trim()
const formEnd = LEGACY_STAFF_FORM.slice(LEGACY_STAFF_FORM.indexOf('Our recruitment team will review'))
function isApplicationList(text:string, staffForm:boolean) {
  if (text.length>3000 || /[?@#]|https?:/i.test(text)) return false
  let lines=text.split(/\n/).map(line=>line.replace(/\s+/g,' ').trim()).filter(Boolean)
  // Strip only an exact copy of our own introduction and closing on a reply
  // to the verified questionnaire. Never interpret its examples or old rate.
  if (staffForm && lines.join(' ').startsWith(formStart+' - Full name:') && lines.join(' ').endsWith(' '+formEnd)) {
    const start=lines.findIndex(line=>line.startsWith('- Full name:'))
    const end=lines.findIndex(line=>line.startsWith('Our recruitment team will review'))
    if (start<1 || end<=start || lines.slice(0,start).join(' ')!==formStart || lines.slice(end).join(' ')!==formEnd) return false
    lines=lines.slice(start,end)
  }
  if (lines.length<5 || lines.length>22) return false
  const body=lines.join(' ').normalize('NFD').replace(/\p{M}/gu,'').replace(/['’]/g,'')
  if (/\b(?:change|interview|cancel|confirm|reschedule|decline|withdraw\w*|stop|unsubscribe|remove|not|dont|no longer|never|pas|pa interese|call|message me|contact me|order|produit|product|complaint|complain|price|prix|pay|salary|fuel|rate|rs|hours|shift|when|why|where|how|what|which|who|can you|could|please|ignore|instructions?|nic|passport|bank|photo|attachment|expired|suspended|invalid|learner|maybe|instead|but|if|question|salaire|combien|comment|pourquoi|quand|eski|konbien|nepli|arrete|opt out)\b/i.test(body)) return false
  if (lines.some(s=>/^(?:can |may |do |does |are |is |would |will |i need |i want |need |info(?:rmation)?\b|details\b)/i.test(s))) return false
  const fields=new Map<string,string>()
  const answers=[]
  for (const line of lines) {
    const [label,value,...extra]=line.split(':')
    if (extra.length) return false
    const answer=(value??label).replace(/[-•*–]/g,' ').replace(/\s+/g,' ').trim().replace(/[.,;]$/,'')
    answers.push(answer)
    if (value===undefined) continue
    const key=label.toLowerCase().replace(/\(.*?\)/g,'').replace(/[^a-z]/g,'')
      .replace(/^(?:residence|locality|residentialarea|hometown)$/,'home').replace(/^(?:driving|drivers)?licen[sc]e$/,'licence')
      .replace(/^(?:contactno|contactnumber|phonenumber|mobile)$/,'phone').replace(/^availabilty$/,'availability')
      .replace(/^vehicletype$/,'typeofvehicle').replace(/^fullname$/,'name')
    if (!key || fields.has(key)) return false
    fields.set(key,answer)
  }
  const own=fields.get('ownvehicle'), type=fields.get('typeofvehicle')
  const negative=/^(?:no|none|non|nil|pena|n\/a)$/i
  if (own && type && negative.test(own)!==negative.test(type)) return false
  if (/\b(?:or|ou)\b/i.test(fields.get('home')??'')) return false
  if (answers.some(s=>/\b(?:own vehicle|licen[cs]e|car)\b.*\b(?:no|none)\b/i.test(s))) return false
  const availability=answers.filter(s=>/^(?:(?:availability|available|availabilty|prefer|work|yes) )?(?:part ?time|full ?time|partime|temps partiel|plein temps)(?: work| basis| job| only)?$/i.test(s))
  const contact=answers.filter(s=>/^(?:(?:contact|tel|mobile|phone)(?: no\.?| number)? )?(?:\+?230[ ]?)?5(?:[ ]?\d){7}$/i.test(s))
  if (availability.length!==1 || contact.length!==1 ||
      answers.some(s=>s!==contact[0] && /\d(?: ?\d){7}/.test(s)) ||
      answers.join(' ').match(/\b(?:part ?time|full ?time|partime|temps partiel|plein temps)\b/gi)?.length!==1) return false
  return answers.some(s=>/\b(?:vehicle|car|motorcycle|motorbike|bike|van|scooter|voiture|moto|licen[cs]e|permis)\b/i.test(s)) ||
    (staffForm && answers.some(s=>/^(?:toyota|suzuki|nissan|honda|kia|hyundai|mazda|mitsubishi|renault|ford|yamaha|bajaj|kawasaki) ?[a-z0-9]{1,14}(?: [a-z0-9]{1,14}){0,2}$/i.test(s)))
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
  if (settings.collect && (parts.length===1 || staffForm) && parts.length===bodies.length &&
      isApplicationList(parts.join('\n'),staffForm)) return receipt
  // Keep only a standalone question preceded by a simple courtesy.
  // Never drop an earlier question, refusal, condition or order request.
  if (parts.length===2 && /^(?:ok(?:ay)?|thanks|ok thanks for your reply|thank you)[.! ]*$/i.test(parts[0].trim()) &&
      (previous || staffForm) && settings.faq) return termsAcknowledgement(parts[1])
  if (parts.length!==1) return null
  const q=parts[0].trim()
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
