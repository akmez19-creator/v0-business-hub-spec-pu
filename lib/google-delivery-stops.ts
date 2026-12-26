import type { DeliveryRegionGroup } from '@/components/delivery-map/delivery-map'
import { hasUsableDeliveryPin, verifiedAddress, type DeliveryAddressFields } from './delivery-address'
import { clientListRegions, clientPositions, orderedClients, type MapRegionOrder } from './map-region-order'
import { getRegionCoords } from './mauritius-regions'

type Point = { lat: number; lng: number }
type RoundRow = Parameters<typeof hasUsableDeliveryPin>[0] & DeliveryAddressFields & {
  id: string
  status: string | null
  customer_name?: string | null
  contact_1?: string | null
  rider_id?: string | null
  locality?: string | null
}

export type GoogleDeliveryStop = {
  id: string
  name: string
  locality: string
  address: string | null
  rider: string | null
  lines: number[]
  status: string
  point: Point | null
  area: Point | null
}

// A map link in a note may describe the camera centre, and clustered pins use
// locality centres. Only the delivery's own location fields can identify a stop.
function customerPoint(rows: RoundRow[]): Point | null {
  let point: Point | null = null
  for (const row of rows) {
    if (row.address_pin_recheck) return null
    if (!hasUsableDeliveryPin(row)) continue
    const lat = row.client_lat!
    const lng = row.client_lng!
    if (point && (point.lat !== lat || point.lng !== lng)) return null
    point = { lat, lng }
  }
  return point
}

export function googleDeliveryStops(
  groups: DeliveryRegionGroup[],
  rows: readonly RoundRow[],
  order?: MapRegionOrder,
): GoogleDeliveryStop[] {
  const visible = new Map(rows.filter(row => row.status !== 'cms' && row.status !== 'cancelled').map(row => [row.id, row]))
  const positions = clientPositions(order) ?? new Map()
  const seen = new Set<string>()
  const stops: GoogleDeliveryStop[] = []

  for (const group of clientListRegions(groups, order)) {
    const clients = [...group.routable, ...group.unreachable]
      .filter(pin => visible.has(pin.id))
      .map(pin => ({ ...pin, itemIds: pin.itemIds.filter(id => visible.has(id)) }))
    for (const { pin, lines } of orderedClients(clients, positions)) {
      // The unlocated section can repeat an item already in a grouped card.
      const ids = new Set([pin.id, ...pin.itemIds])
      if (seen.has(pin.id)) continue
      ids.forEach(id => seen.add(id))
      if (pin.status === 'cms' || pin.status === 'cancelled') continue
      const locality = pin.locality?.trim() || group.region
      stops.push({
        id: pin.id,
        name: pin.customerName,
        locality,
        address: pin.addressDetail || null,
        rider: pin.riderName || null,
        lines,
        status: pin.status,
        point: pin.pinRecheck || pin.locationFlagged ? null : customerPoint([...ids].map(id => visible.get(id)!)),
        area: getRegionCoords(locality),
      })
    }
  }

  // Legacy grouping omits some unlocated customers when a note or response
  // exists. Keep those scoped orders in the list without inferring a point.
  const missing = new Map<string, { id: string; itemIds: string[]; row: RoundRow }>()
  for (const row of visible.values()) {
    if (seen.has(row.id)) continue
    const name = row.customer_name?.trim().toLowerCase()
    const contact = row.contact_1?.trim()
    const key = name && contact ? JSON.stringify([
      name, contact, row.locality?.trim().toLowerCase(), row.rider_id,
      verifiedAddress(row)?.detail.toLowerCase(), Boolean(row.address_pin_recheck), row.status,
    ]) : row.id
    const existing = missing.get(key)
    if (existing) existing.itemIds.push(row.id)
    else missing.set(key, { id: row.id, itemIds: [row.id], row })
  }
  for (const { pin: { row }, lines } of orderedClients([...missing.values()], positions)) {
    const locality = row.locality?.trim() || 'Unassigned'
    stops.push({
      id: row.id, name: row.customer_name?.trim() || 'Unknown', locality,
      address: verifiedAddress(row)?.detail || null, rider: null, lines,
      status: row.status || 'pending', point: null, area: getRegionCoords(locality),
    })
  }
  return stops
}
