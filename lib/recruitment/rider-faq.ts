import type { Settings, Slot } from './contract'
import type { Turn } from './store'
import { isIntakePrompt } from './intake'
import { acceptedWindow } from './invitations'
import { payAnswer } from './questions'
import { workApplicationPrompt } from './work-pattern'
import { isWorkRegionAcknowledgement, withWorkRegionPrompt } from './work-regions'

// A complete, standalone question. Never use these patterns to route sales,
// prove interest, infer a preference or interpret attendance.
export function riderFaqTopic(text:string) {
  if (!text || text.length>140 || !/^[a-z ,.?!-]+$/i.test(text)) return null
  const s=text.trim().toLowerCase().replace(/[.?!]+$/,'').trim().replace(/ +/g,' ')
    .replace(/^(?:please |also,? )/,'').replace(/(?:,? please)$/,'')
    .replace(/\b(full|part)[ -]?time\b/g,'$1 time')
  if (/^how much (?:is paid|do (?:we|i) get paid) for part time(?: work)?$/.test(s)) return 'pay'
  if (/^what are the details for (?:both )?(?:full time and part time|part time and full time)$/.test(s)) return 'both'
  if (/^what (?:would be|are) (?:the )?conditions of the job and the commission per item$/.test(s)) return 'terms'
  if (/^do\.? i have to pick (?:up )?all the orders at la marie if (?:in case )?i get the job$/.test(s)) return 'collection'
  if (/^what (?:type|kind) of products? (?:do )?i (?:need|have) to deliver$/.test(s)) return 'products'
  if (/^(?:ok(?:ay)?,? )?what about if (?:i )?choose full time$/.test(s)) return 'full'
  return null
}

export function riderQuestion(turns:readonly Turn[]) {
  const prior=turns[1]
  if (!prior || !(prior.status==='sent' || prior.team?.form) || isWorkRegionAcknowledgement(prior.reply??'')) return null
  return riderFaqTopic(turns[0].body)
}

const options='We accept applications for both full-time and part-time rider work.'
const availability='If you prefer part-time, which days and times would suit you, including weekends?'
const shifts='We can’t promise a particular shift.'
const preferences=/\b(?:which|what) (?:days|hours|times)|would you prefer (?:morning|saturday)|\b(?:weekends?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mornings?|afternoons?|evenings?|\d+ ?(?:am|pm|h))\b/i

// Only a verified private exchange can use a rider answer. An outstanding
// invitation must remain the last question until it is handled separately.
export function riderFaqReply(turns:Turn[],settings:Settings,booked?:Slot) {
  const kind=riderQuestion(turns), previous=turns[1], earlier=turns.slice(1)
  if (!kind || !turns[0].riderFaq || !settings.faq || earlier.some(t=>riderFaqTopic(t.body)===kind)) return null
  const prompt=previous.reply??''
  const rate=payAnswer(settings.rate,'own','en')
  // A full-time follow-up after the part-time rate is still just a
  // question. Do not ask again for their part-time availability.
  const afterPay=kind==='full' && riderFaqTopic(previous.body)==='pay' && settings.rate===75 &&
    (prompt===rate+' '+shifts || prompt===rate+' '+shifts+' '+availability)
  if (booked) {
    const offer=turns[2]?.reply
    if (!offer || !settings.location.trim() || !booked.end || Date.parse(booked.end)<=Date.now() ||
        !/^yes[.!]?$/i.test(previous.body.trim())) return null
    const visit=acceptedWindow(previous.body,offer,[{...booked,paused:false}],settings.location)
    if (!visit || prompt!==withWorkRegionPrompt(visit.reply)) return null
  } else if (!(previous.team?.form || isIntakePrompt(prompt) || prompt===workApplicationPrompt ||
      prompt===rate || afterPay) ||
      turns.some(t=>t.acknowledged || /\b(?:interview|entretien|appointment|booked)\b/i.test(t.reply??''))) return null

  if (kind==='products') return 'Riders deliver parcels to customers. The team will confirm the product details at the interview.'
  if (kind==='collection') return 'The team will confirm the collection point and pickup arrangements at the interview.'
  if (kind==='full') return options+' '+shifts
  if (settings.rate!==75 || !rate) return null
  const details=kind==='pay' ? rate : options+' '+rate
  const ask=kind!=='terms' && !earlier.some((t,i)=>preferences.test(t.body) ||
    ((!booked || i>=2) && preferences.test(t.reply??'')))
  return details+' '+shifts+(ask?' '+availability:'')
}
