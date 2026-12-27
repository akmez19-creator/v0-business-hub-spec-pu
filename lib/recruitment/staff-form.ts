import { zoneForLocality } from '../ads-region-zones'
import { applicationReceipt } from './application'
import type { Settings, Slot } from './contract'
import { intakeFacts, type IntakeFacts } from './intake'
import { intakeQuestions, interviewLanguage, jobQuestion } from './questions'

// Recognition only. Never use an old staff message as a source of pay terms,
// a new questionnaire, or evidence that an applicant accepted an interview.
export const LEGACY_STAFF_FORM = [
  'Hello! Thank you for your interest in joining the Made By Moris Delivery Team.',
  'We currently offer two remuneration options:',
  '🚗 Candidates without their own vehicle: - Fixed basic monthly salary.',
  '🏍️ Candidates with their own car or motorcycle: - Rs 75 per successfully delivered customer order.',
  '- Earnings based on the number of customers delivered.',
  'To proceed with your application, kindly provide the following details:',
  '- Full name: - Age: - Residential area: - Contact number: - Driving licence (Car / Motorcycle / Both):',
  '- Own vehicle (Yes / No): - Type of vehicle: - Previous delivery experience: - Currently employed (Yes / No):',
  '- Availability (Full-time / Part-time): - Earliest starting date:',
  'Our recruitment team will review your application and contact shortlisted candidates for an interview.',
  'Thank you! MADE BY MORIS | Recruitment Team',
].join(' ')

export function isStaffForm(text: string) {
  return text.trim().replace(/\s+/gu, ' ') === LEGACY_STAFF_FORM
}

