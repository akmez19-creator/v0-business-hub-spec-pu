import { pinCaution, VENUE, wordsOf } from '@/lib/pin-caution'
export { pinCaution } from '@/lib/pin-caution'
import { validDeliveryCoordinates } from '@/lib/delivery-address'
import { isOrderConfirmation } from '@/lib/inbox/confirmation-gate'
import type { CustomerLanguage } from '@/lib/inbox/customer-language'
import { ambiguousLocalityIn, matchAddress, workingHoursLocality } from '@/lib/inbox/locality-match'
import { currentEnquiry, isAdClickGreeting, type DatedTurn } from '@/lib/inbox/thread-subject'
import type { DraftMessage } from './draft-policy'

export type DeliveryPin = { lat: number; lng: number }
type Locality = { name: string }
type PinIssue = 'rejected' | 'landmark' | 'replacement' | 'conflict'
export type DeliveryPinEvidence = { pin: DeliveryPin | null; customerTexts: string[]; issue?: PinIssue }

/** A draft can start later after a fresh ad click, never before the server's
 * latest order, greeting or conversation gap. Missing cutoffs must not read
 * the entire history, which may contain a different delivery's pin. */
export function isCurrentPinCutoff(turns: readonly DatedTurn[], since: unknown): since is number {
  return typeof since === 'number' && Number.isSafeInteger(since) && since > 0 &&
    currentEnquiry(turns, null).turns.some(turn => turn.at === since)
}

// Only the stored native location shape, never a similar-looking text or a
// coordinate in the optional name/address, can supply an automatic pin.
const MAP_PIN_URL = /^Location shared: (?:(.+)\n)?https:\/\/maps\.google\.com\/\?q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/
const pinMessage = (message: DraftMessage) => message.direction === 'in' && message.type === 'location'
const MAP_REFERENCE = /\b(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/(?:kgs|maps)|maps\.(?:google\.[a-z.]+|apple\.com)|google\.[a-z.]+\/maps|waze\.com|openstreetmap\.org|maps\.me|share\.google|wego\.here\.com|geo:)|-\d{1,2}\.\d{3,}(?:\s*,\s*|%2c)\d{1,3}\.\d{3,}/i

// A clear statement can distinguish a chosen meeting spot from a nearby
// landmark. A bare yes, a town, or a staff statement cannot do that.
function exactDeliverySpot(text: string) {
  const words = wordsOf(text)
  if (text.includes('?') || /\b(?:not|never|don t|dont|maybe|if|will|later|pas|pa|peut etre)\b/.test(words)) return false
  return /^(?:(?:yes|ok|please|oui|wi|svp) )*(?:(?:this|that|it) (?:is|s) (?:my |the )?(?:exact|correct) (?:delivery |drop off )?(?:location|spot|address|pin|point)|deliver (?:right |exactly )?(?:here|there|at (?:this|the) pin)|(?:the )?(?:pin|location) is (?:exact|correct)|livre[rz]? (?:ici|la bas)|c est (?:ma |la )?position exacte|livre kot sa pin la)(?: please| thanks| thank you| svp)?$/.test(words)
}

export function currentDeliveryPin(messages: readonly (DraftMessage & { at?: number })[]): DeliveryPinEvidence | null {
  let latest: DeliveryPin | null | undefined
  let issue: PinIssue | undefined
  let confirmed = false
  let before: 'rejected' | 'landmark' | null = null
  let mapAt: number | undefined
  let customerTexts: string[] = []
  for (const message of messages) {
    const text = typeof message.body === 'string' ? message.body.trim() : ''
    if ((message.direction === 'out' && isOrderConfirmation(text)) || (message.direction === 'in' && isAdClickGreeting(text))) {
      latest = undefined
      issue = undefined
      before = null
      mapAt = undefined
      confirmed = false
      customerTexts = []
    } else if (pinMessage(message)) {
      const match = message.media_id ? null : MAP_PIN_URL.exec(text)
      const lat = Number(match?.[2]), lng = Number(match?.[3])
      const pin = validDeliveryCoordinates(lat, lng) ? { lat, lng } : null
      const changed = latest && (latest.lat !== lat || latest.lng !== lng)
      const simultaneous = mapAt !== undefined && message.at === mapAt
      const label = match?.[1] ?? ''
      const caution = pinCaution(label) ?? (VENUE.test(wordsOf(label)) || MAP_REFERENCE.test(label) ? 'landmark' : null)
      if (issue === 'conflict' || (changed && confirmed) || (simultaneous && (changed || !latest))) {
        issue = 'conflict'
      } else if (!latest || changed || issue === 'replacement') {
        issue = before ?? caution ?? undefined
        confirmed = false
      } else if (!issue && !confirmed && caution) {
        issue = caution
      }
      latest = pin
      mapAt = message.at
      before = null
    } else if (message.direction === 'in' && message.type === 'text' && !message.media_id && text) {
      const pasted = MAP_REFERENCE.test(text)
      const words = text.replace(/https?:\/\/\S+/gi, '').trim()
      // A town embedded in a pasted URL is not independent locality evidence.
      if (words && !pasted) customerTexts.push(words)
      const caution = pinCaution(words)
      if (pasted) {
        // A link can supersede prior evidence, but cannot become evidence.
        if (latest !== undefined) issue = confirmed ? 'conflict' : 'replacement'
        mapAt = message.at
        before = null
      } else if (latest === undefined) {
        before = caution ?? before
      } else if (latest && (!issue || issue === 'landmark')) {
        if (caution) issue = caution
        else if (exactDeliverySpot(words)) {
          issue = undefined
          confirmed = true
        }
      }
    }
  }
  if (latest === undefined) return null
  return issue ? { pin: null, customerTexts, issue } : { pin: latest, customerTexts }
}

