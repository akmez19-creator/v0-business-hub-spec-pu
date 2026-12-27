import { possiblePurchase } from './customer-request'
import { formLicencePrompt } from './licence-answer'
import { priorStop } from './protected-input'

const name=/^[\p{L}][\p{L} .’'-]{1,70}$/u
const age=/^\d{2}(?: years?(?: old)?)?$/
const town=/^[\p{L}][\p{L} .’'-]{1,55}$/u
const address=/^(?:\d{1,4}[a-z]?[, ]+)?[\p{L}][\p{L} .,/'’-]{1,100}$/u
const phone=/^(?:\+?230[ -]?)?5(?:[ -]?\d){7}$/
const car=/^(?:private )?car licen[cs]e$/
const yes=/^yes$/
const part=/^part[ -]?time$/
const month=/^(?:january|february|march|april|may|june|july|august|september|october|november|december)$/
const labelled=[
  /^full name$/, /^age$/, /^(?:residential area|locality)$/, /^contact (?:number|no\.?)$/,
  /^driving licen[cs]e$/, /^own vehicle$/, /^type of vehicle$/, /^previous delivery experience$/,
  /^currently employed$/, /^availability$/, /^earliest starting date$/,
]
const bothClasses=[
  name, age, address, phone, /^both *\( *car *(?:&|and) *motorcycle *\)$/, yes,
  /^[\p{L}][\p{L}\d .'-]{1,45} *, *[a-z]{1,6} ?\d{2,4} *\(motorcycle\)$/u,
  /^[\p{L}\d][\p{L}\d .’',&()/+-]{1,210}$/u, yes, part, /^available to start immediately$/,
]
const typed=[
  [name,age,town,/^car$/,yes,/^suv$/,/^(?:[\p{L} .’'&-]{1,65} )?delivery team$/u,yes,part,/^any ?time$/],
  [name,age,address,phone,car,/^don['’]?t have (?:my )?own vehicle$/,/^not employed at the moment$/,/^full[ -]?time availability$/],
  [name,age,town,phone,car,/^own vehicle$/,/^private car$/,/^pizza delivery boy$/,yes,part,month],
]
const matches=(lines:string[],shape:RegExp[])=>lines.length===shape.length && shape.every((p,i)=>p.test(lines[i]))

// The caller proves the original job questionnaire, staff acknowledgements
// and channel history. Class names do not prove validity. A start preference
// cannot select an interview. No answer or personal value leaves this reader.
export function formClarification(text:string):string|null {
  if (!text || text.length>1500 || /[?@#<>]|\p{Cf}/u.test(text)) return null
  const lines=text.split(/\r?\n/).map(s=>s.trim().replace(/^[-•–] */,'').replace(/[ \t]+/g,' ')
    .replace(/\.$/,'').toLowerCase()).filter(Boolean)
  const fields=lines.some(s=>s.includes(':'))
  if (fields) {
    if (lines.length!==labelled.length) return null
    for (const [i,row] of lines.entries()) {
      const pair=row.replace(/^availability (?=part[ -]?time$)/,'availability: ').split(':')
      if (pair.length!==2 || !labelled[i].test(pair[0].trim())) return null
      lines[i]=pair[1].trim()
    }
    if (!matches(lines,bothClasses)) return null
  } else if (!typed.some(shape=>matches(lines,shape))) return null

  // Only the validated eight-line form has two exact negative field answers.
  // All other negations, questions, sales and personal documents stay held.
  const checked=lines.length===8 ? lines.filter((_,i)=>i!==5 && i!==6) : lines
  const words=checked.join(' ').normalize('NFD').replace(/\p{M}/gu,'').replace(/[^a-z0-9]+/g,' ').trim()
  if (priorStop(words) || checked.some(possiblePurchase) || /\d{5}/.test(fields?lines[7]:'') ||
      /\b(?:no|not|dont|don t|cannot|can t|never|without|only if|unless|except|maybe|declin\w*|refus\w*|pas|pena|pa|nepli|uninterested|optout|interview|appointment|accept\w*|attend\w*|confirm\w*|book\w*|call|contact|reply|send|message|please|what|how|where|when|can|could|would|want|need|sales?|price|items?|payment|salary|pay|rate|fuel|rs|expired|invalid|learner\w*|suspend\w*|revok\w*|provisional|lost|pending|renew\w*|passport|identity|nic|id|brn|bank|otp|password|documents?|attachment|https?|www)\b/.test(words)) return null
  return fields ? 'We accept both full-time and part-time applications. Is your driving licence currently valid?' : formLicencePrompt
}
