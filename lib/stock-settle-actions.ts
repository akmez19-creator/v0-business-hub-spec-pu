'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { returnMergeKey } from '@/lib/returns-merge'
import { loadRiderCarryover } from '@/lib/stock-carryover-data'
import { planningDay } from '@/lib/planning-day'
import type { HeldRow } from '@/lib/stock-carryover'

const SETTLE_ROLES = ['storekeeper', 'admin', 'manager']

async function requireSettler() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' as const, user: null, db: null }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !SETTLE_ROLES.includes(profile.role)) return { error: 'Only the storekeeper or an admin can do this' as const, user: null, db: null }
  return { error: null, user, db }
}

/**
 * Postponed orders the van is COUNTED with (lib/stock-carryover-data.ts) that the query below cannot see: printed
 * on the rider's sheet of his last round but never ticked out. Without them a receipt left those units "on the
 * van", and Stock Out then kept a unit "from the van" for the next round (15 Nov).
 */
type SheetHeld = { id: string; units: number }
const sheetHeldOf = (line: { heldRows?: HeldRow[] } | undefined): SheetHeld[] =>
  (line?.heldRows ?? []).filter((h) => h.reason === 'postponed' && h.ref?.deliveryId).map((h) => ({ id: h.ref!.deliveryId as string, units: Math.max(1, Number(h.qty) || 0) }))

/**
 * Still-open units of ONE product on a rider's van, in the order the store takes them BACK: client items first
 * (never kept), then CMS, refused, not-taken leftovers, and postponed last (those are the ones a next round
 * keeps). `maxUnits` caps how many are taken so a Received tick before settlement does not swallow kept units.
 */
async function openUnitsOfProduct(db: ReturnType<typeof createAdminClient>, riderId: string, productKey: string, maxUnits = Infinity, sheetHeld: SheetHeld[] = []) {
  const [{ data: rows }, { data: items }, { data: leftovers }] = await Promise.all([
    db.from('deliveries').select('id, products, status, qty, stock_verified, van_confirmed_by, van_confirmed_at').eq('rider_id', riderId).not('no_stock', 'is', true).neq('sales_type', 'refund').or('status.in.(cms,nwd),and(status.in.(pending,assigned),rescheduled_to.not.is.null,stock_out.eq.true)'),
    db.from('deliveries').select('id, return_product').eq('rider_id', riderId).eq('status', 'delivered').in('sales_type', ['exchange', 'trade_in']).not('return_product', 'is', null).not('stock_verified', 'is', true),
    db.from('return_collections').select('id, product_name, qty').eq('rider_id', riderId).eq('verified', false),
  ])
  const units = (q: number | null | undefined) => Math.max(1, Number(q) || 0)
  const rank = (s: string) => (s === 'cms' ? 1 : s === 'nwd' ? 2 : 4)
  // Same expiry rule as the loader: a kept mark from an earlier round no longer closes the unit.
  const todayMU = new Date().toLocaleDateString('en-CA', { timeZone: 'Indian/Mauritius' })
  const muDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Indian/Mauritius' })
  const openRows = (rows ?? []).filter((r) => !r.stock_verified || (r.van_confirmed_by && r.van_confirmed_at && muDay(r.van_confirmed_at as string) < todayMU))
  const candidates: { kind: 'delivery' | 'leftover'; id: string; units: number; rank: number }[] = [
    ...(items ?? []).filter((r) => returnMergeKey(r.return_product) === productKey).map((r) => ({ kind: 'delivery' as const, id: r.id as string, units: 1, rank: 0 })),
    ...openRows.filter((r) => returnMergeKey(r.products) === productKey).map((r) => ({ kind: 'delivery' as const, id: r.id as string, units: units(r.qty), rank: rank(r.status) })),
    ...(leftovers ?? []).filter((l) => returnMergeKey(l.product_name) === productKey).map((l) => ({ kind: 'leftover' as const, id: l.id as string, units: units(l.qty), rank: 3 })),
    ...sheetHeld.filter((h) => !openRows.some((r) => r.id === h.id)).map((h) => ({ kind: 'delivery' as const, id: h.id, units: h.units, rank: 4 })),
  ].sort((a, b) => a.rank - b.rank)
  const deliveryIds: string[] = [], leftoverIds: string[] = []
  let taken = 0
  for (const c of candidates) {
    if (taken >= maxUnits) break
    ;(c.kind === 'delivery' ? deliveryIds : leftoverIds).push(c.id)
    taken += c.units
  }
  return { deliveryIds, leftoverIds }
}

