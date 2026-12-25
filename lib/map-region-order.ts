import { stopKey } from './route-order'

export type MapRegionOrder = { source: 'sheet' | 'route'; stops: string[] }
export type MapRegionOrders = Record<string, MapRegionOrder>

// The dropdown defaults to "all" even for a contractor driving alone. Multiple
// active riders have separate sheets, so the combined overview stays by volume.
export function selectedRegionOrder(orders: MapRegionOrders | undefined, rider: string) {
  if (!orders || rider === 'unassigned') return undefined
  if (rider !== 'all') return orders[rider]
  const available = Object.values(orders)
  return available.length === 1 ? available[0] : undefined
}

// Only the client drawer gets a reordered copy. Navigation, messaging and 3D
// driving all consume the original group order and the original pin arrays.
export function clientListRegions<T extends { region: string }>(groups: T[], order?: MapRegionOrder): T[] {
  if (!order) return groups
  const rank = new Map(order.stops.map((stop, i) => [stop, i]))
  const position = (group: T) => rank.get(stopKey(group.region)) ?? order.stops.length
  return [...groups].sort((a, b) => position(a) - position(b))
}
