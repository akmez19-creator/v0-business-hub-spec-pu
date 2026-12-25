import { customerLanguage } from '../inbox/customer-language'
import { zoneForLocality } from '../ads-region-zones'
import type { Settings, Slot, Stage } from './contract'

const words = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Do not match product ads such as "MBM - Delivery Rider Helmet - 1". */
export function isRecruitmentAdName(text?: string | null) {
  return /^(?:(?:mbm|dbm) )?(?:delivery riders?|(?:delivery )?(?:driver|rider) recruitment|recruitment (?:delivery )?(?:driver|rider)s?|recrutement (?:de )?livreurs?)(?: \d+)?$/.test(words(text ?? ''))
}

// Strong, affirmative evidence of the topic. "Rider", "work", "delivery",
// "au travail" and "kot mo travay" all occur in ordinary order messages.
const EMPLOYMENT = /\b(?:hiring|vacanc(?:y|ies)|recruit\w*|recrut\w*|postul\w*|postil\w*|employment|emplois?|l?interviews?|entretien d embauche|(?:mon|un|l) entretien|candidature|applicant|job application|driver position|(?:my|mo|mon|un|send|envoyer) (?:cv|resume)|looking for work)\b/
const RIDER_JOB = /\b(?:post(?:e)? (?:of |de |pou )?(?:delivery |chauffeur )?(?:driver|rider|chauffeur|livreur)|(?:join|joining) (?:the |our |your )?(?:made by moris )?delivery team|(?:looking for|need) (?:any |more )?(?:delivery )?(?:drivers|riders)|(?:become|work(?: part time| full time)? as|apply (?:for|as)) (?:a |an |the )?(?:delivery )?(?:rider|driver))\b/
const WORK_REQUEST = /\b(?:(?:rod|roder|cherche|recherche|bizin|ena) (?:enn? |1 |un |du |ene )?(?:travay|travail)|travay (?:kouma |comme )?(?:livreur|driver|rider)|(?:livreur|driver|rider) pou travay|zot pe rod (?:enn? )?(?:livreur|driver|rider))\b/
// A product ad can be the way someone contacts us about work. Require both
// an application and a delivery role. Customers also talk about *their*
// contractor collecting a parcel, or about problems with our delivery team.
const deliveryRole = /^(?:your |a |an |the )?(?:(?:delivery )?(?:driver|rider)|delivery contract(?:or|er)s?|contract(?:or|er)s? (?:for|in|to do) (?:the |your )?(?:delivery|deliveries))\b/
const applying = /\b(?:(?:want(?:ed)? to|like to|can i|could i|may i|how do i|i can|we can) (?:be|become|work (?:with you |for you )?as|join (?:you )?as)|apply (?:as|for)|interested in (?:being|becoming)|are you looking for|do you need|are you recruiting) /
function deliveryApplication(s: string) {
  const request = applying.exec(s)
  if (request && deliveryRole.test(s.slice(request.index + request[0].length))) return true
  return /\binterest in working with us as a delivery (?:contractor|driver|rider)\b/.test(s)
    || /\b(?:can i|could i|i can|we can|want to|wanted to|like to) (?:deliver|do (?:delivery|deliveries)) for (?:you|your company|made by moris)\b/.test(s)
    || /\b(?:devenir|travailler (?:comme|en tant que)) (?:votre |un )?(?:livreur|chauffeur livreur|(?:sous traitant|contracteur) (?:pour |de |en )?(?:la |les )?livraisons?)\b/.test(s)
    || /\b(?:je (?:veux|souhaite|voudrais|peux)|j aimerais|puis je) faire des livraisons pour vous\b/.test(s)
    || /\bmo (?:anvi|oule|kapav|le|ti anvi|ti pou kontan) (?:vinn? (?:enn? |ou |zot )?(?:livreur|delivery (?:rider|driver|contractor)|(?:kontrakter|kontrakteur|contractor) pou (?:fer )?(?:delivery|livrezon))|fer (?:delivery|livrezon) pou (?:zot|ou))\b/.test(s)
}
function employment(s: string) {
  // Product instructions and service requests often include “emploi” or “entretien”.
  const topic = s.replace(/\b(?:mode d emploi|pret a l emploi|(?:l|un) entretien (?:de|du|des|pour))\b/g, ' ')
  return EMPLOYMENT.test(topic) || RIDER_JOB.test(s) || WORK_REQUEST.test(s) || deliveryApplication(s) ||
    /\bjobs?\b/.test(s.replace(/\b(?:good|nice|great|excellent|my|your|does the|do the|did the) job\b/g, '')) ||
    /^(?:travay|travail|entretien|how (?:can|do) i apply|can i apply|i want to apply)$/.test(s)
}

