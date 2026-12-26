import { validDeliveryCoordinates } from '@/lib/delivery-address'
import type { DeliveryPin } from './delivery-map'

export type PinPoint = { lat: number; lng: number }
export type PinEditor = { target: DeliveryPin; review: (point: PinPoint) => boolean }

// Use the same main-island limits as the manual locality editor.
export function isLocalPin({ lat, lng }: PinPoint) {
  return validDeliveryCoordinates(lat, lng) && lat >= -20.6 && lat <= -19.9 && lng >= 57.2 && lng <= 57.9
}

export function samePoint(a: PinPoint, b: PinPoint) {
  return Math.abs(a.lat - b.lat) <= 1e-6 && Math.abs(a.lng - b.lng) <= 1e-6
}

type PinCamera = {
  stop(): unknown
  jumpTo(options: { center: [number, number]; zoom: number }): unknown
  getCenter(): PinPoint
  setPadding?(padding: { top: number; bottom: number; left: number; right: number }): unknown
}

// Move the editor synchronously. A quick Confirm must never capture the middle
// of a flyTo animation. The existing editor remains the only writer.
export function previewPin(map: PinCamera | null, point: PinPoint) {
  if (!map || !isLocalPin(point)) return false
  try {
    map.stop()
    // Earlier route framing can leave the camera offset under a bottom sheet.
    map.setPadding?.({ top: 0, bottom: 0, left: 0, right: 0 })
    map.jumpTo({ center: [point.lng, point.lat], zoom: 18 })
    return samePoint(point, map.getCenter())
  } catch {
    return false
  }
}

export function samePinTarget(original: DeliveryPin, current?: DeliveryPin) {
  if (!current || ['delivered', 'cancelled', 'cms'].includes(current.status)) return false
  const ids = new Set(current.itemIds)
  return original.id === current.id && original.itemIds.length === ids.size &&
    new Set(original.itemIds).size === ids.size && ids.size === current.itemIds.length && original.itemIds.every(id => ids.has(id)) &&
    original.riderId === current.riderId && original.status === current.status &&
    original.customerName === current.customerName && original.contact1 === current.contact1 &&
    original.locality === current.locality && original.addressDetail === current.addressDetail &&
    original.pinRecheck === current.pinRecheck && original.source === current.source &&
    original.locationFlagged === current.locationFlagged && original.pinRevision === current.pinRevision &&
    original.lat === current.lat && original.lng === current.lng
}
