import { additionalWording, type Wording } from '../mega-ai/wording'

// Pure private-inbox signals. A past hiring ad, product label, vehicle or
// place is never sufficient by itself. Preserve unsupported characters rather
// than erasing product names, negative clauses or other messages.
function phrase(text: string) {
  if (!text || text.length > 220) return ''
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  if (!/^[a-z0-9 .,?!’'\-]+$/.test(plain)) return ''
  return plain.replace(/[ .,?!’'\-]+/g, ' ').trim()
    .replace(/^(?:hi|hello|hey|good morning|good afternoon|bonjour|bonsoir|bonzour|bonzur) /, '')
    .replace(/^(?:please|pls|plz|svp) /, '')
    .replace(/ (?:please|pls|plz|svp|thanks|thks|thank you|merci|mersi)$/, '')
}

// Additional handling only for messages received after this build. A missing
// build timestamp disables the extension, without disabling existing replies.
export function newRoutingTurn(at: Date): boolean {
  const build = Date.parse(process.env.BUILD_AT ?? '')
  return +at > build && +at <= Date.now()
}

export function riderRateQuestion(text: string) {
  return /^(?:(?:(?:am|i am|i m|im) in this field [1-9]\d? years? )?i have (?:a |my own )(?:van|car|bike|motorcycle|moto|vehicle) )?how much (?:do )?you pay (?:a|per|for each) (?:parcel|delivery|successful delivery)$/.test(phrase(text))
}

export function explicitRiderEnquiry(text: string): boolean {
  const s = phrase(text)
  return riderRateQuestion(text) ||
    /^(?:no )?(?:i m |im |i am )?(?:asking|enquiring|inquiring) (?:about|for) (?:the |a |my )?(?:(?:delivery |rider |driver )?job application|work application|(?:delivery )?(?:driver|rider|contractor) (?:application|vacancy|job|position))$/.test(s) ||
    /^(?:no )?(?:i ve|ive|i have|i) (?:seen|saw) (?:the |your |a )?(?:post|advert|advertisement|ad) (?:for|about) (?:a |the )?(?:delivery )?(?:driver|rider|contractor)(?: job| position| vacancy)?$/.test(s) ||
    /^(?:(?:i am|am|im|i m) )?interested (?:for|in) (?:delivery|delivering|deliveries)(?: work)? (?:and )?(?:i )?have (?:my )?(?:own )?(?:car|van|motorbike|motorcycle|bike|vehicle|moto)$/.test(s) ||
    /^(?:full |more )?(?:information|info|details) (?:about|on|for) (?:your |the )?delivery (?:driver|rider|contractor)(?: position| job| vacancy)?$/.test(s) ||
    /^(?:mo pe rod travay pou fer (?:delivery|livrezon)|mo le fer livrezon pou zot|je me renseigne sur le poste de (?:chauffeur )?livreur)$/.test(s)
}

// A one-off clarification, not an accepted application or a booking.
// Unclear vehicle answers from a product conversation must stay with Sales.
export function jobInterestClue(text: string, rules?:Wording): boolean {
  const s = phrase(text)
  return explicitRiderEnquiry(text) || additionalWording('rider',text,rules) ||
    /^(?:(?:i am|i m|im|am) )?interested (?:and )?i have (?:my |a )?(?:own )?(?:car|van|moto|bike|motorbike|motorcycle|vehicle)$/.test(s) ||
    /^(?:for delivery (?:driver|rider)|(?:part|full) ?time delivery service|(?:are )?you (?:are )?looking for delivery|i (?:got|have) (?:a |my )?(?:valid )?driver(?: s|s)? li(?:s?cence|cense|scense)|valid driving licen[cs]e)$/.test(s)
}

export const clarifyRider = 'Thanks for clarifying. Are you asking about applying for work as a delivery rider?'
