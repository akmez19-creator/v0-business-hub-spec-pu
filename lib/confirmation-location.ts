import { normaliseLocality } from '@/lib/inbox/locality-match'

export type ConfirmedLocation = {
  locality: string
  detail: string
  checked: boolean
  routingConfirmed: boolean
  pinConflict?: boolean
}

const BROAD_CALL_LOCALITIES = new Set(['curepipe', 'port louis'])
const VAGUE_DETAILS = new Set(['na', 'n a', 'none', 'tbc', 'unknown', 'same', 'same as above', 'address', 'landmark', 'town centre', 'town center', 'village centre', 'village center', 'centre', 'center', 'main road', 'nearby', 'not sure', 'will send pin', 'ask client', 'call client', 'will confirm', 'a confirmer'])

export function isBroadCallLocality(locality: string): boolean {
  return BROAD_CALL_LOCALITIES.has(normaliseLocality(locality))
}

export function deliveryAddressDetailError(locality: string, detail: unknown): string | null {
  if (typeof detail !== 'string' || detail.length > 200) return 'Enter up to 200 characters for the street, building or nearby landmark.'
  const normalized = normaliseLocality(detail)
  if (!normalized || VAGUE_DETAILS.has(normalized)) return 'Ask for a street, building or nearby landmark the rider can use.'
  if (normalized === normaliseLocality(locality)) return 'Repeating the locality is not an exact address. Add a street, building or landmark.'
  return null
}

export function confirmationLocationError(location: ConfirmedLocation | null | undefined): string | null {
  if (!location || typeof location.locality !== 'string' || !location.locality.trim() || location.locality.length > 160) return 'Choose the exact delivery locality from the existing list.'
  const detailError = deliveryAddressDetailError(location.locality, location.detail)
  if (detailError) return detailError
  if (isBroadCallLocality(location.locality) && location.routingConfirmed !== true) return 'Ask which part of the town. Select the confirmed routing locality, or confirm this town is the correct route.'
  if (location.checked !== true) return 'Confirm the exact delivery location with the client first.'
  return null
}
