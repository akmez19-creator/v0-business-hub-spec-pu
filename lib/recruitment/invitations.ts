import type { Slot } from './contract'
import { todayInMauritius } from '../business-date'

export type Lang = 'en' | 'fr' | 'mfe'
export const languages = ['en','fr','mfe'] as const
const zone = 'Indian/Mauritius'
export function windowText(slot:Slot, language:Lang) {
  const day = new Intl.DateTimeFormat(language==='en'?'en-GB':'fr-FR', {
    timeZone:zone,weekday:'long',day:'numeric',month:'long',year:'numeric',
  }).format(new Date(slot.start))
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  return day + ', ' + clock.format(new Date(slot.start)) + '–' + clock.format(new Date(slot.end!))
}

export const interviewDocuments = {
  en: 'Please bring a photocopy of your National ID card and your Certificate of Character (morality). Bring your BRN certificate if you have one. You can attend without a BRN if you’re willing to apply for one. Please don’t send documents in chat.',
  fr: 'Apportez une photocopie de votre carte nationale d’identité et votre certificat de moralité. Si vous avez un BRN, apportez aussi le certificat. Sans BRN, vous pouvez venir si vous êtes prêt à en demander un. N’envoyez pas de documents ici.',
  mfe: 'Amenn enn fotokopi ou kart idantite nasional ek ou sertifika moralite. Si ou ena enn BRN, amenn ou sertifika BRN osi. Si ou pena BRN, ou kapav vini si ou dispoze fer demars pou gagn enn. Pa avoy dokiman isi.',
} as const

// For matching replies to invitations sent before the ID photocopy request.
// Never send this version in a new invitation.
const previousDocuments = {
  en: 'Please bring your Certificate of Character (morality) and your BRN certificate if you have one. If you don’t have a BRN yet, you can still attend if you’re willing to apply for one. No need to send documents here.',
  fr: 'Apportez votre certificat de moralité et votre certificat BRN si vous en avez un. Sans BRN, vous pouvez quand même venir si vous êtes prêt à en demander un. N’envoyez pas de documents ici.',
  mfe: 'Amenn ou sertifika moralite ek ou sertifika BRN si ou ena enn. Si ou pena BRN, ou kapav vini si ou dispoze fer demars pou gagn enn. Pa avoy dokiman isi.',
} as const

export function invitation(slot:Slot, place:string, language:Lang) {
  return renderInvitation(slot,place,language,interviewDocuments[language])
}

function renderInvitation(slot:Slot, place:string, language:Lang, documents:string) {
  const when=windowText(slot,language)
  const venue=place.trim()
  return {
    en: 'You’re invited to a rider interview on '+when+'. Come any time in that window.\n'+venue+
      '\n'+documents+'\nCan you attend? Reply YES to confirm.',
    fr: 'Nous vous invitons à un entretien de livreur le '+when+'. Venez à tout moment pendant ce créneau.\n'+venue+
      '\n'+documents+'\nPouvez-vous venir ? Répondez OUI pour confirmer.',
    mfe: 'Nou invit ou pou enn interview pou travay livreur le '+when+'. Ou kapav vini ninport ki ler dan sa peryod-la.\n'+venue+
      '\n'+documents+'\nEski ou kapav vini? Reponn WI pou konfirme.',
  }[language]
}

function offeredWindow(sent:string, slots:Slot[], place:string, purpose:'booking'|'question') {
  if (!place.trim()) return null
  // For a question only, tolerate a staff-pasted invitation with reflowed
  // line breaks. Consent still requires the original, exact two-line separator.
  const matches=(offer:string)=>sent.endsWith('\n\n'+offer) ||
    (purpose==='question' && (' '+sent).replace(/\s+/gu,' ').endsWith(' '+offer.replace(/\s+/gu,' ')))
  for (const slot of slots) {
    if (!slot.autoInvite || !slot.end || slot.paused || Date.parse(slot.end)<=Date.now()) continue
    for (const lang of languages) {
      if (matches(invitation(slot,place,lang)) || matches(renderInvitation(slot,place,lang,previousDocuments[lang])))
        return {slot,lang}
    }
  }
  return null
}

