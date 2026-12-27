import { licenceAnswer as pairedAnswer } from './licence-answer'
import { zoneForLocality } from '../ads-region-zones'
import { isWorkApplicationQuestion } from './work-pattern'

export type IntakeFacts = {
  vehicle: 'own' | 'none' | null
  home: string | null
  licence: 'valid' | 'invalid' | null
  availability: 'full' | 'part' | null
}
type Message = { role: 'applicant' | 'team'; text: string }
export const roseHillPrompt='Just to check, do you mean Rose Hill as your home town?'
export function confirmsRoseHill(place:string, prompt:string, answer:string) {
  return prompt===roseHillPrompt && /^r ?hill[.!]*$/i.test(place.trim()) && /^yes[.!]*$/i.test(answer.trim())
}
const words = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\bw[iy]+\b/g, 'wi')

// Only exact localities and established spellings. Never use a partial GPS search.
function town(name: string) {
  if (/^mare d ?albert$/.test(name)) return "Mare d'Albert"
  if (name === 'mon desir vacoas') return 'Mon Desir Vacoas'
  if (name === 'rosehill') return 'Rose Hill'
  if (name === 'quatre borne') return 'Quatre Bornes'
  if (name === 'bbassin' || name === 'b bassin') return 'Beau Bassin'
  if (name === 'lallmatie') return 'Lalmatie'
  if (/^l ?escalier$/.test(name)) return "L'Escalier"
  if (/^trou d ?eau douce(?: flacq)?$/.test(name)) return "Trou D'Eau Douce"
  if (name === 'bon accueil flacq') return 'Bon Accueil'
  if (name === 'souillac south') return 'Souillac'
  if (/^(?:st|saint) julien d ?hotman$/.test(name)) return "Saint Julien d'Hotman"
  if (!zoneForLocality(name) || /^(?:fuel|modern)$/.test(name)) return null
  return name.replace(/\b[a-z]/g, c => c.toUpperCase())
}
const HOME = /\b(?:i (?:live|stay|reside) (?:in|at)|i (?:am|m) (?:from|based in)|my home is in|j habite|je vis|je suis de|mo (?:ress?|rest|reste)) (?:a |dan |kot )?/
function homeAnswer(s: string, asked: boolean, allowTown: boolean) {
  const locations = new Set<string>()
  for (const place of s.split(HOME).slice(1)) {
    const rest = place.trim().split(' ')
    for (let n = Math.min(6, rest.length); n > 0; n--) {
      const placeName = town(rest.slice(0, n).join(' '))
      if (!placeName) continue
      if (/^(?:or|ou|ouswa|maybe)$/.test(rest[n])) return null
      if (rest[n] === 'and' && town(rest.slice(n + 1).join(' '))) return null
      locations.add(placeName)
      break
    }
  }
  if (locations.size) return locations.size === 1 ? [...locations][0] : null
  if (!allowTown) return null
  const name = asked ? s.replace(/^(?:yes|oui|wi) /, '').replace(/^(?:in|at|from|a|dan|kot) /, '')
    .split(/ yes i have (?:a )?(?:valid )?(?:driving )?licen[cs]e\b/)[0] : s
  return town(asked ? name.replace(/ m reste mw$/, '').replace(/ (yes|oui|wi)$/, '') : name)
}