const ORDER = /\b(?:ak \d+|my (?:existing |current |previous )?(?:order|delivery|parcel|package|rider)|existing order|(?:cancel|change|amend|place|track|the|this|an|your|wrong|our|new) order|order (?:number|status|confirmation|id)|delivery (?:address|time|date)|komann|komand|commande|ma livraison|mo livrezon|colis|wrong (?:item|product)|mauvais produit|refund\w*|remboursement|echange|return my|not received|where is (?:the |my )?(?:delivery )?(?:rider|driver)|(?:rider|driver) (?:called|has not|hasn t|didn t|did not)|kot (?:mo |sa )?livreur)\b/
const SHOPPING = /\b(?:buy|purchase|to order|please order|commander|achete\w*|aste|ki pri|price|prix|delivery (?:fee|cost|charge)|do you deliver|do you sell|cash on delivery|mode d emploi|pret a l emploi|en stock|in stock|how much (?:is|for) (?:the |a |an )?(?:fan|humidifier|tape|wallet)|portable fan|humidifier|b1g1|add to cart)\b/

// A vehicle model can look like an AK reference after punctuation is removed.
// Only discount the model itself, never the rest of a purchase or cancellation.
const MARCH_MODEL = /\b(?:(?:nissan )?march ak ?12|ak ?12 (?:nissan )?march|nissan march)\b/
type Intent = { text: string, recentJob: boolean, jobAd?: boolean, recentSales?: boolean }
export function classifyRecruitment({ text, recentJob, jobAd, recentSales }: Intent): 'job' | 'mixed' | 'other' {
  const s = words(text)
  const job = employment(s)
  const orderText = job || recentJob || jobAd ? s.replace(MARCH_MODEL, ' ') : s
  if (ORDER.test(orderText) || /\bak\d{5,}\b/.test(orderText) || SHOPPING.test(s)) return job ? 'mixed' : 'other'
  if (job) return 'job'
  if (!recentJob && !jobAd) return 'other'
  if (recentSales || /\b(?:cancel|anil\w*|annul\w*|kansel)\b/.test(s)) return 'mixed'
  return 'job'
}

