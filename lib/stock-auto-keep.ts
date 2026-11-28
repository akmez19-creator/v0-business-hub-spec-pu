import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadRiderCarryover } from '@/lib/stock-carryover-data'
import { returnMergeKey } from '@/lib/returns-merge'
import { muToday } from '@/lib/business-date'
import { canDispatchOrder, canPlanRoundStock, ROUND_DISPATCH_FIELDS } from '@/lib/stock/live-opening-rows'

/**
 * Owner's rule, applied WITHOUT waiting for the storekeeper's "Settle van": a rider loading on `date` keeps
 * the units he already carries that his round needs. Those orders are stamped `replacement_from_van` (+ stock
 * out) so the dispatch list and the load sheet issue only the difference. Idempotent: already-stamped rows
 * are skipped, settled vans are left alone, and Settle van later only confirms what is here.
 */
/**
 * A rider marked "not working" on `date` must hold no order for that day, whatever path put it on him after the
 * release (a no-stock roll-over, a list carry-forward, a late postponement). Orders go back to the pool; goods he
 * physically carries (stock out) go on his hand-back list.
 */
/**
 * Was this unit physically on the rider's van on his LAST worked round? Returns are complete every evening (owner's
 * rule), so an order he postponed on an EARLIER round and did not carry since came back to the store already -
 * no hand-back line for it (Kavish's hose nozzle, 5 Nov). Future placeholder attempts ('assigned' from today on) are ignored.
 */
export async function carriedOnLastRound(db: SupabaseClient, deliveryIds: string[], riderId: string, today: string): Promise<Set<string>> {
  if (!deliveryIds.length) return new Set()
  const [{ data: last }, { data: attempts }] = await Promise.all([
    db.from('deliveries').select('active_date').eq('rider_id', riderId).in('status', ['delivered', 'cms']).lt('active_date', today).order('active_date', { ascending: false }).limit(1),
    db.from('delivery_attempts').select('delivery_id, attempt_date, status').in('delivery_id', deliveryIds).eq('rider_id', riderId),
  ])
  const lastRound = (last?.[0]?.active_date as string | undefined) ?? null
  const out = new Set<string>()
  for (const id of deliveryIds) {
    const mine = (attempts ?? []).filter((a) => a.delivery_id === id && !(a.status === 'assigned' && (a.attempt_date as string) >= today))
    const lastCarry = mine.map((a) => a.attempt_date as string).sort().pop() ?? null
    // No attempt history (fresh order loaded today) counts as carried; an older postpone than his last round does not.
    if (!lastCarry || !lastRound || lastCarry >= lastRound) out.add(id)
  }
  return out
}

export async function releaseOffDutyRiders(db: SupabaseClient, date: string) {
  const { data: offs } = await db.from('rider_days_off').select('rider_id').eq('off_date', date)
  const riderIds = [...new Set((offs ?? []).map((o) => o.rider_id as string))]
  if (riderIds.length === 0) return { released: 0 }
  const { data: rows } = await db
    .from('deliveries')
    .select('id, order_code, rider_id, products, qty, stock_out, stock_verified, rescheduled_to, delivery_date')
    .in('rider_id', riderIds)
    .eq('active_date', date)
    .in('status', ['pending', 'assigned'])
  if (!rows?.length) return { released: 0 }
  const now = new Date().toISOString()
  const candidates = rows.filter((r) => r.stock_out && !r.stock_verified && r.rescheduled_to && r.rescheduled_to > r.delivery_date)
  const carried: typeof candidates = []
  for (const rid of riderIds) { const ok = await carriedOnLastRound(db, candidates.filter((r) => r.rider_id === rid).map((r) => r.id as string), rid, date); carried.push(...candidates.filter((r) => r.rider_id === rid && ok.has(r.id as string))) }
  // Released = back in the pool as a fresh issue for whoever takes it; the goods he still carries are tracked on his hand-back line.
  await db.from('deliveries').update({ rider_id: null, contractor_id: null, assigned_by: null, assigned_at: null, status: 'pending', replacement_from_van: false, reschedule_stock_mode: null, stock_out: false, stock_out_at: null, stock_out_by: null, updated_at: now }).in('id', rows.map((r) => r.id))
  if (carried.length) {
    await db.from('return_collections').insert(carried.map((r) => ({ delivery_id: r.id, rider_id: r.rider_id, collection_date: date, product_name: r.products, qty: Math.max(1, Number(r.qty) || 1), condition: 'good', verified: false, notes: `${r.order_code} released (rider not working ${date}) - goods still on his van, to hand back` })))
  }
  return { released: rows.length }
}

/**
 * A postponed order follows the ROUTE, not the rider who happened to carry it (owner, 4 Nov: "Patrice has
 * Pamplemousses - that will be for another rider"). On the day it is due, if another rider is working that
 * locality (>= 2 of today's orders there) and the carrying rider has nothing else there, the order moves to
 * that rider; the carrying rider hands the unit back and the store issues a fresh one.
 */
