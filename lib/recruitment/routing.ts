import { customerLanguage } from '../inbox/customer-language'
import { zoneForLocality } from '../ads-region-zones'
import type { Settings, Slot, Stage } from './contract'
import type { Reading } from './understand'
import { interviewDocuments, invitation, type Lang } from './invitations'
import { alreadyApplied, applicationReceipt } from './application'
import { intakeConfirmation, intakeFacts, type IntakeFacts } from './intake'
import { intakeQuestions, jobQuestion, payAnswer } from './questions'
import { isWorkApplicationQuestion } from './work-pattern'

const words = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// Keep every word, including names written outside the Latin alphabet.
// Do not turn "Apply now <product>" into a bare application prompt.
const sourceWords = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Require a complete rider campaign title even if it has a call to action. */
export function isRecruitmentAdName(text?: string | null) {
  const title = sourceWords(text ?? '').replace(/^(?:mbm|dbm) /, '').replace(/ \d+$/, '')
    .replace(/^apply now | apply now$/, '')
  return /^(?:delivery riders?|(?:delivery )?(?:driver|rider) recruitment|recruitment (?:delivery )?(?:driver|rider)s?|recrutement (?:de )?livreurs?)$/.test(title)
}

/** A button label is meaningful only with this turn's registered source.
 * Keep this separate from employment(), which also runs on product ads. */
export function isRecruitmentApplyPrompt(text: string) {
  const prompt = sourceWords(text).replace(/^(?:hi|hello) /, '').replace(/ (?:please|pls|plz)$/, '')
  return /^(?:(?:i want to|i would like to|i d like to|can i|may i|how (?:can i|do i|to)) )?apply now(?: (?:for|as) (?:a |the )?(?:delivery )?(?:rider|driver|contractor)(?: job| position)?)?$/.test(prompt)
}

// These requests identify the work themselves. A standalone "Apply now",
// "I need a rider" or "Is the driver available?" has no such evidence.
export function isDirectRiderApplication(text: string) {
  if (isWorkApplicationQuestion(text)) return true
  const request = sourceWords(text)
    .replace(/^(?:hi|hello|bonjour|bonsoir|bonzur|bonzour|please) /, '')
    .replace(/ (?:please|pls|plz|thanks|svp|merci|how to apply)$/, '')
  return /^(?:(?:i am|i m|im|am) )?interested (?:for|in|to be|in becoming) (?:a |the )?(?:delivery )?(?:rider|driver|livreur)(?: job| position| vacancy)?$/.test(request)
    || /^(?:i want to|i would like to|i d like to|can i|how (?:do i|can i|to)) (?:join as|apply as|work as|become|be) (?:a |your |the )?(?:delivery )?(?:rider|driver|livreur)$/.test(request)
    || /^(?:(?:any|is there (?:a|any)|do you have (?:a|any)) )?(?:job|rider|driver|delivery rider|delivery driver) vacanc(?:y|ies)(?: available)?$/.test(request)
    || /^(?:are you hiring (?:delivery )?(?:riders?|drivers?)|(?:i am |i m |im )?looking for (?:a |the )?(?:delivery )?(?:rider|driver) job)$/.test(request)
    || /^(?:je suis )?interessee? (?:par|pour) (?:le |un )?(?:poste de |travail de )?(?:chauffeur )?livreur$/.test(request)
    || /^mo (?:interese|interesse) (?:pou |ar |avek )?(?:travay (?:kouma )?)?(?:livreur|rider|driver)$/.test(request)
}

/** Standard opening messages also appear on product ads. The caller must verify
 * the source of this specific message before using it for recruitment. */
export function recruitmentGreetingLanguage(text: string): 'en' | 'fr' | null {
  const message = sourceWords(text)
  if (isRecruitmentApplyPrompt(text)) return 'en'
  if (/^(?:(?:hello|hi) )?(?:can i (?:get|have) more (?:info(?:rmation)?|details)(?: (?:on )?this)?|i (?:m|am) interested)$/.test(message)) return 'en'
  if (/^(?:bonjour )?puis je en savoir plus a ce sujet$/.test(message)) return 'fr'
  return null
}

