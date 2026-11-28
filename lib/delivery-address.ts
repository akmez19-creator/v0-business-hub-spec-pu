export type VerifiedAddress = { detail: string; locality: string; verified_at: string }
export type DeliveryAddressFields = {
  delivery_verified_addresses?: VerifiedAddress | VerifiedAddress[] | null
  address_pin_recheck?: boolean | null
}

export type AddressRevision = { updatedAt: string | null; riderId: string | null; day: string | null }

export function verifiedAddress(row: DeliveryAddressFields & { locality?: string | null }): VerifiedAddress | null {
  const relation = row.delivery_verified_addresses
  const address = Array.isArray(relation) ? relation[0] : relation
  return address && row.locality?.trim().toLowerCase() === address.locality.trim().toLowerCase() ? address : null
}

export function validDeliveryCoordinates(lat: unknown, lng: unknown): boolean {
  return typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)
}

export function hasUsableDeliveryPin(row: { client_lat?: number | null; client_lng?: number | null; location_source?: string | null; address_pin_recheck?: boolean | null }): boolean {
  return !row.address_pin_recheck && row.location_source !== 'approximate' && validDeliveryCoordinates(row.client_lat, row.client_lng)
}