// Only the team's own questions can give a short answer meaning. Unrecognised
// prompts, including invitation, interview and hiring questions, break context.
type Question = 'vehicle' | 'home' | 'licence' | 'availability' | 'clarifyFull'
function questions(text: string): Question[] {
  // The area clarification contrasts home with work, then asks for a town.
  // It never asks for vehicle or licence confirmation.
  if (/\b(?:if you live there which town or village are you from|if it s for work which town or village do you live in|si vous y habitez dans quelle ville ou quel village|si c est pour le travail dans quelle ville ou quel village habitez vous|si ou res laba dan ki landrwa exakteman|si se pou travay dan ki landrwa ou reste)$/.test(words(text))) return ['home']
  const prompts: Question[] = []
  for (const part of text.split('?').slice(0, -1)) {
    const q = words(part)
    if (/(?:do you have your own vehicle|avez vous votre propre vehicule|eski ou ena ou prop veyikil)$/.test(q)) prompts.push('vehicle')
    else if (/(?:which town or village do you live in|dans quelle ville ou quel village habitez vous|dan ki landrwa ou reste)$/.test(q)) prompts.push('home')
    else if (/(?:do you have a (?:valid )?(?:driving )?licen[cs]e|avez vous un permis de conduire valide|eski ou ena enn permi kondir valid)$/.test(q)) prompts.push('licence')
    else if (/(?:full time or part time work|plein temps ou a temps partiel|full time ouswa part time)$/.test(q)) prompts.push('availability')
    else if (/(?:did you mean you re looking for full time work|vous cherchez bien un poste a plein temps|eski ou pe rod travay full time)$/.test(q)) prompts.push('clarifyFull')
    else return []
  }
  return prompts
}

// The question must be the complete sent message. A matching fragment of
// a staff conversation, product enquiry or interview is never sufficient.
const manualVehicle=new Set([
  'Thanks for sending your details. Do you have your own vehicle for deliveries?',
  'Thanks for sending your application. Do you have your own vehicle for deliveries?',
  'Thanks for sharing your application. Would you be using your own vehicle for deliveries?',
])
const manualLicence=new Set([
  'Thanks for sending your details. Is your driving licence currently valid?',
  'Thanks for sharing your application details. Is your driving licence currently valid?',
])
const sharedLicence='Thanks for sharing your vehicle and availability. Do you have a valid driving licence?'
const formPrefix='Thanks for sending your rider application details. '
const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'

export function isFormQuestion(text:string) {
  return manualVehicle.has(text) || manualLicence.has(text) || text===sharedLicence || text.startsWith(formPrefix)
}

