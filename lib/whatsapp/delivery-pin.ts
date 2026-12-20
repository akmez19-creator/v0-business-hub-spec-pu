import { validDeliveryCoordinates } from '@/lib/delivery-address'
import { isOrderConfirmation } from '@/lib/inbox/confirmation-gate'
import type { CustomerLanguage } from '@/lib/inbox/customer-language'
import { ambiguousLocalityIn, matchAddress, workingHoursLocality } from '@/lib/inbox/locality-match'
import { currentEnquiry, isAdClickGreeting, type DatedTurn } from '@/lib/inbox/thread-subject'
import type { DraftMessage } from './draft-policy'

export type DeliveryPin = { lat: number; lng: number }
type Locality = { name: string }
export type DeliveryPinEvidence = { pin: DeliveryPin | null; customerTexts: string[] }

/** A draft can start later after a fresh ad click, never before the server's
 * latest order, greeting or conversation gap. Missing cutoffs must not read
 * the entire history, which may contain a different delivery's pin. */
export function isCurrentPinCutoff(turns: readonly DatedTurn[], since: unknown): since is number {
  return typeof since === 'number' && Number.isSafeInteger(since) && since > 0 &&
    currentEnquiry(turns, null).turns.some(turn => turn.at === since)
}

const MAP_PIN_URL = /https:\/\/maps\.google\.com\/\?q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/
const pinMessage = (message: DraftMessage) => message.direction === 'in' && message.type === 'location'

export function currentDeliveryPin(messages: readonly DraftMessage[]): DeliveryPinEvidence | null {
  let latest: { pin: DeliveryPin | null } | null = null
  let customerTexts: string[] = []
  for (const message of messages) {
    const text = typeof message.body === 'string' ? message.body.trim() : ''
    if ((message.direction === 'out' && isOrderConfirmation(text)) || (message.direction === 'in' && isAdClickGreeting(text))) {
      latest = null
      customerTexts = []
    } else if (pinMessage(message)) {
      const coordinatePair = text.startsWith('Location shared: ') ? text.match(MAP_PIN_URL) : null
      const lat = Number(coordinatePair?.[1]), lng = Number(coordinatePair?.[2])
      latest = { pin: validDeliveryCoordinates(lat, lng) ? { lat, lng } : null }
    } else if (message.direction === 'in' && message.type === 'text' && !message.media_id && text) {
      const words = text.replace(/https?:\/\/\S+/gi, '').trim()
      if (words) customerTexts.push(words)
    }
  }
  return latest && { ...latest, customerTexts }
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
  if (!evidence.pin) return { state: 'review', detail: 'The WhatsApp pin could not be read. Check the delivery area and ask the customer for a fresh pin before booking.' }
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
