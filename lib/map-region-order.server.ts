import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { compareRte } from './allocation/rte'
import { loadRouteOrders, mergeStops, standardStops, stopKey } from './route-order'
import type { MapClientPosition, MapRegionOrders } from './map-region-order'

type Row = {
  id: string
  rider_id: string | null
  status: string | null
  locality: string | null
  rte: string | null
  customer_name: string | null
  contact_1?: string | null
}

// Match the default sheet's run order before its first print. Checked routes
// use the same late-stop insertion as the storekeeper. Without a check, the
// sheet breaks equal stop codes by client name, then the original ID order.
function runOrder(rows: Row[], saved?: string[]) {
  if (saved) {
    const byId = [...rows].sort((a, b) => a.id.localeCompare(b.id))
    return mergeStops(saved, standardStops(byId))
  }
  const byStop = [...rows].sort((a, b) => compareRte(a.rte, b.rte)
    || (a.customer_name ?? '').localeCompare(b.customer_name ?? '', undefined, { sensitivity: 'base' })
    || a.id.localeCompare(b.id))
  return [...new Set(byStop.map(row => stopKey(row.locality)))]
}

// Same default as the rider sheet: route, stop code, name, original ID order.
// Group printed client lines by phone (or name), without merging map cards.
function fallbackClients(rows: Row[], route: string[]) {
  const rank = new Map(route.map((key, i) => [key, i]))
  const sorted = [...rows].sort((a, b) => rank.get(stopKey(a.locality))! - rank.get(stopKey(b.locality))!
    || compareRte(a.rte, b.rte)
    || (a.customer_name ?? '').localeCompare(b.customer_name ?? '', undefined, { sensitivity: 'base' })
    || a.id.localeCompare(b.id))
  const groups = new Map<string, string[]>()
  for (const row of sorted) {
    const key = row.contact_1?.replace(/\D/g, '').slice(-7) || row.customer_name?.trim().toLowerCase() || row.id
    const ids = groups.get(key) ?? []
    ids.push(row.id)
    groups.set(key, ids)
  }
  return [...groups.values()].flat()
}

// Never put old snapshot details onto the map. Preserve original line numbers
// even if another delivery moved or was cancelled after printing.
function printedOrder(rows: Row[], orders: unknown, route: string[]) {
  const current = new Map(rows.map(row => [row.id, stopKey(row.locality)]))
  const printed = new Set<string>()
  const clients: MapClientPosition[] = []
  for (const [index, order] of (Array.isArray(orders) ? orders : []).entries()) {
    if (typeof order?.id !== 'string' || typeof order.locality !== 'string') continue
    const region = current.get(order.id)
    if (!region || region !== stopKey(order.locality)) continue
    printed.add(region)
    clients.push({ id: order.id, line: index + 1 })
    current.delete(order.id)
  }
  // Append late additions inside their own region, keeping paper numbers fixed.
  for (const id of fallbackClients(rows, route)) if (current.has(id)) clients.push({ id })
  return { printed: [...printed], clients }
}

// Caller passes only the authenticated contractor's filtered round. Optional
// ordering lookups must never prevent the map itself from loading.
export async function loadMapRegionOrders(db: SupabaseClient, date: string, contractorId: string, rows: Row[]): Promise<MapRegionOrders> {
  const byRider = new Map<string, Row[]>()
  for (const row of rows) {
    if (!row.rider_id || row.status === 'cms' || row.status === 'cancelled') continue
    const mine = byRider.get(row.rider_id) ?? []
    if (row.locality?.trim()) mine.push(row)
    byRider.set(row.rider_id, mine)
  }
  const ids = [...byRider.keys()]
  if (!ids.length) return {}
  const [sheets, routes] = await Promise.allSettled([
    db.from('rider_sheet_issues').select('rider_id, orders')
      .eq('sheet_date', date).eq('contractor_id', contractorId).eq('kind', 'full')
      .in('rider_id', ids).order('issue_no', { ascending: false }),
    loadRouteOrders(db, date, ids),
  ])
  const latest = new Map<string, unknown>()
  if (sheets.status === 'fulfilled' && !sheets.value.error) {
    for (const issue of sheets.value.data ?? []) {
      if (!latest.has(issue.rider_id)) latest.set(issue.rider_id, issue.orders)
    }
  }
  const result: MapRegionOrders = {}
  for (const [id, mine] of byRider) {
    const route = runOrder(mine, routes.status === 'fulfilled' ? routes.value[id] : undefined)
    const { printed, clients } = printedOrder(mine, latest.get(id), route)
    result[id] = printed.length ? { source: 'sheet', stops: mergeStops(printed, route), clients } : { source: 'route', stops: route, clients }
  }
  return result
}
