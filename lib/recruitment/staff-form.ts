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
  if (!facts) return parts.length===1 && settings.mode==='automatic' ? clarifyReturnedForm(text) : null
  const language = interviewLanguage(text,'')
  const next = intakeQuestions(facts,language)[0]
  if (next) return ({en:'Thanks for the details.',fr:'Merci pour ces précisions.',mfe:'Mersi pou sa bann detay-la.'})[language]+' '+next
  return applicationReceipt(facts.availability === 'part',language,window,settings.location)
}

// Only the first address segment may contain a single short house or lot
// number. Require words in every segment and never extract a home from it.
function returnedAddress(value:string) {
  const parts=value.split(',').map(part=>part.trim())
  return parts.length>=2 && parts.length<=3 && parts.every((part,i)=>
    /\p{L}/u.test(part) && /^[\p{L} .’'-]+$/u.test(i===0 ? part.replace(/\d{1,4}/,'') : part))
}

// A copied questionnaire can mention part-time work twice, once in
// previous experience and once in availability. Only ask a clarification.
// No details from this path are stored or used as evidence of consent.
function clarifyReturnedForm(text:string) {
  const rows=text.trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  if (!/^please find my details:$/i.test(rows.shift()??'')) return null
  if (/^thank you[!.]?$/i.test(rows.at(-1)??'')) rows.pop()
  if (rows.length!==11 || text.length>1100 || /[?@#]/.test(text) || needsReview.test(words(rows.join(' ')))) return null
  const expected=['full name','age','residential area','contact number','driving licence','own vehicle',
    'type of vehicle','previous delivery experience','currently employed','availability','earliest starting date']
  const values=rows.map((row,i)=>{
    const match=labelledField.exec(row)
    if (!match || match.index!==0 || words(match[1])!==expected[i]) return ''
    return row.slice(match[0].length).trim()
  })
  if (!/^[\p{L} .’'-]{2,60}$/u.test(values[0]) || !/^\d{1,2}$/.test(values[1]) ||
      !returnedAddress(values[2]) ||
      /\b(?:or|ou|and|work)\b/i.test(values[2]) || !/^(?:\+?230)?5\d{7}$/.test(values[3].replace(/ /g,'')) ||
      !/^(?:car|motorcycle|both)$/i.test(values[4]) || !/^yes$/i.test(values[5]) ||
      !values[6].split(/\s*\/\s*/).every(v=>/^(?:car|van|vanette|motorcycle|motorbike)$/i.test(v)) ||
      !/^(?:about )?\d{1,2} years? (?:part|full)[ -]time del[ui]very(?: with an online company)?$/i.test(values[7]) ||
      !/^(?:yes|no)$/i.test(values[8]) || !/^(?:full|part)[ -]time$/i.test(values[9]) ||
      !/^\d{1,2} [a-z]{3,9} \d{4}(?:\s*\(as soon as possible\))?$/i.test(values[10])) return null
  return 'Thanks for completing the form. Which town or village do you live in, and is your driving licence currently valid? No need to resend your full address or documents.'
}

// Only after the application-list guard and only to continue an intake.
// A vehicle category describes the licence class, never its validity.
// Do not return any contact, age, identity or eligibility information.
export function continuationFacts(text:string, verifiedQuestionnaire=false): IntakeFacts | null {
  if (!text || text.length>3000 || /[?@#]/.test(text)) return null
  const lines=text.split(/\r?\n/).map(s=>s.replace(/\s+/g,' ').trim()).filter(Boolean)
  const start=lines.findIndex(s=>s.startsWith('- Full name:'))
  const end=lines.findIndex(s=>s.startsWith('Our recruitment team will review'))
  const quoted=start>0 && end>start &&
    lines.slice(0,start).join(' ')===LEGACY_STAFF_FORM.split(' - Full name:')[0] &&
    LEGACY_STAFF_FORM.endsWith(lines.slice(end).join(' '))
  const rows=quoted ? lines.slice(start,end) : lines
  if (rows.length<5 || rows.length>22) return null
  const body=words(rows.join(' '))
  if (needsReview.test(body) ||
      /\b(?:perhaps|unless|conditional|unsure|depending|depends|provided|without|don t|dont|no longer|no (?:valid )?(?:driving )?licen[cs]e|licen[cs]e (?:no|none|pending)|pas de permis|pena permi|perime|expire|restricted|lost|revoked|waiting|renew\w*)\b/.test(body)) return null
  const facts:IntakeFacts={vehicle:null,home:null,licence:null,availability:null}
  const entries=new Map<string,string>()
  const answers:string[]=[]
  for (const line of rows) {
    const match=labelledField.exec(line.replace(/\*/g,'').trim())
    if (line.includes(':') && (!match || match.index!==0 || line.indexOf(':')!==line.lastIndexOf(':'))) return null
    const field=match ? words(match[1]) : ''
    const answer=words(match ? match.input.slice(match[0].length) : line)
    answers.push(answer)
    if (!field) continue
    const key=/licen[cs]e/.test(field)?'licence':/^(?:residen|locality|home town)/.test(field)?'home':
      field.startsWith('avail')?'availability':/type/.test(field)?'type':field
    if (entries.has(key)) return null
    entries.set(key,answer)
  }
  const availability=answers.filter(answer=>/\b(?:full ?time|part ?time|partime|plein temps|temps partiel)\b/.test(answer))
  if (availability.length!==1 || !/^(?:(?:available|availability|prefer|yes) )?(?:full ?time|part ?time|partime|plein temps|temps partiel)(?: only| work| basis| job)?$/.test(availability[0])) return null
  if (entries.has('availability') && entries.get('availability')!==availability[0]) return null
  facts.availability=/\b(?:full ?time|plein temps)\b/.test(availability[0])?'full':'part'
  // Anchor a positional answer to the original questionnaire sequence. A
  // bare yes elsewhere could instead refer to experience or employment.
  const positional=verifiedQuestionnaire && !entries.size && (rows.length===8 || rows.length===10 || rows.length===11) &&
    /^\d{1,2}(?: ?(?:years?|yrs?|ans)(?: old)?)?$/.test(answers[1]) &&
    /^(?:230)?5\d{7}$/.test(answers[3].replace(/ /g,'')) && answers[rows.length===8?7:9]===availability[0]
  if (positional && negative.test(answers[4])) return null
  const sequence=positional &&
    /^(?:both|car|motorcycle|bike|private car only|car only|valid driving licen[cs]e)$/.test(answers[4])
  const home=sequence?answers[2]:entries.get('home')
  if (home) {
    if (/\b(?:or|ou|and|work|either)\b/.test(home)) return null
    if (/^[\p{L} ]+$/u.test(home)) facts.home=intakeFacts([{role:'applicant',text:home}]).home
  }
  const own=sequence?answers[5]:entries.get('own vehicle')
  const type=sequence?answers[6]:entries.get('type')
  if (own && type && negative.test(own)!==negative.test(type)) return null
  if (own && (!sequence || (type && (vehicle.test(type) || model.test(type) || negative.test(type))))) {
    if (yes.test(own) || vehicle.test(own) || /^yes (?:car|motorcycle|bike|van|scooter)$/.test(own)) facts.vehicle='own'
    else if (negative.test(own)) facts.vehicle='none'
    else return null
  }
  const statedOwner=answers.some(s=>/^(?:(?:i have |my )own (?:vehicle|car|bike|van|motorcycle)|own (?:car|bike|van|motorcycle))$/.test(s))
  const statedNone=answers.some(s=>/^no (?:vehicle|car|bike|van|motorcycle)$/.test(s))
  if (statedNone) {
    if (facts.vehicle==='own' || statedOwner) return null
    facts.vehicle='none'
  }
  if (statedOwner) {
    if (facts.vehicle==='none') return null
    facts.vehicle='own'
  }
  const licence=sequence?answers[4]:entries.get('licence')
  if (licence && /^(?:no|non|none|n a|nil|pena|awaiting|not yet)\b/.test(licence)) return null
  if (licence && /^(?:yes )?valid(?: driving licen[cs]e| car| motorcycle| both)?$/.test(licence)) facts.licence='valid'
  return facts
}
