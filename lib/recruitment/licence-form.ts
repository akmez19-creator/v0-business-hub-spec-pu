import type { IntakeFacts } from './intake'
import { staffFormFacts } from './staff-form'

// Only for an answer to the verified rider questionnaire. These abbreviated
// labels are not general chat instructions or proof of a valid licence.
// Validate the label only. Start preferences never select an appointment.
const month='(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const day='(?:0?[1-9]|[12][0-9]|3[01])(?:st|nd|rd|th)?'
const start=new RegExp('^(?:now|immediately|asap|(?:'+day+' '+month+'|'+month+' '+day+')(?: [0-9]{4})?)$')
const fields=[
  ['name',/^(?:full )?name$/, /^[\p{L}][\p{L}.’' -]{1,79}$/u],
  ['age',/^age$/, /^\d{1,3}(?: ?(?:years?|yrs?|ans)(?: old)?)?$/],
  ['home',/^(?:address|locality|residential area|residence|home town)$/, /^[\p{L}][\p{L}.’' -]*(?:\/[\p{L}.’' -]+)?$/u],
  ['phone',/^(?:contact (?:number|no\.?)|phone(?: number)?|tel)$/, /^(?:\+?230 ?)?5(?: ?\d){7}$/],
  ['category',/^(?:dl|driver'?s? licen[cs]e|driving licen[cs]e)$/, /^(?:private )?car(?: licen[cs]e)?$/],
  ['own',/^own (?:car|vehicle)$/, /^yes$/],
  ['type',/^(?:type(?: of vehicle)?|vehicle type)$/, /^(?:(?:small|private) )?car$/],
  ['experience',/^(?:previous )?delivery exp(?:erience)?$/, /^(?:no|none|yes|no (?:previous )?delivery experience)$/],
  ['employed',/^(?:currently )?employed$/, /^(?:yes|no)$/],
  ['availability',/^(?:availability|avl)$/, /^(?:full|part)[ -]time$/],
  ['start',/^earliest (?:start(?:ing)? date|joining day)$/, start],
] as const

export function licenceFormFacts(text:string):IntakeFacts|null {
  if (!text || text.length>1400 || /[?@#<>]|\p{Cf}/u.test(text)) return null
  const answers=new Map<string,string>()
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue
    const line=raw.trim().replace(/^[-•] */,'').replace(/[ \t]+/g,' ').toLowerCase()
      .replace(/^own car$/,'own car: yes')
      .replace(/^no (?:previous )?delivery experience$/,'delivery experience: no')
      .replace(/^((?:currently )?employed) (yes|no)$/,'$1: $2')
    const parts=line.split(':')
    if (parts.length!==2) return null
    const [label,answer]=parts.map(s=>s.trim())
    const field=fields.find(([,pattern])=>pattern.test(label))
    if (!field || !answer || answer.length>100 || !field[2].test(answer) || answers.has(field[0])) return null
    if ((field[0]==='name' || field[0]==='home') &&
        /\b(?:or|and|ou|work|either|i|my|no|not|none|yes|never|don['’]?t|unable|without|expired|learner|licen[cs]e|car|vehicle|stop|opt out|unsubscribe|assistant|agent|withdraw\w*|full|part|mo|je|habite|pas|pena|pa|nepli)\b/i.test(answer)) return null
    answers.set(field[0],answer)
  }
  const availability=answers.get('availability')
  if (!answers.has('category') || !answers.has('own') || !availability) return null
  // Reuse the existing town and mixed-request checks. Never split a composite
  // address into a guessed locality or return any personal fields.
  const address=answers.get('home'), name=answers.get('name')
  const checked=staffFormFacts([
    name && 'Name: '+name,
    address && 'Locality: '+address.replace('/',' '),
    'Own vehicle: yes','Availability: '+availability,
  ].filter(Boolean).join('\n'))
  if (!checked?.availability || checked.vehicle!=='own') return null
  return {...checked,home:address?.includes('/') ? null : checked.home,licence:null}
}
