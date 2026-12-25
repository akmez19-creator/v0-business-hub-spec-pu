import type { Slot } from './contract'

export type Lang = 'en' | 'fr' | 'mfe'
export const languages = ['en','fr','mfe'] as const
const zone = 'Indian/Mauritius'
function windowText(slot:Slot, language:Lang) {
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

// Match what we actually offered. Never let the model or applicant choose a
// slot ID, create an appointment from a generic yes, or switch to a newer date.
export function acceptedWindow(text:string, sent:string|null, slots:Slot[], place:string) {
  if (!sent || !place.trim() || !/^(?:yes(?: please| i can attend| i will attend| i confirm)?|oui(?: je confirme| je serai présent[e]?)?|wi(?: mo pou vini)?)[.!\s]*$/iu.test(text.trim())) return null
  for (const slot of slots) {
    if (!slot.autoInvite || !slot.end || slot.paused || Date.parse(slot.end)<=Date.now()) continue
    for (const lang of languages) {
      if (!sent.endsWith('\n\n'+invitation(slot,place,lang)) &&
          !sent.endsWith('\n\n'+renderInvitation(slot,place,lang,previousDocuments[lang]))) continue
      const when=windowText(slot,lang)
      const reply={
        en:'Thanks, your rider interview is confirmed for '+when+'.\n'+place.trim(),
        fr:'Merci, votre entretien de livreur est confirmé pour le '+when+'.\n'+place.trim(),
        mfe:'Mersi, ou interview pou travay livreur konfirme pou le '+when+'.\n'+place.trim(),
      }[lang]
      return {slot,reply}
    }
  }
  return null
}