export async function rerouteOffRoutePostponed(db: SupabaseClient, date: string, actorId: string) {
  const { data: candidates, error } = await db
    .from('deliveries')
    .select(`id, order_code, rider_id, contractor_id, locality, rte, products, qty, stock_out, stock_verified, delivery_date, rescheduled_to, replacement_from_van, ${ROUND_DISPATCH_FIELDS}`)
    .eq('active_date', date)
    .in('status', ['pending', 'assigned'])
    .not('rider_id', 'is', null)
    .not('no_stock', 'is', true)
  if (error) throw new Error('Could not check which orders are ready for rerouting.')
  const open = date >= muToday() ? (candidates ?? []).filter(canDispatchOrder) : candidates ?? []
  if (!open.length) return { moved: 0 }
  const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
  // Who works which locality / route today, counted on FRESH orders only (today's list), not on carried ones -
  // a rider holding two postponed Pamplemousses orders is not thereby "working Pamplemousses".
  const isCarried = (d: (typeof open)[number]) => !!(d.stock_out && d.rescheduled_to && d.delivery_date && d.rescheduled_to > d.delivery_date)
  const routeOf = (d: (typeof open)[number]) => (d.rte ?? '').toString().replace(/\d+$/, '').toUpperCase()
  const byLoc = new Map<string, Map<string, number>>(), byRoute = new Map<string, Map<string, number>>()
  const bump = (map: Map<string, Map<string, number>>, k: string, rider: string) => { if (!k) return; if (!map.has(k)) map.set(k, new Map()); const m = map.get(k)!; m.set(rider, (m.get(rider) ?? 0) + 1) }
  for (const d of open) if (!isCarried(d)) { bump(byLoc, key(d.locality), d.rider_id as string); bump(byRoute, routeOf(d), d.rider_id as string) }
  const { data: riders } = await db.from('riders').select('id, contractor_id')
  const contractorOf = new Map((riders ?? []).map((r) => [r.id as string, r.contractor_id as string | null]))
  // ONLY BEFORE THE VAN IS LOADED. Once a rider has a stock-out tick today he has left (or is leaving) with his
  // sheet: an order moved onto him now would never reach him (Mr Photo -> Munsah at 18:53, 4 Nov). Such orders are
  // left where they are and roll with the normal postponement at night.
  const loadedRiders = new Set((candidates ?? []).filter((d) => d.stock_out && !isCarried(d)).map((d) => d.rider_id as string))
  // Last resort: the region's standing contractor (localities table, or the day's exception) and his busiest rider today.
  const { data: locs } = await db.from('localities').select('id, name, contractor_id')
  const { data: exceptions } = await db.from('region_day_assignments').select('locality_id, contractor_id').eq('place_date', date)
  const standing = new Map<string, string | null>()
  for (const l of locs ?? []) standing.set(key(l.name), ((exceptions ?? []).find((e) => e.locality_id === l.id)?.contractor_id as string | null) ?? (l.contractor_id as string | null))
  const freshByRider = new Map<string, number>()
  for (const d of open) if (!isCarried(d)) freshByRider.set(d.rider_id as string, (freshByRider.get(d.rider_id as string) ?? 0) + 1)
  const now = new Date().toISOString()
  let moved = 0
  for (const d of open) {
    if (!isCarried(d)) continue
    const loc = byLoc.get(key(d.locality)) ?? new Map<string, number>()
    if ((loc.get(d.rider_id as string) ?? 0) > 0) continue // the carrying rider works that locality today anyway
    let pick = [...loc.entries()].filter(([r]) => r !== d.rider_id).sort((a, b) => b[1] - a[1])[0]
    if (!pick) {
      // Nobody has a fresh order in that exact locality: fall back to the route (RTE prefix), needs a real presence.
      const rt = byRoute.get(routeOf(d)) ?? new Map<string, number>()
      if ((rt.get(d.rider_id as string) ?? 0) > 0) continue
      const alt = [...rt.entries()].filter(([r]) => r !== d.rider_id).sort((a, b) => b[1] - a[1])[0]
      if (alt && alt[1] >= 3) pick = alt
    }
    if (!pick) {
      const sc = standing.get(key(d.locality))
      if (!sc || sc === contractorOf.get(d.rider_id as string)) continue
      const cand = [...freshByRider.entries()].filter(([r]) => contractorOf.get(r) === sc).sort((a, b) => b[1] - a[1])[0]
      if (!cand) continue
      pick = cand
    }
    const [newRider] = pick
    if (loadedRiders.has(newRider)) continue
    // The goods stay with the previous rider (hand-back line below); for the new rider this is a FRESH issue, so the
    // order must not carry the old stock-out tick - otherwise it would read as already on the new rider's van.
    await db.from('deliveries').update({ rider_id: newRider, contractor_id: contractorOf.get(newRider) ?? null, assigned_by: actorId, assigned_at: now, status: 'assigned', replacement_from_van: false, reschedule_stock_mode: null, stock_out: false, stock_out_at: null, stock_out_by: null, updated_at: now }).eq('id', d.id)
    if (d.stock_out && !(d as { stock_verified?: boolean }).stock_verified && (await carriedOnLastRound(db, [d.id as string], d.rider_id as string, date)).has(d.id as string)) await db.from('return_collections').insert({ delivery_id: d.id, rider_id: d.rider_id, collection_date: date, product_name: d.products, qty: Math.max(1, Number(d.qty) || 1), condition: 'good', verified: false, notes: `${d.order_code} re-routed to the rider working ${d.locality} today - unit still on the previous rider's van, to hand back` })
    moved++
  }
  return { moved }
}

