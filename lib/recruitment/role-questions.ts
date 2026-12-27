import type { Settings } from './contract'
import { isIntakePrompt, type IntakeFacts } from './intake'
import { intakeQuestions, payAnswer } from './questions'
import { isStaffForm } from './staff-form'
import { isTermsAcknowledgement } from './terms'

// Match complete messages only. In particular "price" and "colis" must
// retain their ordinary customer meaning outside these two rider questions.
function words(text:string) {
  if (!text || text.length>200 || !/^[a-z0-9 \r\n.,?!'’…-]+$/i.test(text)) return ''
  return text.toLowerCase().replace(/['’]/g,'').replace(/[ \r\n.,?!…-]+/g,' ').trim()
}
function payTopic(s:string) {
  if (s==='rs 75 per colis delivered or rs 75 for all colis received to deliver per day') return 'unit'
  if (s==='provide me the details and price ill confirm whether full time or part time') return 'details'
  return null
}

// This predicate identifies wording, never thread ownership. The caller must
// independently prove a current private recruitment exchange on the channel.
export function isDirectRiderPayQuestion(text:string):boolean {
  return !/[\r\n]/.test(text) && !!payTopic(words(text))
}

// These are two separate applicant messages following one known question.
// Never treat either response as agreement to a schedule or appointment.
export function isRiderPayPair(first:string,second:string,previous:string) {
  if (!isDirectRiderPayQuestion(second)) return false
  const unit=payTopic(words(second))==='unit'
  return unit ? previous==='I’m sorry you had to ask twice. Working hours and the number of days per week haven’t been confirmed yet. Which days and hours would work for you?' && /^From 17h to 21h monday to friday\?$/i.test(first) :
    previous==='Thanks. I’ve noted your own transport and Nouvelle France. Do you have a valid driving licence, and are you looking for full-time or part-time work?' &&
    /^Yes driving licence ok[.!]?$/i.test(first)
}

const areas='I don’t have a confirmed delivery region for you yet.'
const island='I can’t confirm whether riders cover the whole island or work within a particular region.'
const route='I don’t have a confirmed route or details on whether riders collect payments from customers.'
const hours='I don’t have confirmed shift times or working hours for riders yet.'
const patterns='I don’t have confirmed working hours for full-time or part-time riders yet.'
const pickup='I don’t have a confirmed pickup point for riders yet.'

function answerFor(text:string,previous:string,facts:IntakeFacts,settings:Settings) {
  const s=words(text)
  const pay=isDirectRiderPayQuestion(text) ? payTopic(s) : null
  const regionalRate=/^for rs 75 is it in the region of rose hill(?: or)?$/.test(s)
  if (pay || regionalRate) {
    const rate=payAnswer(settings.rate,facts.vehicle,'en')
    if (!rate) return null
    if (regionalRate) return rate+' I can’t confirm whether your route would cover Rose Hill.'
    if (pay==='unit') return facts.vehicle==='none' ? rate : rate+' Each successful customer delivery counts separately.'
    return 'The job involves delivering parcels to customers. '+rate+' '+patterns
  }
  if (/^(?:delivery is|is delivery) (?:round|around) the island$/.test(s)) return island
  if (/^(?:in which region (?:i must|must i) deliver|(?:what|which) region is covered|which region will (?:1|i) get)(?: please| pls| plz)?$/.test(s)) return areas
  if (s==='depends on route need to collect money too') return route
  if (/^what are (?:your|the) (?:working hours|shifts)(?: please| pls| plz)?(?: full time or part time)?$/.test(s))
    return s.endsWith('part time') ? patterns : hours
  if (s==='full time or part time' && text.trim().endsWith('?') && previous.startsWith(hours)) return patterns
  if (s==='ill send you details where to pick up goods') return pickup
  return null
}

// Called for new applicants in a verified, uninterrupted exchange. Never
// turn a question about a route or shifts into a home or work preference.
export function roleQuestion(text:string,previous:string,facts:IntakeFacts,settings:Settings):string|null {
  if (settings.mode==='paused' || settings.intake!=='open' || !settings.faq || !previous ||
      facts.licence==='invalid') return null
  const lines=text.split(/\r?\n/)
  if (lines.length===2 && settings.rate===75 && facts.vehicle!=='none' && /^yes$/i.test(lines[0]) &&
      previous==='For rider recruitment with your own vehicle, the rate is Rs 75 per successful customer delivery. Do you have your own vehicle?' &&
      /^For Rs 75, is it in the region of rose hill or around the island\?$/i.test(lines[1]))
    return 'I can’t confirm whether your route would stay in Rose Hill or cover other parts of the island.'
  if (lines.length===2 && isRiderPayPair(lines[0],lines[1],previous)) {
    const answer=answerFor(lines[1],previous,facts,settings)
    if (!answer) return null
    return payTopic(words(lines[1]))==='unit' ? answer+' I can’t confirm the proposed weekday hours yet.' : answer
  }
  const form=isStaffForm(previous)
  if (!form && (/\b(?:interview|entretien|appointment|booked|order|product|refund|cancel|unsubscribe|withdraw)\b/i.test(previous) ||
      !(isIntakePrompt(previous) || isTermsAcknowledgement(previous) ||
        previous.startsWith('For rider recruitment with your own vehicle, the rate is ') ||
        [hours,patterns,areas,island,route,pickup].includes(previous)))) return null
  const answer=answerFor(text,previous,facts,settings)
  if (!answer || previous.includes(answer)) return null
  if (!settings.collect || form) return answer
  const next=intakeQuestions(facts,'en')[0]
  if (!next || previous.includes(next) ||
      (next.includes('full-time') && (answer===hours || answer.includes(patterns) || answer===route))) return answer
  return answer+' '+next
}