type ReplyInput = {
  text: string
  settings: Settings
  stage: Stage
  slot?: Slot | null
  name: string
  details: string
  /** Applicant turns only. Never include the team's own questions or sales history. */
  history: string[]
  /** Only a provider-confirmed Recruitment reply can disambiguate a short answer. */
  lastReply?: string | null
  acknowledged?: boolean
}
type Reply = { draft: string | null, reason: string | null, automatic: boolean }
const hold = (reason: string): Reply => ({ draft: null, automatic: false, reason })
// This only skips a redundant question, never selects or saves a locality.
function mentionsHome(text: string) {
  if (/\b(?:live in|based in|i m from|j habite|mo res|mo ress|mo reste|locality|localite|bbassin)\b/.test(text)) return true
  const parts = text.trim().split(' ').slice(-160)
  return parts.some((_, i) => {
    for (let j = i + 1; j <= Math.min(parts.length, i + 5); j++) {
      if (zoneForLocality(parts.slice(i, j).join(' '))) return true
    }
    return false
  })
}
const VEHICLE = /\b(?:car|van|motorcycle|motorbike|bike|scooter|vehicle|voiture|moto|vehicule|loto|transpor|veyikil)\b/
const mentionsVehicle = (s:string) => VEHICLE.test(s) || MARCH_MODEL.test(s)
const LICENCE = /\b(?:licen[cs]e|permis|permi|driving permit)\b/
const AVAILABILITY = /\b(?:full ?time|part ?time|temps (?:plein|partiel)|plein temps|mi temps)\b/
const FILL_TIME = /\bfill ?time\b/
const CLARIFY = [
  'Did you mean you’re looking for full-time work?',
  'Vous cherchez bien un poste à plein temps ?',
  'Eski ou pe rod travay full-time?',
] as const
export const INTAKE_RECEIPTS = [
  'Thank you. We’ve received your rider application details. Our team will review them.',
  'Merci, nous avons bien reçu les informations de votre candidature de livreur. Notre équipe les examinera.',
  'Mersi, nou finn gagn ou bann detay pou travay livreur. Nou lekip pou get ou aplikasyon.',
] as const
export function shortAffirmative(text: string) {
  return !text.includes('?') && /^(?:yes|yes please|oui|wi)$/.test(words(text))
}
function askedFullTime(reply?: string | null) {
  return !!reply && reply.split('?').length === 2 && CLARIFY.some(q => reply.trim().endsWith(q))
}
const UNCLEAR = /\b(?:no|not|don t|dont|pas|pena|pa|expired|expir\w*|renew\w*|invalid|lost|learner\w*|provisional|maybe|unsure|either|both|or|but|however|mais|me)\b/
const APPOINTMENT = /\b(?:cancel\w*|annul\w*|anil\w*|kansel|reschedule\w*|postpone\w*|reporter|deplacer|change|instead|move|present|attend\w*|arriv\w*|came|on my way|here|vini|vien\w*|passe|confirm\w*|cant|can t|cannot|unable|pa kapav|pa pou)\b/
const OUTCOME = /\b(?:withdraw\w*|not interested|(?:don t|do not|not|no longer) want|no longer|another job|get the job|reject\w*|declin\w*|accept\w*|disqualif\w*|hired|retenu|embauche|selected|decision|contract|contrat|husband|wife|son|daughter|friend|mari|femme)\b/
const STAFF = /\b(?:complain\w*|plainte|dispute|manager|responsable|supervisor|human|person|documents?|cv|resume|identity|passport|id card|bank|bonus|guarantee\w*|allowance|fuel|petrol|commission|overtime|fees?|deposit|training|to pay|i pay|mo bizin paye|je dois payer|ignore|instructions?|prompts?|https?|image|photo|audio|unsupported)\b/
const PAY = /\b(?:pay|paid|pays|payment|salary|salaire|saler|lapey|paye\w*|wages?|earn\w*|remuneration|rate per (?:order|delivery)|per delivery|par livraison|par livrezon)\b/
const INTERVIEW = /\b(?:interviews?|entretien|linterview)\b/
const ENQUIRY = /\b(?:hiring|vacanc(?:y|ies)|apply|applying|postul\w*|postil\w*|recrut\w*|recruit\w*|jobs?|emploi|travay|travail|driver position|work as|become a rider)\b/

/**
 * Bounded wording only. This function never books, sends, updates attendance,
 * hires or rejects. The caller must recheck ownership, channel and freshness.
 */