export async function applyVanKeepsToLoad(db: SupabaseClient, riderIds: string[], date: string, actorId: string, requireConfirmation: boolean) {
  if (riderIds.length === 0) return { stamped: 0 }
  // Unsettled vans only; settled ones were fixed by the storekeeper's own Settle.
  const carry = (await loadRiderCarryover(db, riderIds, date)).filter((r) => !r.settledAt)
  if (carry.length === 0) return { stamped: 0, unstamped: 0 }

  const { data, error } = await db
    .from('deliveries')
    .select(`id, rider_id, products, qty, replacement_from_van, reschedule_stock_mode, van_qty, rescheduled_to, delivery_date, stock_out, stock_out_at, ${ROUND_DISPATCH_FIELDS}`)
    .in('rider_id', carry.map((r) => r.riderId))
    .eq('active_date', date)
    .in('status', ['pending', 'assigned'])
    .not('no_stock', 'is', true)
    .neq('sales_type', 'refund')
  if (error) throw new Error('Could not check confirmation for the van load.')
  const open = (data ?? []).filter((row) => !requireConfirmation || canPlanRoundStock(row))

  const now = new Date().toISOString()
  const toStamp: string[] = []
  const toUnstamp: string[] = []
  const plan: { id: string; vanQty: number; full: boolean }[] = []
  for (const r of carry) {
    const keyed = new Map<string, number>()
    for (const line of r.lines) keyed.set(line.key, line.keep)
    const keys = new Set([...keyed.keys(), ...(open ?? []).filter((d) => d.rider_id === r.riderId).map((d) => returnMergeKey(d.products))])
    for (const key of keys) {
      const keep = keyed.get(key) ?? 0
      const rows = (open ?? []).filter((d) => d.rider_id === r.riderId && returnMergeKey(d.products) === key)
      const units = (d: { qty: number | null }) => Math.max(1, Number(d.qty) || 0)
      // Kept marks must equal what the van really holds - BOTH ways. The old code only ever added marks, so when
      // the van count dropped (a correction, a receipt) the extra marks stayed: Hishaam's sheet said "6 on van"
      // for 5 humidifiers and the store issued none (5 Nov). Postponed orders keep their own unit first.
      // Distribute the kept units over his orders: postponed orders first (their own unit is on the van), then the
      // rest; the last order may be PARTLY covered (van_qty < qty) - Hishaam's Ice Roller: van 2, Corrine 1 +
      // Vimla 2 -> Vimla gets 1 from the van and 1 from the store (5 Nov). Marks are rewritten every time.
      let left = keep
      for (const d of [...rows].sort((a, b) => Number(!!b.rescheduled_to) - Number(!!a.rescheduled_to) || units(a) - units(b))) {
        const take = Math.max(0, Math.min(units(d), left))
        left -= take
        const current = Number((d as { van_qty?: number }).van_qty ?? (d.replacement_from_van ? units(d) : 0))
        if (take === current) continue
        if (take === 0) toUnstamp.push(d.id as string)
        else plan.push({ id: d.id as string, vanQty: take, full: take >= units(d) })
      }
    }
  }
  for (const pl of plan) {
    await db
      .from('deliveries')
      .update(pl.full
        ? { van_qty: pl.vanQty, replacement_from_van: true, reschedule_stock_mode: 'from_van', stock_out: true, stock_out_at: now, stock_out_by: actorId, updated_at: now }
        : { van_qty: pl.vanQty, replacement_from_van: false, reschedule_stock_mode: null, updated_at: now })
      .eq('id', pl.id)
    toStamp.push(pl.id)
  }
  if (toUnstamp.length) {
    // Not on the van after all: a fresh issue from the store (tick cleared so the storekeeper counts it out).
    await db
      .from('deliveries')
      .update({ van_qty: 0, replacement_from_van: false, reschedule_stock_mode: null, stock_out: false, stock_out_at: null, stock_out_by: null, updated_at: now })
      .in('id', toUnstamp)
  }
  return { stamped: toStamp.length, unstamped: toUnstamp.length }
}