export function withoutPinMetadata(message: DraftMessage): DraftMessage {
  return pinMessage(message) && typeof message.body === 'string' && message.body.trim()
    ? { ...message, body: '[delivery map pin shared]' }
    : message
}

const localityName = (row: Locality) => row.name

export function nameGivenWithPin(evidence: DeliveryPinEvidence, localities: readonly Locality[]): string | null {
  for (let i = evidence.customerTexts.length - 1; i >= 0; i--) {
    const text = evidence.customerTexts[i].slice(0, 400)
    const hoursPlace = workingHoursLocality(text, localities.map(localityName))
    if (hoursPlace) return hoursPlace
    const deliveryTarget = text.match(/\b(?:deliver(?:y|ed)?\s+(?:to|at|in)|livr(?:er|ez|aison|e)?\s+(?:[aà]|dans|kot)|(?:amenn|depoz)\s+(?:dan|kot))\s+([^.!?]+)/i)?.[1]
    const address = deliveryTarget ?? text
    const alternatives = address.split(/\s+(?:or|ou)\s+/i)
    if (alternatives.length > 1) {
      const named = alternatives.map((option) => matchAddress(option, localities, localityName, { fuzzy: false })?.row.name).filter(Boolean)
      if (new Set(named).size > 1) return null
    }
    const match = matchAddress(address, localities, localityName, { fuzzy: false })
    if (match) return match.row.name
    if (ambiguousLocalityIn(address, localities, localityName)) return null
  }
  return null
}

// A locality point is a rough cross-check, not a boundary or a routing decision.
export const PIN_REVIEW_DISTANCE_KM = 4

function distanceKm(a: DeliveryPin, b: DeliveryPin): number {
  const rad = Math.PI / 180
  const h = Math.sin((a.lat - b.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((a.lng - b.lng) * rad / 2) ** 2
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export type PinReview = { state: 'review'; detail: string }
export type PinCheck = { state: 'needs_locality' } | PinReview | { state: 'ready'; locality: string; pin: DeliveryPin }

export function checkDeliveryPin(evidence: DeliveryPinEvidence, locality: string | null, reference: DeliveryPin | null): PinCheck {
  if (evidence.issue) {
    const reason = {
      landmark: 'This may be a landmark rather than the delivery point.',
      rejected: 'The customer questioned or rejected the location.',
      replacement: 'A later map link may replace the WhatsApp pin.',
      conflict: 'There is more than one possible delivery point.',
    }[evidence.issue]
    return { state: 'review', detail: reason + ' Verify the exact delivery spot before booking.' }
  }
  if (!evidence.pin || !validDeliveryCoordinates(evidence.pin.lat, evidence.pin.lng)) return { state: 'review', detail: 'The WhatsApp pin could not be read. Check the delivery area and ask the customer for a fresh pin before booking.' }
  if (!locality) return { state: 'needs_locality' }
  if (!reference || !validDeliveryCoordinates(reference.lat, reference.lng)) {
    return { state: 'review', detail: `There is no reference point for ${locality}. Verify the delivery area and WhatsApp pin with the customer before booking.` }
  }
  if (distanceKm(evidence.pin, reference) > PIN_REVIEW_DISTANCE_KM) {
    return { state: 'review', detail: `The WhatsApp pin looks far from ${locality}. Verify which area to deliver to and whether the pin is correct before booking.` }
  }
  return { state: 'ready', locality, pin: evidence.pin }
}

export function askForPinLocality(language: CustomerLanguage | null): string {
  if (language === 'Mauritian Kreol') return 'Nou finn gagn ou pin. Dan ki vilaz ouswa ki kartie nou bizin livre, ek ki landrwa fasil pou rekonet ena pre ar ou?'
  if (language === 'French') return 'Nous avons reçu votre position. Dans quel village ou quartier devons-nous livrer, et quel repère se trouve à proximité ?'
  return 'We received your pin. Which village or neighbourhood should we deliver to, and is there a nearby landmark?'
}

export function askForPinClarification(language: CustomerLanguage | null): string {
  if (language === 'Mauritian Kreol') return 'Dan ki vilaz ouswa kartie ou anvi gagn livrezon? Si posib, avoy nou enn nouvo pin WhatsApp depi landrwa exak pou livrezon.'
  if (language === 'French') return 'Dans quel village ou quartier souhaitez-vous la livraison ? Si possible, envoyez-nous une nouvelle position WhatsApp depuis le lieu exact de livraison.'
  return 'Which village or neighbourhood is the delivery for? If possible, please share a fresh WhatsApp location from the exact delivery spot.'
}