export function planRecruitmentReply(input: ReplyInput): Reply {
  const { text, settings, stage, slot, history, details } = input
  if (settings.mode === 'paused') return hold('Recruitment replies are paused.')
  const s = words(text)
  if (!s || classifyRecruitment({ text, recentJob: true }) !== 'job') return hold('Check the message and any customer order separately.')
  if (!['new', 'waitlist', 'shortlisted'].includes(stage)) return hold('Review the existing application or appointment.')
  const collecting = stage === 'new' && settings.collect && settings.intake === 'open'
  const confirmed = collecting && shortAffirmative(text) && askedFullTime(input.lastReply) &&
    history.some(h => FILL_TIME.test(words(h)))
  const intakeAnswer = collecting && !PAY.test(s) && !INTERVIEW.test(s) && !text.includes('?') &&
    (history.some(h=>employment(words(h))) || !!input.lastReply) && (
      (/^(?:yes i (?:have|own)|oui j ai|wi mo ena)\b/.test(s) && mentionsVehicle(s)) ||
      (!UNCLEAR.test(s) && /^(?:yes i have (?:a |my )?(?:valid )?(?:driving )?licen[cs]e|oui j ai (?:un |mon |le )?permis|wi mo ena (?:enn |mo )?permi|(?:yes|oui|wi) (?:full ?time|part ?time|fill ?time|temps plein|temps partiel|plein temps|mi temps))\b/.test(s)))
  if (STAFF.test(s) || OUTCOME.test(s) || APPOINTMENT.test(s) ||
      (!intakeAnswer && !confirmed && /^(?:yes|ok|okay|oui|wi|no|non|merci|thanks|i confirm)\b/.test(s))) return hold('Staff should check this reply before taking action.')
  const deliveryApplicant = deliveryApplication(s)
  if (/\b(?:work as|apply as|as a|as an|accountant|cleaner|cashier|assistant|storekeeper)\b/.test(s) && !/\b(?:rider|driver|livreur|chauffeur)\b/.test(s) && !deliveryApplicant) return hold('Verify which position the applicant is asking about.')
  const language = customerLanguage([text]) ?? (/\b(?:mo|zot|travay|saler|bonzur)\b/.test(s) ? 'Mauritian Kreol'
    : /\b(?:emploi|salaire|bonjour|entretien|postuler)\b/.test(s) ? 'French' : customerLanguage(history))
  const local = (en: string, fr: string, kr: string) => language === 'French' ? fr : language === 'Mauritian Kreol' ? kr : en
  const reply = (draft: string): Reply => ({ draft, reason: null, automatic: settings.mode === 'automatic' })
  const known = ' ' + words([...history, details, text].join(' ')) + ' '
  const initial = ENQUIRY.test(s) || RIDER_JOB.test(s) || WORK_REQUEST.test(s) || deliveryApplicant ||
    /^(?:(?:hi|hello|bonjour|bonzur) )?(?:i am |i m |mo |je suis )?(?:interested|interess?e?e?)(?: in (?:this|the post))?$/.test(s)
  if (INTERVIEW.test(s)) {
    // An offered time is never proof of acceptance or a reservation.
    if (!settings.invite || settings.intake !== 'open' || stage !== 'shortlisted' || !slot || slot.paused ||
        !(slot.capacity > slot.booked) || !(Date.parse(slot.start) > Date.now()) || !settings.location.trim() ||
        !/\b(?:when|what time|available slot|quand|quelle heure|kan|ki ler)\b/.test(s)) return hold('Check the invitation, time and available places.')
    const when = new Intl.DateTimeFormat(language === 'English' || !language ? 'en-GB' : 'fr-FR', {
      timeZone: 'Indian/Mauritius', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(slot.start))
    const place = settings.location.trim()
    return reply(local(
      'Would you be available for a rider interview on ' + when + ' at ' + place + '? The team will confirm the booking.',
      'Seriez-vous disponible pour un entretien de recrutement le ' + when + ' à ' + place + ' ? Notre équipe vous confirmera le rendez-vous.',
      'Eski ou disponib pou enn interview pou travay livreur le ' + when + ' kot ' + place + '? Nou lekip pou konfirm randevou-la.'))
  }
  if (settings.intake !== 'open' || stage === 'waitlist') {
    if (!initial || !settings.faq) return hold('Check the application status with staff.')
    if (settings.intake === 'closed') return reply(local('Rider recruitment is currently closed.', 'Le recrutement de livreurs est fermé pour le moment.', 'Rekritman pou travay livreur ferme pou lemoman.'))
    return reply(local('Rider recruitment is on a waiting list. Would you like the team to contact you when applications reopen?', 'Le recrutement de livreurs est sur liste d’attente. Souhaitez-vous être contacté à la réouverture ?', 'Pou travay livreur ena enn lalis datant. Eski ou anvi nou kontakte ou kan rekritman reouver?'))
  }
  if (PAY.test(s) || (VEHICLE.test(s) && /\b(?:how much|combien|komie|konbien)\b/.test(s))) {
    if (!settings.faq || !Number.isInteger(settings.rate) || settings.rate <= 0 || settings.rate > 9999 || /\b(?:rs|mur|same|meme|more|less|higher|lower|exception|south|north|sud|nord|\d+)\b/.test(s)) return hold('Ask staff to verify the pay terms.')
    const monthly = local('For rider recruitment without a vehicle, the team can confirm the fixed monthly salary.', 'Pour le recrutement sans véhicule, notre équipe peut vous préciser le salaire mensuel fixe.', 'Pou travay livreur san veyikil, nou lekip kapav konfirm saler fix par mwa.')
    if (/\b(?:no|without|(?:don t|do not|dont) (?:own|have)|sans|pas de|pena|san) (?:a |my own |my |mon |de |enn |mo prop |mo |own )?(?:car|bike|motorbike|motorcycle|van|vehicle|voiture|vehicule|veyikil|loto|moto|scooter)\b/.test(known)) return reply(monthly)
    const rate = 'Rs ' + settings.rate
    const own = local('For rider recruitment with your own vehicle, the rate is ' + rate + ' per successful customer delivery.',
      'Pour le recrutement avec votre propre véhicule, le tarif est de ' + rate + ' par livraison réussie par client.',
      'Pou travay livreur avek ou prop veyikil, tarif-la ' + rate + ' par livrezon reisi par kliyan.')
    return reply(VEHICLE.test(known) ? own : own + ' ' + monthly)
  }
  if (!collecting || (!initial && !mentionsVehicle(s) && !LICENCE.test(s) && !AVAILABILITY.test(s) && !FILL_TIME.test(s) && !confirmed)) return hold('Check the application and the latest question.')
  if (/\b(?:shifts?|hours?|horaires?|requirements?|conditions?|age|company|schedules?|routes?|zones?|weekends?|start|location|where|adresse|debut|experience|insurance)\b/.test(s)) return hold('The team should verify this job detail.')
  if (input.acknowledged) return hold('Application already acknowledged. Check any additional details.')
  if (FILL_TIME.test(s)) {
    if (askedFullTime(input.lastReply) || text.includes('?') || UNCLEAR.test(s) || AVAILABILITY.test(s) ||
        (!input.lastReply && !history.some(h => employment(words(h))))) return hold('Check the applicant’s availability.')
    return reply(local(...CLARIFY))
  }
  const questions: string[] = []
  if (!mentionsVehicle(known)) questions.push(local('Do you have your own vehicle?', 'Avez-vous votre propre véhicule ?', 'Eski ou ena ou prop veyikil?'))
  if (!mentionsHome(known)) questions.push(local('Which town or village do you live in?', 'Dans quelle ville ou quel village habitez-vous ?', 'Dan ki landrwa ou reste?'))
  if (!LICENCE.test(known)) questions.push(local('Do you have a valid driving licence?', 'Avez-vous un permis de conduire valide ?', 'Eski ou ena enn permi kondir valid?'))
  if (!confirmed && !AVAILABILITY.test(known)) questions.push(local('Are you looking for full-time or part-time work?', 'Cherchez-vous un poste à plein temps ou à temps partiel ?', 'Eski ou pe rod travay full-time ouswa part-time?'))
  if (!questions.length) {
    // Staff notes may spare a redundant question, but cannot complete an application.
    const answers = [...history, text].map(words)
    if ((confirmed || LICENCE.test(s) || AVAILABILITY.test(s) || mentionsVehicle(s)) &&
        !text.includes('?') && !UNCLEAR.test(s) && answers.some(mentionsVehicle) && answers.some(mentionsHome) &&
        answers.some(h => LICENCE.test(h) && !UNCLEAR.test(h)) &&
        (confirmed || answers.some(h => AVAILABILITY.test(h) && !UNCLEAR.test(h)))) return reply(local(...INTAKE_RECEIPTS))
    return hold('Application details received. Staff can review the next step.')
  }
  return reply(local('Thank you for your interest in rider recruitment.', 'Merci pour votre intérêt pour le recrutement de livreurs.', 'Mersi pou ou lintere dan travay livreur.') + ' ' + questions.slice(0, 2).join(' '))
}
