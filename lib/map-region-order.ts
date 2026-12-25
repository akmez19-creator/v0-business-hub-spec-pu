import { stopKey } from './route-order'

// Only IDs from this rider's visible round and their 1-based PDF line numbers
// cross the server boundary. A row without a line was not on the full print.
export type MapClientPosition = { id: string; line?: number }
export type MapRegionOrder = { source: 'sheet' | 'route'; stops: string[]; clients?: MapClientPosition[] }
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

type ClientPin = { id: string; itemIds: readonly string[] }

export function clientPositions(order?: MapRegionOrder) {
  if (!order?.clients?.length) return undefined
  return new Map(order.clients.map(({ id, line }, rank) => [id, { rank, line }]))
}

// A single map card can cover several paper lines, and its primary ID may
// belong to a late add-on. Pin the card to its earliest matching line.
export function orderedClients<T extends ClientPin>(pins: readonly T[], positions: NonNullable<ReturnType<typeof clientPositions>>) {
  return pins.map(pin => {
    let rank = Number.MAX_SAFE_INTEGER
    const lines: number[] = []
    for (const id of new Set([pin.id, ...pin.itemIds])) {
      const position = positions.get(id)
      if (!position) continue
      rank = Math.min(rank, position.rank)
      if (position.line !== undefined) lines.push(position.line)
    }
    return { pin, rank, lines: lines.sort((a, b) => a - b) }
  }).sort((a, b) => a.rank - b.rank)
}
