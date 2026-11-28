/**
 * The order a rider visits his regions on one day.
 *
 * Standard = the stop code (compareRte), as the sheet has always printed. Before printing, the storekeeper or the
 * contractor can check that order per rider and move a region up or down (owner, 12 Nov: "before printing need to
 * make sure the actual route is okay, and the classement of what will be first"). The saved order is what the
 * sheet prints and what "Run order" shows on the Results screens.
 *
 * A region that joins the round after the check is slotted next to its standard neighbour, never dropped.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { compareRte } from './allocation/rte'

export const stopKey = (locality: string | null | undefined) => (locality ?? '').trim().toLowerCase() || 'no region'

interface StopSource { locality: string | null; rte: string | null }

export function sameStopSet(expected: readonly string[], candidate: unknown): candidate is string[] {
  const keys = new Set(expected)
  return Array.isArray(candidate) && candidate.length === keys.size && new Set(candidate).size === keys.size && candidate.every((key) => keys.has(key))
}

/** Regions in stop-code order, one entry per region. */
export function standardStops(rows: readonly StopSource[]): string[] {
  const first = new Map<string, StopSource>()
  for (const r of rows) if (!first.has(stopKey(r.locality))) first.set(stopKey(r.locality), r)
  return [...first.entries()]
    .sort((a, b) => compareRte(a[1].rte, b[1].rte) || a[0].localeCompare(b[0]))
    .map(([key]) => key)
}

/** The saved order, limited to regions still on the round, with regions added since slotted after their standard neighbour. */
export function mergeStops(saved: readonly string[], standard: readonly string[]): string[] {
  const present = new Set(standard)
  const out = [...new Set(saved)].filter((k) => present.has(k))
  standard.forEach((key, i) => {
    if (out.includes(key)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const before = out.indexOf(standard[j])
      if (before !== -1) { at = before + 1; break }
    }
    out.splice(at, 0, key)
  })
  return out
}

export type StopOrders = Record<string, string[]>

/** Saved orders of a day, per rider id. Riders never checked are absent. */
export async function loadRouteOrders(db: SupabaseClient, date: string, riderIds?: readonly string[]): Promise<StopOrders> {
  if (riderIds && !riderIds.length) return {}
  let q = db.from('rider_route_orders').select('rider_id, stops').eq('sheet_date', date)
  if (riderIds) q = q.in('rider_id', [...riderIds])
  const { data } = await q
  return Object.fromEntries((data ?? []).map((r) => [r.rider_id as string, Array.isArray(r.stops) ? (r.stops as string[]) : []]))
}

/** Saved orders completed with the regions that joined each rider's round after his check. */
export function withLateStops(saved: StopOrders, rows: ReadonlyArray<StopSource & { rider_id: string | null }>): StopOrders {
  const out: StopOrders = {}
  for (const [riderId, stops] of Object.entries(saved)) out[riderId] = mergeStops(stops, standardStops(rows.filter((r) => r.rider_id === riderId)))
  return out
}

/**
 * Position of an order's region on its rider's round, or null when that rider's route was never rearranged
 * (the caller keeps its own stop-code order). Regions the saved order does not know go last.
 */
export function stopRanker(orders: StopOrders): (riderId: string | null | undefined, locality: string | null | undefined) => number | null {
  const ranks = new Map<string, Map<string, number>>()
  for (const [riderId, stops] of Object.entries(orders)) ranks.set(riderId, new Map(stops.map((k, i) => [k, i])))
  return (riderId, locality) => {
    const mine = riderId ? ranks.get(riderId) : undefined
    if (!mine) return null
    return mine.get(stopKey(locality)) ?? Number.MAX_SAFE_INTEGER
  }
}
