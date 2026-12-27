import type { Slot } from './contract'
import { invitation, languages, type Lang } from './invitations'

const originalReceipts = [
  'Thank you. We’ve received your rider application details. Our team will review them.',
  'Merci, nous avons bien reçu les informations de votre candidature de livreur. Notre équipe les examinera.',
  'Mersi, nou finn gagn ou bann detay pou travay livreur. Nou lekip pou get ou aplikasyon.',
] as const
const receipts = {
  full: [
    'Thanks, we’ve received your application here in the chat. I’ve noted that you’re looking for full-time work.',
    'Merci, nous avons reçu votre candidature ici et bien noté que vous cherchez un poste à plein temps.',
    'Mersi, nou finn gagn ou aplikasyon isi dan chat. Nou finn note ki ou pe rod travay full-time.',
  ],
  part: [
    'Thanks, we’ve received your application here in the chat. I’ve noted that you’re looking for part-time work.',
    'Merci, nous avons reçu votre candidature ici et bien noté que vous cherchez un poste à temps partiel.',
    'Mersi, nou finn gagn ou aplikasyon isi dan chat. Nou finn note ki ou pe rod travay part-time.',
  ],
} as const
const flexibleReceipt='Thanks, we’ve received your application. I’ve noted that either full-time or part-time work would suit you.'
export const INTAKE_RECEIPTS = [...originalReceipts, ...receipts.full, ...receipts.part, flexibleReceipt]
const review = [
  'Our team will review your details.',
  'Notre équipe examinera vos informations.',
  'Nou lekip pou get ou bann detay.',
] as const
const explanation = {
  en: 'Our team reviews your details to prepare for the interview. You’ve already applied here, so there’s no need to apply again.',
  fr: 'Notre équipe examine vos informations pour préparer l’entretien. Vous avez déjà postulé ici, inutile de recommencer.',
  mfe: 'Nou lekip get ou bann detay pou prepar interview. Ou finn deza aplik isi, pa bizin aplik ankor.',
}
export const alreadyApplied = {
  en: 'You’ve already applied through this chat. Our team will review your details. There’s no need to apply again.',
  fr: 'Votre candidature est déjà enregistrée ici. Notre équipe examinera vos informations. Inutile de postuler à nouveau.',
  mfe: 'Ou finn deza aplik isi dan chat. Nou lekip pou get ou bann detay. Pa bizin aplik ankor.',
}
const newlyOpened = {
  en: 'The next interview is now open.',
  fr: 'Le prochain entretien est maintenant ouvert.',
  mfe: 'Prosenn interview inn ouver aster.',
}

function offer(window: Slot | undefined, place: string, lang: Lang) {
  if (!window?.autoInvite || window.paused || !window.end || !place.trim() ||
      !(Date.parse(window.start) > Date.now() + 3600000 && Date.parse(window.end) > Date.parse(window.start))) return ''
  return '\n\n' + invitation(window, place, lang)
}

// Never assign a preferred schedule just to generate an invitation.
export function flexibleInvitation(window: Slot | undefined, place: string) {
  const invite=offer(window,place,'en')
  return invite ? flexibleReceipt+invite : null
}

export function applicationReceipt(part: boolean, lang: Lang, window?: Slot, place = '') {
  const i = languages.indexOf(lang)
  return (part ? receipts.part : receipts.full)[i] + (offer(window, place, lang) || ' ' + review[i])
}

// Match the entire prior reply. A receipt containing an invitation, a custom
// staff message or a partial receipt must never trigger another invitation.
export function receiptLanguage(sent: string | null) {
  return languages.find((lang, i) => sent === originalReceipts[i] || sent === applicationReceipt(false, lang)
    || sent === applicationReceipt(true, lang))
}

export function explanationLanguage(sent: string) {
  return languages.find(lang => sent === explanation[lang] || sent === alreadyApplied[lang])
}

export function explainReview(lang: Lang, previous: string, window: Slot | undefined, place: string) {
  const invite = offer(window, place, lang)
  if (explanationLanguage(previous)) return invite ? newlyOpened[lang] + invite : null
  return explanation[lang] + invite
}

// Used only for a server-rendered offer or a booking already verified by acceptedWindow.
export function isFollowUpInvitation(text: string) {
  return languages.some(lang => text.startsWith(explanation[lang] + '\n\n') || text.startsWith(newlyOpened[lang] + '\n\n'))
}

// Inspect each bubble before punctuation is discarded. Unknown text, consent,
// refusals and anything that could refer to a purchase stay on the normal path.
export function isProgressQuestion(body: string) {
  const text = body.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
  if (/^[? ]+$/u.test(text)) return true
  const question = text.replace(/[?.! ]+$/u, '')
  return /^(?:why(?: is that)?|what now|what(?:'s|’s| is| are)? (?:the )?next(?: steps?)?|what happens (?:now|next)|(?:how|where) (?:to|can i|do i) apply|when is (?:the )?(?:next )?interview|what time is the interview)$/u.test(question)
    || /^(?:pourquoi|et (?:après|apres|maintenant)|quelle est la (?:suite|prochaine [ée]tape)|comment postuler|quand est l[’']entretien)$/u.test(question)
    || /^(?:kifer|ki prosenn etap|ki pou arive apre|kouma (?:mo )?(?:kapav )?(?:aplike|postile)|kan (?:ena )?interview)$/u.test(question)
}