/**
 * Storekeeper counted this product in from the van: every open unit of it on this rider is received.
 * (Kept units were already closed at settlement, so what is still open IS the "back" pile.)
 */
export async function receiveProductFromVan(riderId: string, productKey: string, maxUnits?: number) {
  const { error, user, db } = await requireSettler()
  if (!user || !db) return { error }
  // The van is counted with every order on the rider's sheet, ticked out or not: the receipt takes those as well.
  const { planDay } = await planningDay(db)
  const [carry] = await loadRiderCarryover(db, [riderId], planDay)
  const { received } = await receiveUnits(db, user.id, riderId, productKey, maxUnits ?? Infinity, sheetHeldOf(carry?.lines.find((l) => l.key === productKey)))
  for (const p of ['/dashboard/storekeeper/stock-in', '/dashboard/storekeeper/stock-out', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(p)
  return { success: true, received }
}

async function receiveUnits(db: ReturnType<typeof createAdminClient>, userId: string, riderId: string, productKey: string, maxUnits: number, sheetHeld: SheetHeld[]) {
  const user = { id: userId }
  const now = new Date().toISOString()
  const { deliveryIds, leftoverIds } = await openUnitsOfProduct(db, riderId, productKey, maxUnits, sheetHeld)
  if (deliveryIds.length) {
    // A POSTPONED order whose unit came back is now an order with its unit IN THE STORE: no stock-out tick, no
    // "kept on van". Leaving the tick on is what later made released / re-routed orders invent hand-back lines on a
    // rider who had already returned everything (Saqib, Ouwais, 4 Nov). CMS rows are simply closed as before.
    const { data: kinds } = await db.from('deliveries').select('id, status').in('id', deliveryIds)
    const openIds = (kinds ?? []).filter((k) => k.status === 'pending' || k.status === 'assigned').map((k) => k.id as string)
    const closedIds = deliveryIds.filter((id) => !openIds.includes(id))
    // A RECEIPT ENDS ANY EARLIER "KEPT ON THE VAN" MARK (11 Nov): the mark stayed on received CMS rows, and since a kept
    // mark from an earlier round re-opens the unit, 91 units received with "Return everything" on 10 Nov still showed
    // as waiting on the vans.
    if (closedIds.length) await db.from('deliveries').update({ stock_verified: true, stock_verified_at: now, stock_verified_by: user.id, van_confirmed_by: null, van_confirmed_at: null }).in('id', closedIds)
    if (openIds.length) await db.from('deliveries').update({ stock_out: false, stock_out_at: null, stock_out_by: null, replacement_from_van: false, van_qty: 0, reschedule_stock_mode: 'received_back', stock_verified: false, stock_verified_at: now, stock_verified_by: user.id, van_confirmed_by: null, van_confirmed_at: null }).in('id', openIds)
  }
  if (leftoverIds.length) await db.from('return_collections').update({ verified: true, verified_at: now, verified_by: user.id }).in('id', leftoverIds)
  return { success: true, received: deliveryIds.length + leftoverIds.length }
}

/**
 * NOT ASSIGNED FOR THE NEXT ROUND = THE WHOLE VAN COMES BACK (owner, 5 Nov). The storekeeper's first action for such
 * a rider: count the van, mark any product he cannot find as Missing (per line), then one tap receives everything
 * still open. His later orders lose any "from the van" marks - the store issues them fresh on the day he works,
 * so the printed sheet and Stock Out never count a unit that is back on the shelf.
 */
export async function receiveAllFromVan(riderId: string, roundDate: string, opts?: { force?: boolean }) {
  const { error, user, db } = await requireSettler()
  if (!user || !db) return { error }
  const [carry] = await loadRiderCarryover(db, [riderId], roundDate)
  if (!carry) return { error: 'Rider not found' }
  // `force` = the storekeeper explicitly wants EVERYTHING back even though the rider is assigned (e.g. a full
  // two-day clear-out): nothing is kept, the store issues his whole day fresh.
  if (carry.totals.needed > 0 && !opts?.force) return { error: `He has ${carry.totals.needed} unit(s) assigned on ${roundDate} - use Settle van so the needed units stay on his van, or confirm "Return everything".` }
  const now = new Date().toISOString()
  let received = 0, units = 0
  const failures: string[] = []
  for (const line of carry.lines) {
    if (line.onHand <= 0) continue
    // Everything the van was counted with, including sheet orders that carry no tick.
    const r = await receiveUnits(db, user.id, riderId, line.key, Infinity, sheetHeldOf(line))
    received += r.received
    units += line.onHand
  }
  // THIS day's and later orders of this rider: nothing is kept for them any more - Opening Stock shows no
  // "on van" and the store issues everything fresh.
  const { error: resetError } = await db.from('deliveries').update({ van_qty: 0, replacement_from_van: false, reschedule_stock_mode: null, stock_out: false, stock_out_at: null, stock_out_by: null, updated_at: now })
    .eq('rider_id', riderId).in('status', ['pending', 'assigned']).gte('active_date', roundDate).or('van_qty.gt.0,replacement_from_van.eq.true')
  if (resetError) failures.push(`later orders: ${resetError.message}`)
  // With nothing kept, the store issues the whole day: issue = needed, per line and in total.
  const summary = { onHand: carry.totals.onHand, keep: 0, back: carry.totals.onHand, issue: carry.totals.needed, receivedAll: true, receivedUnits: units, failures, lines: carry.lines.map((l) => ({ ...l, keep: 0, toReturn: l.onHand, toIssue: l.needed })), totals: { ...carry.totals, keep: 0, toIssue: carry.totals.needed, toReturn: carry.totals.onHand } }
  const { error: settleError } = await db.from('van_settlements').upsert({ rider_id: riderId, target_date: roundDate, settled_by: user.id, settled_at: now, summary }, { onConflict: 'rider_id,target_date' })
  if (settleError) failures.push(`settlement: ${settleError.message}`)
  for (const p of ['/dashboard/storekeeper/stock-in', '/dashboard/storekeeper/stock-out', '/dashboard/storekeeper', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(p)
  if (failures.length) return { error: `Received ${units} unit(s); not saved: ${failures.join('; ')}` }
  return { success: true, received, units }
}

/**
 * Ticked the wrong pile: put this product's units received TODAY by this storekeeper back on the rider's van.
 * Only his own ticks of the day are reversed - older receipts and other people's stay.
 */
export async function undoReceiveProductFromVan(riderId: string, productKey: string) {
  const { error, user, db } = await requireSettler()
  if (!user || !db) return { error }
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const [{ data: rows }, { data: items }, { data: leftovers }] = await Promise.all([
    db.from('deliveries').select('id, products').eq('rider_id', riderId).eq('stock_verified', true).eq('stock_verified_by', user.id).gte('stock_verified_at', since).is('van_confirmed_by', null),
    db.from('deliveries').select('id, return_product').eq('rider_id', riderId).eq('stock_verified', true).eq('stock_verified_by', user.id).gte('stock_verified_at', since).in('sales_type', ['exchange', 'trade_in']),
    db.from('return_collections').select('id, product_name').eq('rider_id', riderId).eq('verified', true).eq('verified_by', user.id).gte('verified_at', since),
  ])
  const { data: backRows } = await db.from('deliveries').select('id, products').eq('rider_id', riderId).eq('reschedule_stock_mode', 'received_back').eq('stock_verified_by', user.id).gte('stock_verified_at', since)
  const backIds = (backRows ?? []).filter((r) => returnMergeKey(r.products) === productKey).map((r) => r.id as string)
  // "Put back" is a person saying the unit IS on the van: it must outlast the whole-van receipt it undoes
  // (lib/stock/van-emptied.ts), so it is recorded the way "cannot find it - he still has it" is.
  const putBackAt = new Date().toISOString()
  if (backIds.length) await db.from('deliveries').update({ stock_out: true, stock_out_at: putBackAt, reschedule_stock_mode: null, stock_verified_at: null, stock_verified_by: null, van_confirmed_by: user.id, van_confirmed_at: putBackAt }).in('id', backIds)
  const deliveryIds = [...(rows ?? []).filter((r) => returnMergeKey(r.products) === productKey), ...(items ?? []).filter((r) => returnMergeKey(r.return_product) === productKey)].map((r) => r.id as string)
  const leftoverIds = (leftovers ?? []).filter((l) => returnMergeKey(l.product_name) === productKey).map((l) => l.id as string)
  if (deliveryIds.length) await db.from('deliveries').update({ stock_verified: false, stock_verified_at: null, stock_verified_by: null }).in('id', deliveryIds)
  if (leftoverIds.length) await db.from('return_collections').update({ verified: false, verified_at: null, verified_by: null }).in('id', leftoverIds)
  for (const p of ['/dashboard/storekeeper/stock-in', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(p)
  return { success: true, undone: deliveryIds.length + leftoverIds.length }
}

/** Put ONE received unit back on the van (from the "Received" list in the product drill-down). */
export async function putReceivedUnitBack(ref: { deliveryId?: string; leftoverId?: string }) {
  const { error, user, db } = await requireSettler()
  if (!user || !db) return { error }
  if (ref.deliveryId) await db.from('deliveries').update({ stock_verified: false, stock_verified_at: null, stock_verified_by: null }).eq('id', ref.deliveryId)
  if (ref.leftoverId) await db.from('return_collections').update({ verified: false, verified_at: null, verified_by: null }).eq('id', ref.leftoverId)
  for (const p of ['/dashboard/storekeeper/stock-in', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(p)
  return { success: true }
}

/**
 * "Cannot find it - the rider still has it": the units stay on his van (shown again tomorrow) and the
 * storekeeper's statement is recorded on each row. Same write as the old returns list's button.
 */
export async function markProductMissingFromVan(riderId: string, productKey: string) {
  const { error, user, db } = await requireSettler()
  if (!user || !db) return { error }
  const now = new Date().toISOString()
  const { deliveryIds, leftoverIds } = await openUnitsOfProduct(db, riderId, productKey)
  if (deliveryIds.length) await db.from('deliveries').update({ van_confirmed_by: user.id, van_confirmed_at: now, reschedule_stock_mode: 'from_van' }).in('id', deliveryIds)
  if (leftoverIds.length) await db.from('return_collections').update({ condition: 'missing_on_van' }).in('id', leftoverIds)
  for (const p of ['/dashboard/storekeeper/stock-in', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(p)
  return { success: true, flagged: deliveryIds.length + leftoverIds.length }
}

/**
 * "Settle van": apply the owner's rule for ONE rider and his next round.
 *
 * Per product: `keep` units stay on the van and are matched to that day's
 * orders (`replacement_from_van = true`, so Stock-out issues nothing for them);
 * `back` units are received into the store (same write as the Verify tick);
 * `issue` units are untouched and appear on Stock-out as usual.
 *
 * Kept rows are closed with `stock_verified = true` + `van_confirmed_by` so the
 * returns list stops asking for them, while the van marker records they never
 * reached the shelf. A follow-up return (client's old item, `return_product`)
 * is never kept: it is not sellable stock.
 */
export async function settleVan(riderId: string, targetDate: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !SETTLE_ROLES.includes(profile.role)) return { error: 'Only the storekeeper or an admin can settle a van' }

  const [carry] = await loadRiderCarryover(db, [riderId], targetDate)
  if (!carry) return { error: 'Rider not found' }
  if (carry.targetDate !== targetDate) return { error: `His next round is ${carry.targetDate}, not ${targetDate}` }

  const now = new Date().toISOString()
  const keepByKey = new Map(carry.lines.map((l) => [l.key, l.keep]))

  // Rows he still holds, in the order we prefer to KEEP them: postponed first
  // (they are literally tomorrow's orders), then leftovers, then cms, then nwd.
  const { data: heldRows } = await db
    .from('deliveries')
    .select('id, products, qty, status, delivery_date, rescheduled_to')
    .eq('rider_id', riderId)
    .not('stock_verified', 'is', true)
    .neq('sales_type', 'refund')
    .not('no_stock', 'is', true)
    .or('status.in.(cms,nwd),and(status.in.(pending,assigned),rescheduled_to.not.is.null,stock_out.eq.true)')
  const { data: leftovers } = await db.from('return_collections').select('id, product_name, qty').eq('rider_id', riderId).eq('verified', false)

  const rank = (r: { status: string; rescheduled_to: string | null; delivery_date: string }) =>
    r.status !== 'cms' && r.status !== 'nwd' && r.rescheduled_to && r.rescheduled_to > r.delivery_date ? 0 : r.status === 'cms' ? 2 : 3
  const units = (q: number | null) => Math.max(1, Number(q) || 0)

  const keptIds: string[] = [], backIds: string[] = [], keptLeftovers: string[] = [], backLeftovers: string[] = []
  const held = [...(heldRows ?? [])].filter((r) => rank(r) !== 3 || r.status === 'nwd').sort((a, b) => rank(a) - rank(b))
  for (const r of held) {
    const key = returnMergeKey(r.products)
    const left = keepByKey.get(key) ?? 0
    if (left >= units(r.qty)) { keptIds.push(r.id); keepByKey.set(key, left - units(r.qty)) } else backIds.push(r.id)
  }
  for (const l of leftovers ?? []) {
    const key = returnMergeKey(l.product_name)
    const left = keepByKey.get(key) ?? 0
    if (left >= units(l.qty)) { keptLeftovers.push(l.id); keepByKey.set(key, left - units(l.qty)) } else backLeftovers.push(l.id)
  }

  // Tomorrow's orders fulfilled from the van: flag as many as the kept units cover.
  const fromVanIds: string[] = []
  const coverByKey = new Map(carry.lines.map((l) => [l.key, l.keep]))
  const { data: tomorrow } = await db
    .from('deliveries')
    .select('id, products, qty, replacement_from_van')
    .eq('rider_id', riderId)
    .eq('active_date', targetDate)
    .in('status', ['pending', 'assigned'])
    .order('rescheduled_to', { ascending: false, nullsFirst: false })
  for (const d of tomorrow ?? []) {
    if (d.replacement_from_van) continue
    const key = returnMergeKey(d.products)
    const left = coverByKey.get(key) ?? 0
    if (left >= units(d.qty)) { fromVanIds.push(d.id); coverByKey.set(key, left - units(d.qty)) }
  }

  // BACK units are NOT ticked here: they stay on the returns list so the storekeeper counts them in
  // product by product (Verify per pile, or "cannot find it" for a shortfall). Settling only decides
  // what stays on the van and what the store must issue.
  // Kept: closed for the returns list, but `van_confirmed_by` + `from_van` say the goods never reached the shelf.
  if (keptIds.length) await db.from('deliveries').update({ stock_verified: true, stock_verified_at: now, stock_verified_by: user.id, van_confirmed_by: user.id, van_confirmed_at: now, reschedule_stock_mode: 'from_van' }).in('id', keptIds)
  if (keptLeftovers.length) await db.from('return_collections').update({ verified: true, verified_at: now, verified_by: user.id, condition: 'kept_on_van' }).in('id', keptLeftovers)
  if (fromVanIds.length) await db.from('deliveries').update({ replacement_from_van: true }).in('id', fromVanIds)

  const summary = {
    onHand: carry.totals.onHand, keep: carry.totals.keep, back: carry.totals.toReturn, issue: carry.totals.toIssue,
    keptRows: keptIds.length, backRows: backIds.length, keptLeftovers: keptLeftovers.length, backLeftovers: backLeftovers.length, fromVanOrders: fromVanIds.length,
    // What still has to be counted in, product by product, on the returns list.
    toValidate: carry.lines.filter((l) => l.toReturn > 0).map((l) => ({ product: l.label, qty: l.toReturn })),
    // Full lines + totals so the panel can keep showing the settled picture after the rows are closed.
    lines: carry.lines, totals: carry.totals,
  }
  const { error } = await db.from('van_settlements').upsert({ rider_id: riderId, target_date: targetDate, settled_by: user.id, settled_at: now, summary }, { onConflict: 'rider_id,target_date' })
  if (error) return { error: error.message }

  for (const p of ['/dashboard/storekeeper/stock-in', '/dashboard/storekeeper/stock-out', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(p)
  return { success: true, summary }
}

/**
 * END OF DAY, ALL VANS (owner, 9 Nov): one button that does what the per-van "Return everything" does for EVERY
 * van, and closes the day's open clients the way a rider would - postponed to the next working day with the
 * usual rule (cut-off floor, same rider, attempt row written), reason "returned with the van - no result entered".
 * Order of operations matters: clients are postponed first (they now need units on the next day), then every van
 * is received in full, so the store issues each next-day list fresh from the shelf.
 */
export async function closeDayReturnEverything(planDay: string) {
  const { error, user, db } = await requireSettler()
  if (!user || !db) return { error }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(planDay)) return { error: 'Pick the day' }
  const { data: lastRow } = await db.from('deliveries').select('active_date').lt('active_date', planDay).not('rider_id', 'is', null).in('status', ['delivered', 'cms']).order('active_date', { ascending: false }).limit(1)
  const roundDay = lastRow?.[0]?.active_date as string | undefined
  if (!roundDay) return { error: 'No round found before that day' }
  // Next working day after the round (Sunday / holidays skipped); the outcome action lifts it further if the
  // cut-off has passed - exactly what happens when a rider postpones.
  const { data: settings } = await db.from('extension_settings').select('holidays').eq('id', 1).single()
  const holidays: { start: string; end?: string }[] = Array.isArray(settings?.holidays) ? settings!.holidays : []
  const next = new Date(`${roundDay}T00:00:00Z`)
  for (let i = 0; i < 14; i++) {
    next.setUTCDate(next.getUTCDate() + 1)
    const d = next.toISOString().slice(0, 10)
    const closed = next.getUTCDay() === 0 || holidays.some((h) => h.start && d >= h.start && d <= (h.end || h.start))
    if (!closed) break
  }
  const nextDay = next.toISOString().slice(0, 10)
  const { recordRoundOutcome } = await import('@/lib/round-outcome-actions')
  // Every open result before the plan day - the round's and any stale one still sitting on an earlier day.
  const { data: open } = await db.from('deliveries').select('id, order_code, customer_name, active_date').lt('active_date', planDay).gte('active_date', '2026-11-03').in('status', ['pending', 'assigned']).not('rider_id', 'is', null).not('no_stock', 'is', true)
  const failures: string[] = []
  let postponed = 0, liftedTo: string | null = null
  for (const o of open ?? []) {
    const r = await recordRoundOutcome(o.id as string, { kind: 'postpone', date: nextDay, note: 'Returned with the van at end of day - no result entered (storekeeper)' }, (o.active_date as string) ?? roundDay)
    if ('error' in r && r.error) failures.push(`${o.customer_name ?? o.order_code}: ${r.error}`)
    else { postponed++; if ('liftedTo' in r && r.liftedTo) liftedTo = r.liftedTo }
  }
  const { data: riders } = await db.from('riders').select('id, name').eq('is_active', true)
  const carry = await loadRiderCarryover(db, (riders ?? []).map((r) => r.id as string), planDay)
  let vans = 0, units = 0
  for (const c of carry) {
    if (c.totals.onHand <= 0) continue
    const r = await receiveAllFromVan(c.riderId, planDay, { force: true })
    if ('error' in r && r.error) failures.push(`${c.riderName}: ${r.error}`)
    else { vans++; units += r.units ?? 0 }
  }
  for (const p of ['/dashboard/storekeeper/stock-in', '/dashboard/storekeeper/stock-out', '/dashboard/storekeeper', '/dashboard/contractors/stock', '/dashboard/contractors/close-round', '/dashboard/riders/stock']) revalidatePath(p)
  return { success: failures.length === 0, roundDay, nextDay: liftedTo ?? nextDay, postponed, vans, units, failures }
}