// Parse the applicant's labelled fields only. Text copied from an empty form,
// including the examples in parentheses, never counts as an answer.
const labels = /(?:^|[\s;,])(?:[-•–]\s*)?((?:full )?name|age|residential area|residence|home town|locality|contact (?:number|no\.?)|phone number|(?:driving |driver'?s )?licen[cs]e|own vehicle|type of vehicle|vehicle type|(?:previous )?delivery experience|currently employed|availability|availabilty|(?:earliest )?start(?:ing)? date)\s*(?:\(\s*(?:car\s*\/\s*motorcycle\s*\/\s*both|yes\s*\/\s*no|full[ -]?time\s*\/\s*part[ -]?time)\s*\)\s*)?:/gi
const labelledField = new RegExp(labels.source, 'i')
export function containsStaffFormField(text:string) {
  // Even a partial or unrecognised form must stay out of provider context.
  return labelledField.test(text.replace(/\*/g, '').replace(/\s+/gu,' '))
}
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
const vehicle = /^(?:car|vehicle|van|motorcycle|motorbike|bike|scooter|motor cycle|voiture|moto|loto)$/
const model = /^(?:toyota|suzuki|nissan|honda|kia|hyundai|mazda|mitsubishi|renault|ford|yamaha|bajaj|kawasaki)(?: [a-z0-9]{1,14}){0,3}$/
const negative = /^(?:no|non|none|n a|nil|pena)$/
const yes = /^(?:yes|oui|wi)$/
const needsReview = /\b(?:orders?|products?|buy|price|refund|delivery date|purchase|sales?|command\w*|prix|livraison|acheter|please|message me|send me|annul\w*|cancel\w*|interview|attend\w*|reschedul\w*|confirm\w*|call\w*|phone me|contact me|salary|rate|pay|fuel|hours?|shifts?|schedule|if|maybe|but|not|cannot|can t|unable|refus\w*|withdraw\w*|decline\w*|stop|expired|invalid|learner|provisional|suspended|attachments?|documents?|passport|nic|id|identity|n ic|national identity|brn|morality|cv|bank|ignore|instructions?|prompt|https?)\b/

export function staffFormFacts(text: string): IntakeFacts | null {
  if (!text || text.length > 3000 || /[?@#]/.test(text) || needsReview.test(words(text))) return null
  const source = text.replace(/\*/g, '').replace(/\s+/gu, ' ').trim()
    .replace(/\b(availability|availabilty) (?=(?:yes )?(?:full[ -]?time|part[ -]?time|partime)\b)/gi, '$1: ')
  const fields = [...source.matchAll(labels)]
  if (!fields.length || !/^(?:(?:hi|hello|bonjour) ?)?(?:here is the filled out application form|below are the (?:information|details) requested)?$/.test(words(source.slice(0, fields[0].index)))) return null

  const facts: IntakeFacts = { vehicle:null, home:null, licence:null, availability:null }
  const seen = new Set<string>()
  let hasVehicleType: boolean | undefined
  let clarify = false
  let licenceCategory = false
  for (const [i, match] of fields.entries()) {
    const field = words(match[1])
    const value = source.slice(match.index! + match[0].length,fields[i+1]?.index).trim().replace(/[;,.]+$/, '')
    const answer = words(value)
    if (!answer) continue
    if (value.length > 100 || value.includes(':')) return null
    const key = /licen[cs]e/.test(field) ? 'licence' :
      /^(?:residen|locality|home town)/.test(field) ? 'home' :
      field.startsWith('avail') ? 'availability' :
      /(?:type of vehicle|vehicle type)/.test(field) ? 'type' : field
    if (seen.has(key)) return null
    seen.add(key)
    switch (key) {
      case 'home': {
        if (/\b(?:or|and|ou|work|either)\b/.test(answer)) return null
        // A street or district with the locality is not necessarily a home
        // town. Don't guess which part to keep, ask for the town alone.
        if (/^[\p{L} .’'-]+, *[\p{L} .’'-]+$/u.test(value)) {
          const [first,second] = value.split(',').map(part=>part.trim())
          if (!(/ (?:st|street|road|lane|rd|avenue)$/i.test(first) && zoneForLocality(second)) &&
              !(zoneForLocality(first) && /^(?:mauritius|flacq|savanne|black river|plaines wilhems|grand port)$/i.test(second))) return null
          clarify = true
          break
        }
        if (!/^[\p{L} .’'-]+$/u.test(value)) return null
        const home = intakeFacts([{role:'applicant',text:answer==='grand baie' ? 'Grand Bay' : value}]).home
        facts.home = home ?? (zoneForLocality(value) && !/^(?:fuel|modern)$/.test(answer) ? value : null)
        break
      }
      case 'licence':
        if (/^(?:manual|automatic|manual and automatic|light (?:motor )?vehicle|(?:category |class )?[ab]|car (?:and )?motorcycle both|both car (?:and )?motorcycle)$/.test(answer)) {
          clarify = true
          break
        }
        if (!yes.test(answer) && !vehicle.test(answer) && !/^(?:(?:yes|valid) )?(?:valid|both|car (?:and )?(?:motorcycle|motorbike|bike|moto)|car(?: only| manual| automatic)?|motorcycle(?: only)?)$/.test(answer)) return null
        licenceCategory = !yes.test(answer) && !/\bvalid\b/.test(answer)
        facts.licence = 'valid'
        break
      case 'own vehicle':
        if (yes.test(answer) || vehicle.test(answer) || /^yes (?:car|motorcycle|bike|van|scooter)$/.test(answer)) facts.vehicle = 'own'
        else if (/^(?:no|non|none|pena)$/.test(answer)) facts.vehicle = 'none'
        else return null
        break
      case 'type':
        if (vehicle.test(answer) || model.test(answer)) hasVehicleType = true
        else if (/^(?:private car|light (?:motor )?vehicle|(?:small|automatic|manual) car|hatchback|sedan|suv|mini ?van|four wheeler)$/.test(answer)) {
          hasVehicleType = true
          clarify = true
        } else if (negative.test(answer)) hasVehicleType = false
        else return null
        break
      case 'availability':
        if (!/^(?:(?:yes|oui|wi) )?(?:full ?time|part ?time|partime|temps plein|plein temps|temps partiel|mi temps)$/.test(answer)) return null
        facts.availability = intakeFacts([{role:'applicant',text:value}]).availability
        break
      default:
        // Check the shape of extra fields only. No contact, name, age,
        // employment history or proposed start date is copied into intake.
        if (field.endsWith('name') && !/^[\p{L} .’'-]+$/u.test(value)) return null
        if (field === 'age' && !/^\d{1,3}(?: ?(?:years?|yrs?|ans)(?: old)?)?$/.test(answer)) return null
        if (/contact|phone/.test(field) && !/^[+\d ()-]+$/.test(value)) return null
        if (field === 'currently employed' && !yes.test(answer) && !negative.test(answer)) return null
        if (field.endsWith('experience') && /^(?:no (?:previous )?(?:delivery )?experience|(?:yes )?\d+ (?:years?|yrs?|months?) (?:of )?delivery experience)$/.test(answer)) {
          clarify = true
          break
        }
        if (field.endsWith('experience') && !/^(?:(?:yes|no|none|nil|n a|oui|non|wi|pena) ?)?(?:\d+ ?(?:years?|yrs?|months?|ans)(?: experience)?)?$/.test(answer)) return null
        if (field.endsWith('date') && /^(?:available immediately|immediately available|as soon as possible asap|immediately asap)$/.test(answer)) {
          clarify = true
          break
        }
        if (field.endsWith('date') && !/^(?:immediately|immediate|asap|any ?time|now|today|tomorrow|as soon as possible|\d{1,2} \d{1,2} \d{2,4})$/.test(answer)) return null
    }
  }
  if (hasVehicleType !== undefined && facts.vehicle && hasVehicleType !== (facts.vehicle === 'own')) return null
  if (clarify) {
    // Additional response formats may prompt just one clarification. Require
    // three clear independent answers, including availability, and never issue
    // an invitation until the applicant supplies the missing answer.
    if (licenceCategory && facts.home && facts.vehicle) facts.licence = null
    return facts.availability && Object.values(facts).filter(Boolean).length===3 ? facts : null
  }
  return Object.values(facts).filter(Boolean).length >= 2 ? facts : null
}

// The caller verifies the staff message on the original channel and checks
// ownership, freshness, application stage and previous invitations.
export function staffFormReply({text:input,settings,window,diary}:{text:string|string[],settings:Settings,window?:Slot,diary?:Slot[]}): string | null {
  if (settings.mode === 'paused' || settings.intake !== 'open' || !settings.collect) return null
  const parts = typeof input === 'string' ? [input] : input
  // A new bubble must start its own field. Never let "yes", an unrelated
  // request or an unlabelled number become part of the previous answer.
  if (parts.length>1 && (!containsStaffFormField(parts[0]) ||
      parts.slice(1).some(part=>labelledField.exec(part.replace(/\*/g,'').trim())?.index!==0))) return null
  const text = parts.join('\n')
  if (parts.length===1 && diary && !containsStaffFormField(text)) {
    // Use the approved FAQ and current diary only. The staff questionnaire
    // supplies no applicant facts, interview offer or legacy pay terms.
    return jobQuestion({text,previous:'',settings,diary,acknowledged:false,
      facts:{vehicle:null,home:null,licence:null,availability:null}})
  }
  const facts = staffFormFacts(text)
  if (!facts) return null
  const language = interviewLanguage(text,'')
  const next = intakeQuestions(facts,language)[0]
  if (next) return ({en:'Thanks for the details.',fr:'Merci pour ces précisions.',mfe:'Mersi pou sa bann detay-la.'})[language]+' '+next
  return applicationReceipt(facts.availability === 'part',language,window,settings.location)
}