export function intakeConfirmation(previous:string, text:string) {
  if (/[\r\n]/.test(text)) return null
  const answer=text.trim().normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[.!]+$/,'').trim()
  // Scope informal motorcycle spellings to our own vehicle question.
  // Keep the locality only if the entire home answer matches the directory.
  const vehiclePrompt=previous===opening || previous==='Thanks for the details. Do you have your own vehicle?' ||
    manualVehicle.has(previous) || previous===formPrefix+'Do you have your own vehicle?'
  if (vehiclePrompt && !/[?？]/u.test(answer)) {
    const motorcycle=/^(?:(?:yes|oui|wi) )?(?:(?:i (?:have|own)|mo ena|j ai) )?(?:(?:a|my|my own|own|une?|enn?) )?(?:moto|motocycle|motorcycle|motorbike|motor cycle|motor bike)(?: (?:i live in|i live at|i am from|i m from|j habite a|mo reste) (.+))?$/.exec(words(answer))
    if (motorcycle && !motorcycle[1]) return {vehicle:'own' as const}
    if (motorcycle?.[1]) {
      const home=town(motorcycle[1])
      if (home) return {vehicle:'own' as const,home}
    }
  }
  // A frustrated repeat still answers exactly one question. Never treat
  // these words alone as a vehicle, licence or interview confirmation.
  if (/^yes,? (?:i (?:already )?told (?:you|u)|told (?:you|u)|for the (?:third|3rd) time)$/.test(answer)) {
    if (previous==='Thanks for the details. Do you have your own vehicle?') return {vehicle:'own' as const}
    if (previous==='Thanks for the details. Do you have a valid driving licence?') return {licence:'valid' as const}
  }
  const affirmative=/^yes(?:,? i (?:do|have|do have|have one))?$/.test(answer)
  if ((manualVehicle.has(previous) || previous===formPrefix+'Do you have your own vehicle?') && affirmative)
    return {vehicle:'own' as const}
  if ((manualLicence.has(previous) || previous===sharedLicence || previous===formPrefix+'Do you have a valid driving licence?') &&
      (affirmative || /^yes,? more than [1-9]\d? ?(?:yrs?|years?)$/.test(answer))) return {licence:'valid' as const}
  if ((previous==='Thanks for the details. Do you have your own vehicle?' || manualVehicle.has(previous) ||
       previous===formPrefix+'Do you have your own vehicle?') &&
      /^yes,? a (?:motorcycle|motorbike|car|bike|scooter|van)$/.test(answer)) return {vehicle:'own' as const}
  // Only our paired prompt gives the "yes" its vehicle meaning. Match
  // the entire residence as supplied. Preserve both parts of a known
  // suburb and town, without treating arbitrary pairs as a single place.
  if ((previous===opening ||
       previous==='Merci de nous avoir contactés pour le recrutement de livreurs. Avez-vous votre propre véhicule ? Dans quelle ville ou quel village habitez-vous ?') &&
      /^[a-z ’',.-]+$/.test(answer)) {
    const s=words(answer)
    const french=/^a (.+) oui j ?ai (?:un|une) (?:suv|vehicule|voiture|moto)$/.exec(s)
    const village=/^yes and village (.+)$/.exec(s)
    // On mobile a lowercase L can stand in for I. Require a complete
    // present-tense residence after the paired English prompt.
    const residence=previous===opening ? /^yes [il] am living in (.+)$/.exec(s) : null
    const place=french?.[1] ?? village?.[1] ?? residence?.[1]
    const home=s==='yes camp levieux rose hill' ? 'Camp Levieux Rose Hill' : place && town(place)
    if (home) return {vehicle:'own' as const,home}
  }
  if (previous===opening) {
    const regional=/^yes,? own vehicle (?:i )?live in the (south|west|east) ([a-z '.-]+)$/.exec(answer)
    if (regional) {
      const home=town(words(regional[2]))
      const zone=home && zoneForLocality(home)
      if (home && zone?.split(' - ')[0]===regional[1].toUpperCase()) return {vehicle:'own' as const,home}
    }
  }
  return null
}

export function isIntakePrompt(text:string) {
  return manualVehicle.has(text) || manualLicence.has(text) || questions(text).length>0
}

// Ask for a precise village only after an actual home question. Don't
// interpret a work area, a district alone or a choice of towns as an address.
export function needsHomeClarification(text: string, previous: string) {
  if (!questions(previous).includes('home')) return false
  const s = words(text)
  if (/^(?:north|south|east|west|nord|sud|est|ouest|grand port|plaines wilhems|savanne)$/.test(s)) return true
  // Being in a town now does not establish residence.
  const current = /^(?:i am|i m|im) in (.+)$/.exec(s)
  if (current && town(current[1])) return true
  const places = s.replace(/^i (?:live|stay|reside) (?:in|at) /, '').split(/ (?:or|ou|ouswa|and|et|ek) /)
  return places.length === 2 && places.every(name => !!town(name))
}

// "Leave at" can mean a departure time. Only interpret this spelling
// inside the paired vehicle/home answer, with one exact town and no extras.
function promptedHome(text:string, pending:Question[]) {
  if (!pending.includes('home') || !/^[\p{L}0-9 ’',.!-]+$/u.test(text)) return null
  const s=words(text)
  const repeated=/^(?:[2-9] times )?i told you am from (.+)$/.exec(s)
  const combined=pending.includes('vehicle') && /^yes i have my own (?:car|vehicle) and i leave at (.+)$/.exec(s)
  const place=repeated?.[1] ?? (combined && combined[1])
  if (!place || /\d/.test(place)) return null
  return town(place) ?? (place.endsWith(' village') ? town(place.slice(0,-8)) : null)
}

// Short answers can run together in one bubble, in either order. Only accept
// the entire answer, including an exact place when the applicant supplies one.
function shortVehicleAnswer(s: string, pending: Question[]) {
  if (!pending.includes('vehicle')) return null
  if (pending.includes('home')) {
    // Keep informal spelling and vehicle lists local to this paired prompt.
    const explicit = /^yes (?:i|l) (?:do have|have|ve) my own (?:transport|vehicles? car and moto|vehicle|car|van|motorcycle|bike|scooter)(?: (?:i am from|[il] live (?:at|in)))? (.+)$/.exec(s)
    const place = explicit && town(explicit[1])
    if (place) return {vehicle:'own' as const,home:place}
  }
  const combined = /^yes (?:a |an )?(?:car|van|scooter|motorbike|motorcycle) am from (.+)$/.exec(s)
  if (combined && pending.includes('home')) {
    const place=town(combined[1])
    if (place) return {vehicle:'own' as const,home:place}
  }
  const compact = /^(no vehicle|yes (?:own |private )?(?:car|van|vehicle|scooter|motorcycle|motorbike|bike))(?: (.+))?$/.exec(s)
  const vehicle: 'own' | 'none' = compact?.[1] === 'no vehicle' ? 'none' : 'own'
  if (compact && !compact[2]) return { vehicle, home: null }
  if (!pending.includes('home')) return null
  const place = compact?.[2] ?? /^yes i do i (?:am|m) from (.+)$/.exec(s)?.[1] ?? /^(.+) (?:yes|oui|wi)$/.exec(s)?.[1]
  const home = place && town(place.replace(/^(?:and i am in|in) /,'').replace(/ the north side$/,''))
  return home ? { vehicle, home } : null
}

const VEHICLE = /\b(?:car|van|motorcycle|motorbike|bike|scooter|vehicle|voiture|moto|vehicule|loto|veyikil|(?:nissan )?march ak ?12|ak ?12 (?:nissan )?march|nissan march)\b(?! (?:driving |driver s )?(?:licen[cs]e|permit|insurance|registration|loan|keys?|rental))/g
const LICENCE = /\b(?:(?:driving|car|motorcycle|driver s) )?(?:licen[cs]e|permis?|driving permit)\b/
const OWN = /\b(?:i (?:now )?(?:have|own|ve got|ve|got)|j ai|je possede|mo ena) (?:an? |my |ma |mon |un |une |mo |enn? )?(?:own |personal |prop |propre )?$/
const NONE = /\b(?:no|without|(?:do not|don t|dont|no longer) (?:own|have)|sans|pas de|pena|pa ena) (?:an? |my |ma |mon |un |une |mo |enn? )?(?:own |valid |prop |propre )?$/
const INVALID = /\b(?:expired|invalid|not valid|no longer valid|suspended|provisional|learner|expiree?|pa valid|pas valide|perimee?)\b/
const YES = /^(?:yes|oui|wi)(?: i do| i have one)?$/
const SINCE = /^(?:yes|oui|wi) (?:since|depuis) ((?:19|20)\d\d)$/
const NO = /^(?:no|non|pena|no i do not|no i don t)$/
const CORRECTION = /^(?:actually|sorry|correction|i meant|in fact|now|i now|en fait|aster)\b/
const UNCERTAIN = /\b(?:if|maybe|perhaps|si mo|si j|not sure|unsure|do i need|do you|my friend|my brother|my husband|my wife)\b/
const IDENTIFIER = /\b(?:passport|nic|national id|id card|(?:licen[cs]e|permis?|id) (?:no|number|numero|\d+))\b/

// Only use this with a verified licence prompt. Match the whole answer so
// a question, condition, second request or third-party licence cannot qualify.
export function isPositiveLicenceAnswer(text:string) {
  return /^[a-z ,.!-]+$/i.test(text) &&
    /^(?:(?:yes )?(?:i (?:do )?have )?(?:a )?valide? (?:driving )?licen[cs]e|yes i (?:do )?hold a valid one)$/.test(words(text))
}

function vehicleAnswer(s: string, asked: boolean) {
  let own = false, none = false
  for (const v of s.matchAll(VEHICLE)) {
    const before = s.slice(0, v.index)
    if (NONE.test(before)) none = true
    else if (OWN.test(before) || /^(?:my own |.* and my own )$/.test(before) || (asked && s === v[0])) own = true
  }
  if (own && none) return null
  return own ? 'own' : none ? 'none' : undefined
}

// Keep a statement next to a question (e.g. "Are you hiring? I've my own
// vehicle."). The question itself cannot provide an answer or imply consent.
function statements(text: string) {
  return text.split(/(?<=[?.!])|\n/).filter(p => !p.includes('?'))
    .map(p => words(p.replace(/(^|,)\s*lives? (in|at) /gi, '$1 I live $2 ')))
    .filter(s => s && !UNCERTAIN.test(s) && !IDENTIFIER.test(s) && !/^(?:can i|could i|will i|is it|are you|eski|est ce que)\b/.test(s))
    .map(s => s.replace(/\bihave\b/g, 'i have').replace(/\bim from\b/g, 'i am from')
      .replace(/\bmotocycle\b/g, 'motorcycle')
      .replace(/\bdeiving licen/g, 'driving licen').replace(/\bpartime\b/g, 'part time')
      .replace(/^(?:yes )?(?:do )?(have|got) /, 'i $1 ')
      .replace(/^yes own private car\b/, 'yes i own a car').replace(/\bcar lives at /, 'car i live at ')
      .replace(/\bi have both (?:a |an )/, 'i have a '))
    .join(' ')
}

/** Read only a chronological recruitment exchange. No staff notes, order
 * information, booking consent or hiring decisions belong in these facts. */
export function intakeFacts(messages: readonly Message[], seed?: IntakeFacts): IntakeFacts {
  const facts: IntakeFacts = seed ? {...seed} : { vehicle: null, home: null, licence: null, availability: null }
  let pending: Question[] = []
  let lastPrompt=''
  let allowTown = true
  for (const [index,{ role, text }] of messages.entries()) {
    if (role === 'team') {
      lastPrompt=text
      pending = questions(text)
      allowTown = pending.includes('home')
      continue
    }
    // An enquiry about accepting applications is not a choice of work
    // pattern, even when the applicant leaves off the question mark.
    if (isWorkApplicationQuestion(text)) {
      lastPrompt=''
      pending=[]
      allowTown=false
      continue
    }
    const paired=pairedAnswer(lastPrompt,text)
    // Keep the licence separate from the two possible work patterns. The
    // word "both" can refer to licence classes rather than availability.
    if (paired==='full' || paired==='part' || paired==='question') {
      if (facts.licence!=='invalid') facts.licence='valid'
      if (paired!=='question') facts.availability=facts.availability && facts.availability!==paired ? null : paired
      lastPrompt=''
      pending=[]
      allowTown=false
      continue
    }
    // Keep a confirmed home for later questions. The abbreviation alone
    // and a yes to any other prompt supply no locality.
    const source=messages[index-2]
    const confirmation:Partial<IntakeFacts>|null=source?.role==='applicant' && confirmsRoseHill(source.text,lastPrompt,text)
      ? {home:'Rose Hill'} : intakeConfirmation(lastPrompt,text)
    lastPrompt=''
    if (confirmation) {
      if (confirmation.vehicle) facts.vehicle=facts.vehicle==='none' ? null : 'own'
      if (confirmation.home) facts.home=facts.home && facts.home!==confirmation.home ? null : confirmation.home
      if (confirmation.licence) facts.licence=facts.licence==='invalid' ? 'invalid' : 'valid'
      pending=[]
      allowTown=false
      continue
    }
    const s = statements(text)
    if (!s || /^\d+$/.test(s)) {
      pending = []
      continue
    }
    const corrected = CORRECTION.test(s)
    const answer = corrected ? s.replace(CORRECTION, '').trim() : s
    const confirmsVehicle = pending.length===1 && pending[0]==='vehicle' &&
      /^yes i (?:do )?have$/.test(words(text)) && !text.includes('?')
    const compact = shortVehicleAnswer(answer, pending)
    const home = compact?.home ?? promptedHome(text,pending) ?? homeAnswer(answer, pending.includes('home'), allowTown || corrected)
    const vehicle = confirmsVehicle ? 'own' : compact?.vehicle ?? vehicleAnswer(s, pending.includes('vehicle'))
    const licence = LICENCE.exec(s)
    const full = /\b(?:full ?time|temps plein|plein temps)\b/.test(s)
    const part = /\b(?:part ?time|temps partiel|mi temps)\b/.test(s)
    const given = new Set<Question>()
    if (home) {
      facts.home = !facts.home || corrected || facts.home === home ? home : null
      given.add('home')
    }
    if (vehicle !== undefined) {
      facts.vehicle = facts.vehicle === 'none' && vehicle === 'own' && !corrected ? null : vehicle
      given.add('vehicle')
    }
    // “Yes I have” answers the licence question when the only other
    // prompt asks for a work preference. A plain “yes” remains ambiguous.
    const licenceAnswer = /^yes i (?:do since ((?:19|20)\d\d)|(?:do )?have)$/.exec(words(text))
    const hasLicence = licenceAnswer && !text.includes('?') && (!licenceAnswer[1] || Number(licenceAnswer[1]) <= new Date().getFullYear()) &&
      pending.every(q => q==='licence'||q==='availability')
    const workAndLicence = pending.includes('availability') && /^[a-z ,.!-]+$/i.test(text) &&
      (/^i can work (?:full|part) ?time and yes i (?:do )?have a valide? (?:driving )?licen[cs]e(?: thanks| thank you| thank your q)?$/.test(words(text)) ||
       (pending.length===2 && /^yes i have the valid (?:driving )?licen[cs]e yes (?:full|part) ?time$/.test(words(text))))
    if (pending.includes('licence') && (isPositiveLicenceAnswer(text) || workAndLicence)) {
      if (facts.licence !== 'invalid') facts.licence='valid'
      given.add('licence')
    } else if (pending.includes('licence') && (hasLicence || (pending.length===1 && s==='yes private car') || /^yes (?:it (?:is|s) valid|licen[cs]e for (?:motorcycle|car|bus)(?: (?:private car|and bus|and motorcycle)){0,2})$/.test(s))) {
      facts.licence = facts.licence === 'invalid' ? null : 'valid'
      given.add('licence')
    } else if (licence) {
      const before = s.slice(0, licence.index)
      if (NONE.test(before) || INVALID.test(s)) { facts.licence = 'invalid'; given.add('licence') }
      else if (OWN.test(before.replace(/valid $/, '')) || /^valid $/.test(before) ||
          (vehicle === 'own' && /\b(?:and|et|ek) (?:a |my |un |mon |mo )?(?:valid )?$/.test(before)) ||
          /\b(?:my (?:driving )?licen[cs]e is valid|mon permis est valide|mo permi valid)\b/.test(s)) {
        facts.licence = facts.licence === 'invalid' && !corrected ? null : 'valid'
        given.add('licence')
      }
    }
    if (full || part) {
      const preference = full === part || /\b(?:not|no longer|pas|pa|either|both|currently working|i work|i don t want|full or part|full part)\b/.test(s)
        ? null : full ? 'full' : 'part'
      facts.availability = !facts.availability || corrected || facts.availability === preference ? preference : null
      given.add('availability')
    }
    const left = pending.filter(q => !given.has(q))
    // A paired vehicle/home prompt has one yes/no question only once the
    // town was actually supplied. Never consume a plain yes for two fields.
    const withTown = given.has('home') && ((/^(?:yes|oui|wi) /.test(s) && town(s.replace(/^(?:yes|oui|wi) (?:in |at |a |dan )?/, ''))) ||
      (/ (?:yes|oui|wi)$/.test(s) && town(s.replace(/ (?:yes|oui|wi)$/,''))))
    const withTime = given.has('availability') && /^(?:yes|oui|wi) (?:full ?time|part ?time|temps plein|plein temps|temps partiel|mi temps)$/.test(s)
    const since = SINCE.exec(s)
    const licenceSince = since && Number(since[1]) <= new Date().getFullYear() && left[0] === 'licence'
    if (left.length === 1 && (withTown || withTime || licenceSince || YES.test(s) || NO.test(s))) {
      const no = NO.test(s)
      if (left[0] === 'vehicle') facts.vehicle = no ? 'none' : 'own'
      if (left[0] === 'licence') facts.licence = no ? 'invalid' : 'valid'
      if (left[0] === 'clarifyFull' && !no && !withTown && /^(?:yes|oui|wi)$/.test(s)) facts.availability = 'full'
      pending = []
    } else pending = given.size ? left : []
    allowTown = pending.includes('home') || (allowTown && !home)
  }
  return facts
}