// Strong, affirmative evidence of the topic. "Rider", "work", "delivery",
// "au travail" and "kot mo travay" all occur in ordinary order messages.
const EMPLOYMENT = /\b(?:hiring|vacanc(?:y|ies)|recruit\w*|recrut\w*|postul\w*|postil\w*|employment|emplois?|l?interviews?|entretien d embauche|(?:mon|un|l) entretien|candidature|applicant|job application|driver position|(?:my|mo|mon|un|send|envoyer) (?:cv|resume)|looking for work)\b/
const RIDER_JOB = /\b(?:post(?:e)? (?:of |de |pou )?(?:delivery |chauffeur )?(?:driver|rider|chauffeur|livreur)|(?:join|joining) (?:the |our |your )?(?:made by moris )?delivery team|(?:looking for|need) (?:any |more )?(?:delivery )?(?:drivers|riders)|(?:become|work(?: part time| full time)? as|apply (?:for|as)) (?:a |an |the )?(?:delivery )?(?:rider|driver))\b/
const WORK_REQUEST = /\b(?:(?:rod|roder|cherche|recherche|bizin|ena) (?:enn? |1 |un |du |ene )?(?:travay|travail)|travay (?:kouma |comme )?(?:livreur|driver|rider)|(?:livreur|driver|rider) pou travay|zot pe rod (?:enn? )?(?:livreur|driver|rider))\b/
// A product ad can be the way someone contacts us about work. Customers
// also talk about *their* contractor collecting a parcel or using a product.
// Only accept a bare contractor title as part of an explicit application.
const CONTRACTOR = /\b(?:contractor|kontrakter|kontrakteur|contracteur|sous traitant)\b/
function contractorApplication(s: string) {
  if (!CONTRACTOR.test(s)) return false
  // Match the complete phrase so “interested in contractor tools” and
  // “not interested for contractor” cannot start a recruitment exchange.
  const request = s.replace(/^(?:hi|hello|bonjour|bonsoir|bonzur|bonzour|please) /, '')
    .replace(/ (?:please|pls|svp|merci|thanks|how to apply)$/, '')
  return /^(?:i am |i m )?interested (?:for|in|in becoming|in being) (?:a |your |the )?contractor$/.test(request)
    || /^(?:(?:i )?(?:need to|want to|would like to) |can i |how (?:do i|can i|to) )?apply (?:for|as) (?:a |your |the )?contractor$/.test(request)
    || /^(?:(?:i )?(?:want to|would like to)|can i) (?:be|become|work as|join as) (?:a |your )?contractor$/.test(request)
    || /^mo (?:anvi|oule|le|ti anvi|ti pou kontan) (?:vinn?|travay kouma) (?:enn? |zot )?(?:contractor|kontrakter|kontrakteur)$/.test(request)
    || /^(?:(?:je (?:veux|souhaite|voudrais)|j aimerais) (?:devenir|travailler comme)|(?:je suis )?interessee? (?:par|pour) le poste de) (?:votre |un )?(?:contracteur|sous traitant|contractor)$/.test(request)
}
const deliveryRole = /^(?:your |a |an |the )?(?:(?:delivery )?(?:driver|rider)|delivery contract(?:or|er)s?|contract(?:or|er)s? (?:for|in|to do) (?:the |your )?(?:delivery|deliveries))\b/
const applying = /\b(?:(?:want(?:ed)? to|like to|can i|could i|may i|how do i|i can|we can) (?:be|become|work (?:with you |for you )?as|join (?:you )?as)|apply (?:as|for)|interested in (?:being|becoming)|are you looking for|do you need|are you recruiting) /
function deliveryApplication(s: string) {
  if (contractorApplication(s)) return true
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
  return /^(?:(?:full|part) ?time (?:delivery )?(?:driver|rider|livreur)|(?:is it )?(?:full ?time or part ?time|part ?time or full ?time)(?: please| plz| pls)?)$/.test(s) ||
    EMPLOYMENT.test(topic) || RIDER_JOB.test(s) || WORK_REQUEST.test(s) || deliveryApplication(s) ||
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
  if (recentSales && isWorkApplicationQuestion(text)) return 'mixed'
  const job = employment(s) || isDirectRiderApplication(text)
  const orderText = job || recentJob || jobAd ? s.replace(MARCH_MODEL, ' ') : s
  const contractor = CONTRACTOR.test(s)
  const cancellation = /\b(?:cancel|anil\w*|annul\w*|kansel)\b/.test(s)
  const mixedContractor = contractor && s.split(/ (?:and |also |et |ek |(?=cancel |buy |where |please cancel ))/).some(contractorApplication)
  // Products and discounts also have an "apply" button. Even a registered
  // recruitment post must not turn these into an application.
  const productRequest = /\b(?:rider helmet|apply now for (?:a |the |my )?(?:discount|voucher|coupon)|(?:interested in|want|need) (?:a |the |one |two )?(?:fans?|wallets?|glue|tape))\b/.test(s)
  if (productRequest || ORDER.test(orderText) || /\bak\d{5,}\b/.test(orderText) || SHOPPING.test(s) ||
      /\bapply (?:now )?(?:it|this|(?:my |your |the )?(?:(?:nail free |super )?glue|tape|adhesive|product))\b/.test(s)) {
    return job || mixedContractor ? 'mixed' : 'other'
  }
  if (cancellation && mixedContractor) return 'mixed'
  if (contractor && /\b(?:not|don t|dont|no longer|pa|pas) (?:interested|apply|want|anvi|oule|vinn?|devenir|interessee?|postuler)\b/.test(s)) {
    return job || recentJob || jobAd ? 'mixed' : 'other'
  }
  if (job) return 'job'
  if (!recentJob && !jobAd) return 'other'
  if (recentSales || cancellation) return 'mixed'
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
  reading?: Reading | null
  facts?: IntakeFacts
  window?: Slot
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
const AVAILABILITY = /\b(?:full ?time|part ?time|partime|temps (?:plein|partiel)|plein temps|mi temps)\b/
const FILL_TIME = /\bfill ?time\b/
const CLARIFY = [
  'Did you mean you’re looking for full-time work?',
  'Vous cherchez bien un poste à plein temps ?',
  'Eski ou pe rod travay full-time?',
] as const
export function shortAffirmative(text: string) {
  return !text.includes('?') && /^(?:yes(?: please| that s right| that s correct| exactly| i do| correct| indeed)?|oui(?: c est ca| exactement)?|wi(?: wi| korek)?|that s right|exactly)$/.test(words(text))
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
const APPLY = /\b(?:(?:how|where) (?:to |do i |can i |should i )?apply|comment (?:faire pour )?postuler|kouma (?:mo )?(?:kapav )?(?:aplike|postile))\b/
const NEXT = /\b(?:what (?:are |is |s )?(?:the )?next(?: steps?)?|what happens (?:now|next)|la suite|prochaine etape|ki prosenn etap|ki pou arive apre)\b/
const UNVERIFIED = /\b(?:shifts?|hours?|horaires?|requirements?|conditions?|age|company|schedules?|routes?|zones?|weekends?|start|location|adresse|debut|experience|insurance|ki ler|ki zour|how long|when will|quand|brn|morality|moralite)\b/


/**
 * Bounded wording only. This function never books, sends, updates attendance,
 * hires or rejects. The caller must recheck ownership, channel and freshness.
 */
export function planRecruitmentReply(input: ReplyInput): Reply {
  const { text, settings, stage, slot, history, details, reading } = input
  if (settings.mode === 'paused') return hold('Recruitment replies are paused.')
  const s = words(text)
  if (!s || classifyRecruitment({ text, recentJob: true }) !== 'job') return hold('Check the message and any customer order separately.')
  if (!['new', 'waitlist', 'shortlisted'].includes(stage)) return hold('Review the existing application or appointment.')
  const collecting = stage === 'new' && settings.collect && settings.intake === 'open'
  if (reading?.intent==='staff') return hold('Review the applicant’s question with the team.')
  if (collecting && !input.acknowledged && input.lastReply==='Thanks for clarifying. Are you asking about applying for work as a delivery rider?' && shortAffirmative(text)) {
    return {draft:'Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?',reason:null,automatic:settings.mode==='automatic'}
  }
  const facts=input.facts??intakeFacts([
    ...history.map(text=>({role:'applicant' as const,text})),
    ...(input.lastReply?[{role:'team' as const,text:input.lastReply}]:[]),
    ...text.split('\n').map(text=>({role:'applicant' as const,text})),
  ])
  // A verified short answer is handled by routineReply when eligible.
  // Never fall through to a generic offer when the conversation is blocked.
  if (input.lastReply && intakeConfirmation(input.lastReply,text))
    return hold('Check the application and the latest question.')
  const apply = APPLY.test(s) || reading?.intent==='apply'
  const next = NEXT.test(s) || reading?.intent==='next'
  const question = apply || next
  const [first, ...rest] = text.split('\n')
  // “Yes how to apply” asks for guidance. Do not infer consent to a visit,
  // hiring, or a purchase from the leading “yes”.
  const asksToApply = /^(?:yes how (?:to|can i|do i) apply|oui comment postuler|wi kouma (?:mo )?(?:kapav )?(?:aplike|postile))$/.test(words(first))
    && (rest.length === 1 ? contractorApplication(words(rest[0])) : !rest.length && (!!input.lastReply || history.some(h => employment(words(h)))))
  const agreed = shortAffirmative(first) || (question && /^(?:yes|oui|wi)[,!.\s]+(?:how|where|what|comment|kouma)\b/i.test(first)) ||
    (reading?.affirmative===true && /^(?:yes|yep|yeah|oui|wi|correct|indeed|absolutely|exactement|korek)\b/.test(s))
  const confirmed = collecting && agreed && !UNCLEAR.test(s) && !AVAILABILITY.test(s) && askedFullTime(input.lastReply) &&
    history.some(h => FILL_TIME.test(words(h))) && (!text.includes('?') || question || PAY.test(s))
  const correction = askedFullTime(input.lastReply) && /^(?:no|non|nope) (?:part time|temps partiel|mi temps)$/.test(s)
  const latest=intakeFacts([
    ...(input.lastReply?[{role:'team' as const,text:input.lastReply}]:[]),
    ...text.split('\n').map(text=>({role:'applicant' as const,text})),
  ])
  const noVehicleAnswer = !!input.lastReply && /own vehicle|propre véhicule|prop veyikil/i.test(input.lastReply) &&
    (/^(?:no|no (?:vehicle|car|bike))$/.test(s) || !!latest.home) && latest.vehicle==='none' &&
    !/\b(?:not|but|cancel|order|interested|work|withdraw)\b/.test(s)
  const detailed = !!input.lastReply && !askedFullTime(input.lastReply) && !text.includes('?') &&
    !PAY.test(s) && !INTERVIEW.test(s) && (!UNCLEAR.test(s) || noVehicleAnswer) &&
    !!(latest.vehicle || latest.home || latest.licence==='valid' || latest.availability)
  const intakeAnswer = collecting && !PAY.test(s) && !INTERVIEW.test(s) && !text.includes('?') &&
    (history.some(h=>employment(words(h))) || !!input.lastReply) && (detailed ||
      (/^(?:yes i (?:have|own)|oui j ai|wi mo ena)\b/.test(s) && mentionsVehicle(s)) ||
      (!UNCLEAR.test(s) && /^(?:yes i have (?:a |my )?(?:valid )?(?:driving )?licen[cs]e|oui j ai (?:un |mon |le )?permis|wi mo ena (?:enn |mo )?permi|(?:yes|oui|wi) (?:full ?time|part ?time|fill ?time|temps plein|temps partiel|plein temps|mi temps))\b/.test(s)))
  if (STAFF.test(s) || OUTCOME.test(s) || APPOINTMENT.test(s) ||
      (!intakeAnswer && !confirmed && !correction && !asksToApply && /^(?:yes|ok|okay|oui|wi|no|non|merci|thanks|i confirm)\b/.test(s))) return hold('Staff should check this reply before taking action.')
  const deliveryApplicant = deliveryApplication(s)
  if (/\b(?:work as|apply as|as a|as an|accountant|cleaner|cashier|assistant|storekeeper)\b/.test(s) && !/\b(?:rider|driver|livreur|chauffeur)\b/.test(s) && !deliveryApplicant) return hold('Verify which position the applicant is asking about.')
  const language = reading ? ({en:'English',fr:'French',mfe:'Mauritian Kreol'} as const)[reading.language] :
    customerLanguage([text]) ?? (/\b(?:mo|zot|travay|saler|bonzur)\b/.test(s) ? 'Mauritian Kreol'
    : /\b(?:emploi|salaire|bonjour|entretien|postuler)\b/.test(s) ? 'French' : customerLanguage(history))
  const local = (en: string, fr: string, kr: string) => language === 'French' ? fr : language === 'Mauritian Kreol' ? kr : en
  const lang:Lang = language==='French'?'fr':language==='Mauritian Kreol'?'mfe':'en'
  const reply = (draft: string): Reply => ({ draft, reason: null, automatic: settings.mode === 'automatic' })
  const initial = isDirectRiderApplication(text) || ENQUIRY.test(s) || RIDER_JOB.test(s) || WORK_REQUEST.test(s) || deliveryApplicant || /^(?:part|full) ?time (?:delivery )?(?:driver|rider|livreur)$/.test(s) || reading?.intent==='interest' ||
    /^(?:(?:hi|hello|bonjour|bonzur) )?(?:i am |i m |mo |je suis )?(?:interested|interess?e?e?)(?: in (?:this|the post))?$/.test(s)
  if (INTERVIEW.test(s)) {
    // An offered time is never proof of acceptance or a reservation.
    if (!settings.invite || settings.intake !== 'open' || stage !== 'shortlisted' || !slot || slot.paused ||
        (!slot.end && !(slot.capacity > slot.booked)) || !(Date.parse(slot.start) > Date.now()) || !settings.location.trim() ||
        !/\b(?:when|what time|available slot|quand|quelle heure|kan|ki ler)\b/.test(s)) return hold('Check the invitation, time and available places.')
    const when = new Intl.DateTimeFormat(language === 'English' || !language ? 'en-GB' : 'fr-FR', {
      timeZone: 'Indian/Mauritius', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(slot.start))
    const place = settings.location.trim()
    if (slot.end) return reply(invitation(slot,place,lang).split('\n').slice(0,-1).join('\n')+' '+
      local('Please tell us if you can attend. Our team will confirm.', 'Merci de nous dire si vous êtes disponible. Notre équipe confirmera.', 'Dir nou si ou kapav vini. Nou lekip pou konfirme.'))
    return reply(local(
      'Would you be available for a rider interview on ' + when + ' at ' + place + '? The team will confirm the booking.',
      'Seriez-vous disponible pour un entretien de recrutement le ' + when + ' à ' + place + ' ? Notre équipe vous confirmera le rendez-vous.',
      'Eski ou disponib pou enn interview pou travay livreur le ' + when + ' kot ' + place + '? Nou lekip pou konfirm randevou-la.') + '\n' + interviewDocuments[lang])
  }
  if (settings.intake !== 'open' || stage === 'waitlist') {
    if (!initial || !settings.faq) return hold('Check the application status with staff.')
    if (settings.intake === 'closed') return reply(local('Rider recruitment is currently closed.', 'Le recrutement de livreurs est fermé pour le moment.', 'Rekritman pou travay livreur ferme pou lemoman.'))
    return reply(local('Rider recruitment is on a waiting list. Would you like the team to contact you when applications reopen?', 'Le recrutement de livreurs est sur liste d’attente. Souhaitez-vous être contacté à la réouverture ?', 'Pou travay livreur ena enn lalis datant. Eski ou anvi nou kontakte ou kan rekritman reouver?'))
  }
  if (isWorkApplicationQuestion(text)) {
    const draft=collecting && !details && !slot && jobQuestion({text,settings,facts,diary:[],reading,
      previous:input.lastReply??'',acknowledged:!!input.acknowledged})
    return draft ? reply(draft) : hold('Check the application and the latest question.')
  }
  if (UNVERIFIED.test(s) || (/\bwhere\b/.test(s) && !apply)) return hold('The team should verify this job detail.')
  if (PAY.test(s) || reading?.intent==='pay' || (VEHICLE.test(s) && /\b(?:how much|combien|komie|konbien)\b/.test(s))) {
    if (!settings.faq || !Number.isInteger(settings.rate) || settings.rate <= 0 || settings.rate > 9999 || /\b(?:rs|mur|same|meme|more|less|higher|lower|exception|south|north|sud|nord|\d+)\b/.test(s)) return hold('Ask staff to verify the pay terms.')
    const explicitlyWithout=/\b(?:no|without|(?:don t|do not|dont) (?:own|have)|sans|pas de|pena|san) (?:a |my own |my |mon |de |enn |mo prop |mo |own )?(?:car|bike|motorbike|motorcycle|van|vehicle|voiture|vehicule|veyikil|loto|moto|scooter)\b/.test(s)
    const answer=payAnswer(settings.rate,explicitlyWithout?'none':mentionsVehicle(s)?'own':facts.vehicle,lang)
    if (!answer) return hold('Ask staff to verify the pay terms.')
    const next=collecting&&!input.acknowledged&&input.lastReply?intakeQuestions(facts,lang)[0]:null
    return reply(answer+(next?' '+next:''))
  }
  if (question && !settings.faq) return hold('Application questions are with staff.')
  if (question && input.acknowledged && stage==='new') return reply(alreadyApplied[lang])
  const townAnswer = !!input.lastReply && /town or village|ville ou quel village|ki landrwa/.test(input.lastReply) &&
    !text.includes('?') && !!zoneForLocality(s)
  if (!collecting || (!initial && !question && !detailed && !townAnswer && !mentionsVehicle(s) && !LICENCE.test(s) && !AVAILABILITY.test(s) && !FILL_TIME.test(s) && !confirmed)) return hold('Check the application and the latest question.')
  if (input.acknowledged) return hold('Application already acknowledged. Check any additional details.')
  if (FILL_TIME.test(s)) {
    if (askedFullTime(input.lastReply) || text.includes('?') || UNCLEAR.test(s) || AVAILABILITY.test(s) ||
        (!input.lastReply && !history.some(h => employment(words(h))))) return hold('Check the applicant’s availability.')
    return reply(local(...CLARIFY))
  }
  if (facts.licence==='invalid') return hold('Check the applicant’s driving licence with them.')
  const availability=correction ? 'part' : confirmed ? 'full' : facts.availability
  const questions=intakeQuestions({...facts,availability},lang)
  if (!questions.length) {
    // A staff note, a location keyword or a question alone cannot qualify someone.
    if ((confirmed || correction || question || detailed || townAnswer || LICENCE.test(s) || AVAILABILITY.test(s) || mentionsVehicle(s)) &&
        (!text.includes('?') || question) && (correction || !UNCLEAR.test(s)) && availability) {
      return reply(applicationReceipt(availability==='part',lang,input.window,settings.location))
    }
    return hold('Application details received. Staff can review the next step.')
  }
  if (details && (mentionsVehicle(details) || mentionsHome(words(details)) || LICENCE.test(words(details))) &&
      !input.lastReply && !initial) return hold('Check the existing staff notes before requesting further details.')
  const prefix = question ? local('You can apply right here in this chat.', 'Vous pouvez postuler directement ici.', 'Ou kapav aplik direk isi dan chat.') :
    input.lastReply ? local('Thanks for the details.', 'Merci pour ces précisions.', 'Mersi pou sa bann detay-la.') :
    local('Thanks for getting in touch about rider recruitment.', 'Merci de nous avoir contactés pour le recrutement de livreurs.', 'Mersi pou ou lintere dan travay livreur.')
  // Ask at most one yes/no question at a time. A place or work preference
  // can be supplied in the same message without a second ambiguous "yes".
  const limit=question || (!facts.vehicle && !!facts.home && !facts.licence) ? 1 : 2
  return reply(prefix+' '+questions.slice(0,limit).join(' '))
}
