import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { compareRte } from './allocation/rte'
import { loadRouteOrders, mergeStops, standardStops, stopKey } from './route-order'
import type { MapRegionOrders } from './map-region-order'

type Row = {
  id: string
  rider_id: string | null
  status: string | null
  locality: string | null
  rte: string | null
  customer_name: string | null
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

// An old sheet cannot supply a customer, address or region to the map. Use
// only positions for orders still visible to this rider at the same locality.
function printedRegions(rows: Row[], orders: unknown) {
  if (!Array.isArray(orders)) return []
  const current = new Map(rows.map(row => [row.id, stopKey(row.locality)]))
  const printed = new Set<string>()
  for (const order of orders) {
    if (typeof order?.id !== 'string' || typeof order.locality !== 'string') continue
    const region = current.get(order.id)
    if (region && region === stopKey(order.locality)) printed.add(region)
  }
  return [...printed]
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
    const printed = printedRegions(mine, latest.get(id))
    result[id] = printed.length ? { source: 'sheet', stops: mergeStops(printed, route) } : { source: 'route', stops: route }
  }
  return result
}