export function offeredInterview(sent:string, slots:Slot[], place:string): {slot:Slot,lang:Lang}|null {
  return offeredWindow(sent,slots,place,'booking')
}

// Match what we actually offered. Never let the model or applicant choose a
// slot ID, create an appointment from a generic yes, or switch to a newer date.
export function acceptedWindow(text:string, sent:string|null, slots:Slot[], place:string) {
  // Allow a comma in an existing phrase and a stretched standalone "oui"/"wi".
  // Preserve question marks, conditions and any other words for staff review.
  const answer=text.trim()
    // An explicit yes can end with one thumbs-up. The emoji alone never counts.
    .replace(/\s*👍[🏻-🏿]?\uFE0F?$/u,'')
    .replace(/^(yes|oui|wi), ?(?=\p{L})/iu,'$1 ')
  const explicitFrench=isExplicitFrenchAcceptance(answer)
  if (!sent || (!explicitFrench && !/^(?:yes(?: please| i can attend| i will attend| i confirm)?|oui(?: je confirme| je serai présente?)?|wi(?: mo pou vini)?|(?:ou|w)i{2,6})[.!\s]*$/iu.test(answer))) return null
  const offered=offeredInterview(sent,slots,place)
  if (!offered || (explicitFrench && offered.lang!=='fr')) return null
  const {slot,lang}=offered
  return {slot,reply:interviewConfirmation(slot,place,lang)}
}

export function interviewConfirmation(slot:Slot,place:string,lang:Lang) {
  const when=windowText(slot,lang)
  return {
    en:'Thanks, your rider interview is confirmed for '+when+'.\n'+place.trim(),
    fr:'Merci, votre entretien de livreur est confirmé pour le '+when+'.\n'+place.trim(),
    mfe:'Mersi, ou interview pou travay livreur konfirme pou le '+when+'.\n'+place.trim(),
  }[lang]
}

export function isExplicitFrenchAcceptance(text:string) {
  return /^oui[,]? je confirme (?:pouvoir venir|ma présence|que je (?:peux venir|serai présente?))[.!]*$/iu.test(text.trim())
}

export function alternateDateReply(sent:string, slots:Slot[], place:string) {
  const offered=offeredWindow(sent,slots,place,'question')
  if (!offered) return null
  const {slot,lang}=offered
  const day=todayInMauritius(new Date(slot.start))
  // Only admin-enabled open windows can be offered in chat. A second time
  // on the same Mauritius calendar day is not an alternative date.
  const alternatives=slots.filter(s=>s.autoInvite && !s.paused && s.end &&
    Date.parse(s.start)>Date.now()+3600000 && Date.parse(s.end)>Date.parse(s.start) &&
    todayInMauritius(new Date(s.start))!==day)
  // The diary is chronological. Move forward rather than bouncing between
  // the first two invitations when someone asks for another day again.
  const alternative=alternatives.find(s=>todayInMauritius(new Date(s.start))>day)
  if (alternative) {
    const intro={en:'We have another date available.',fr:'Nous avons une autre date disponible.',
      mfe:'Ena enn lot dat disponib.'}[lang]
    return intro+'\n\n'+invitation(alternative,place,lang)
  }
  if (alternatives.length) return {
    en:'I don’t have a later interview date to offer right now. Which day would suit you better?',
    fr:'Je n’ai pas de date d’entretien plus tardive à vous proposer pour le moment. Quel jour vous conviendrait mieux ?',
    mfe:'Pou lemoman, mo pena enn dat interview pli tar pou propoze. Ki zour pou pli bon pou ou?',
  }[lang]
  if (!(Date.parse(slot.start)>Date.now()+3600000)) return null
  const when=windowText(slot,lang)
  // This asks for a preference. Never append an invitation or treat a
  // subsequent "yes" to this question as consent to the original date.
  return {
    en:'The only interview date I can offer right now is '+when+'. Which day would suit you better?',
    fr:'La seule date d’entretien que je peux vous proposer pour le moment est le '+when+'. Quel jour vous conviendrait mieux ?',
    mfe:'Pou lemoman, sel dat interview ki mo kapav propoze se '+when+'. Ki zour pou pli bon pou ou?',
  }[lang]
}
