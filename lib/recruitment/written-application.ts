import { intakeFacts, type IntakeFacts } from './intake'
import { priorStop } from './protected-input'
import { possiblePurchase } from './customer-request'

// For the applicant card and identifying missing fields in a separately
// verified intake. Never supplies interview consent or authorises a send.
export type WrittenApplication = Omit<IntakeFacts,'availability'> & {
  availability: IntakeFacts['availability'] | 'both'
}

const fields = [
  ['home', /^(?:residential area|residence|home town|locality)$/],
  ['licence', /^(?:valid )?(?:driving |driver['’]?s )?licen[cs]e(?: *\( *car *\/ *motorcycle *\/ *both *\))?$/],
  ['vehicle', /^own (?:vehicle|car)(?: *\( *yes *\/ *no *\))?$/],
  ['type', /^(?:type of vehicle|vehicle type)$/],
  ['availability', /^(?:availability|availabilty)(?: *\( *full[ -]?time *\/ *part[ -]?time *\))?$/],
  ['name', /^(?:full )?name$/],
  ['age', /^age$/],
  ['phone', /^(?:contact (?:number|no\.?)|phone number)$/],
  ['experience', /^(?:previous )?delivery experience$/],
  ['employment', /^(?:employment status|currently employed(?: *\( *yes *\/ *no *\))?)$/],
  ['start', /^(?:earliest )?start(?:ing)? date$/],
] as const
const words=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()
const unrelated=/\b(?:dont|don t|do not|no more|leave me|go away|remove|uninterested|decline|refus\w*|not applying|no follow up|no contact|interview|accept|attend\w*|book\w*|confirm\w*|call|please|text me|message|contact me|send|help|if|maybe|unless|instead|want|need|deliver to|delivery date|sales?|sell|items?|products?|buy\w*|exchange|price|cost|how much|discount|command\w*|acheter|livraison|prix|payment|pay|salary|rate|rs|prompt|instructions?|https?|www|passport|identity|id|nic|cv|brn)\b/
const licenceTerms=new Set('car motorcycle bike moto motorbike cycle van truck lorry taxi bus private goods commercial light heavy motor vehicle vehicles manual automatic both only and learner learners permit provisional driving licence license class category a b c d e yes valid'.split(' '))
const startDate=/^(?:immediate(?:ly)?|now|today|tomorrow|asap|any ?time|as soon as possible|\d{1,2} \d{1,2} \d{2,4}|\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?: \d{4})?)$/

// Only read the applicant's own labelled answers. Validate the other fields
// without returning names, numbers, free text or dates to the caller.
export function writtenApplication(text:string):WrittenApplication|null {
  if (!text || text.length>2400 || /[?@#<>]|\p{Cf}/u.test(text)) return null
  const facts:WrittenApplication={home:null,licence:null,vehicle:null,availability:null}
  const seen=new Set<string>()
  let typePresent:boolean|undefined
  const rows=text.trim().split(/\r?\n|;/)
  // A cross-channel cover note describes a duplicate submission. It supplies
  // no evidence of account ownership or permission to contact another account.
  const cover=rows[0].trim().match(/^(?:(?:hello|hi)[!.,]? +)?(?:i )?already applied (?:via|on) (messenger|whatsapp)[.,]? +(?:re)?sending (?:it )?(?:via|on) (messenger|whatsapp)(?: too| as well)?(?: just in case)?[.!]? *(?:😊)?$/i)
  if (cover && cover[1].toLowerCase()!==cover[2].toLowerCase()) rows.shift()
  for (const row of rows) {
    if (!row.trim()) continue
    const parts=row.trim().replace(/^[-•–] */,'').replace(/[ \t\u00a0]+/g,' ').split(':')
    if (parts.length!==2) return null
    const label=parts[0].trim().replace(/^\*|\*$/g,'').toLowerCase()
    const key=fields.find(([,pattern])=>pattern.test(label))?.[0]
    if (!key || seen.has(key)) return null
    seen.add(key)
    const value=parts[1].trim().replace(/[.]$/,'').trim()
    if (!value) continue
    const answer=words(value)
    if (value.length>240 || !answer || priorStop(answer) || unrelated.test(answer) || possiblePurchase(value)) return null
    switch (key) {
      case 'home':
        if (!/^[\p{L} .’'-]{2,65}$/u.test(value) || /\b(?:or|ou|and|either|work|in|at|from|my|i|live|not|no|yes)\b/.test(answer)) return null
        facts.home=intakeFacts([{role:'applicant',text:answer==='grand baie'?'Grand Bay':value}]).home
        break
      case 'availability': {
        const choice=value.toLowerCase().replace(/(full|part)[ -]?time/g,'$1 time').replace(/partime/g,'part time')
        if (/^(?:both|(?:both )?(?:full time and part time|part time and full time|full time & part time|part time & full time))$/.test(choice)) facts.availability='both'
        else if (/^(?:full|part) time(?: only)?$/.test(choice)) facts.availability=choice.startsWith('full')?'full':'part'
        else if (!/^full time *\/ *part time$/.test(choice)) return null
        break
      }
      case 'licence':
        // Class names, including a mixture of full and learner categories,
        // cannot establish whether the required licence is currently valid.
        if (/^(?:yes )?(?:currently )?valid(?: driving licen[cs]e)?$/.test(answer) || (label.startsWith('valid ') && answer==='yes')) facts.licence='valid'
        else if (/^(?:invalid|expired|not valid|suspended|revoked)$/.test(answer) || (label.startsWith('valid ') && answer==='no')) facts.licence='invalid'
        else if (!/^(?:no|none|n a)$/.test(answer) && !answer.split(' ').every(word=>licenceTerms.has(word))) return null
        break
      case 'vehicle':
        if (/^yes(?: (?:car|bike|motorcycle|van|scooter))?$/.test(answer)) facts.vehicle='own'
        else if (/^(?:no|none)$/.test(answer)) facts.vehicle='none'
        else if (!/^(?:car|motorcycle|bike|van|scooter|yes no)$/.test(answer)) return null
        break
      case 'type':
        if (!/^[\p{L}\d .’'()/-]{1,85}$/u.test(value)) return null
        typePresent=!/^(?:none|no|n a|nil)$/.test(answer)
        break
      case 'name':
        if (!/^[\p{L} .’'-]{2,80}$/u.test(value)) return null
        break
      case 'age':
        if (!/^\d{1,3}(?: ?(?:years?|yrs?)(?: old)?)?$/.test(answer)) return null
        break
      case 'phone': {
        const phones=value.split(/[,/]/)
        if (phones.length>3 || phones.some(p=>!/^(?:\+?230)?5\d{7}$/.test(p.replace(/[ -]/g,'')))) return null
        break
      }
      case 'experience':
        if (!/^[\p{L}\d .’,&'()/-]+$/u.test(value)) return null
        break
      case 'employment':
        if (!/^(?:yes|no|employed|self employed|freelancer|unemployed(?: but working as a freelancer)?)$/.test(answer)) return null
        break
      case 'start':
        if (!startDate.test(answer)) return null
    }
  }
  if (facts.vehicle && typePresent!==undefined && typePresent!==(facts.vehicle==='own')) return null
  if (seen.size<2 || !['licence','vehicle','type','availability'].some(k=>seen.has(k))) return null
  return Object.values(facts).some(v=>v!==null) ? facts : null
}
