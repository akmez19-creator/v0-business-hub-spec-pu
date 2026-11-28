import type { SupabaseClient } from '@supabase/supabase-js'
import { buildCarryover, type Carryover, type HeldRow, type NeedRow, type DeliveredRow, type ReceivedRow } from '@/lib/stock-carryover'
import { latestEmptying, latestReturnAt, roundOutAt, stillCarryingPostponedUnit, unitBackInStore, type ReceiptMarks } from '@/lib/stock/van-emptied'
import { sheetPrintedBefore } from '@/lib/stock/return-check'
import { fetchAll } from '@/lib/supabase/fetch-all'

export interface RiderCarryover extends Carryover {
  riderId: string
  riderName: string
  /** Orders of EARLIER rounds still without a result: until 0 the keep / back / issue figures can move. */
  openPrevious: number
  /** Set once the storekeeper pressed "Settle van" for this round. */
  settledAt: string | null
  /** Entries were changed after the settlement - the settled picture needs a re-check. */
  settledStale?: string | null
  /** After settling: how many returning units / products are still not ticked in on the returns list. */
  validation?: { pending: number; products: number } | null
  /** After settling: per product key, units still open on the van (0 = counted in). */
  pendingByKey?: Record<string, number>
  /**
   * Self-check: orders of his last round that were not delivered, yet are neither on the van nor received by
   * the store - a unit the system has lost track of. Empty = every loaded unit is accounted for.
   */
  unaccounted?: { orderCode: string | null; customer: string | null; product: string | null; status: string }[]
}

/**
 * Load what each rider still holds and what he needs next, and net them.
 *
 * HELD = went out, not delivered, not yet received back by the storekeeper:
 *  - status cms / nwd with `stock_verified` not true (the storekeeper's tick is
 *    the only proof the goods are back on the shelf);
 *  - postponed by the rider (rescheduled to a later day than it went out,
 *    still assigned) and not received back;
 *  - leftovers the owner confirmed (client took fewer units / another product),
 *    recorded as unverified `return_collections`.
 * NEED = his orders due on `targetDate` (pending/assigned). A postponed order
 * is in both sets and so nets to "keep".
 *
 * `targetDate` per rider = the first day >= `fromDate` on which he has work;
 * a rider with nothing ahead has NEED = 0 and everything returns.
 *
 * Rider and contractor pages use their session for stock records. `sheetDb` reads private issue snapshots
 * only for visible, caller-scoped riders; only matching order IDs are used as loading evidence.
 */
export async function loadRiderCarryover(db: SupabaseClient, riderIds: string[], fromDate: string, sheetDb: SupabaseClient = db): Promise<RiderCarryover[]> {
  if (riderIds.length === 0) return []

  const [{ data: riders }, { data: settlements }, { data: heldAll }, { data: ahead }, { data: leftovers }] = await Promise.all([
    db.from('riders').select('id, name').in('id', riderIds),
    db.from('van_settlements').select('rider_id, target_date, settled_at, summary').in('rider_id', riderIds).gte('target_date', fromDate),
    db
      .from('deliveries')
      .select('id, order_code, customer_name, delivery_notes, rider_id, products, list_product, qty, status, delivery_date, rescheduled_to, active_date, stock_out, stock_out_at, replacement_from_van, reschedule_stock_mode, stock_verified, stock_verified_at, van_confirmed_by, van_confirmed_at')
      .in('rider_id', riderIds)
      .neq('sales_type', 'refund')
      .not('no_stock', 'is', true)
      .or(`status.in.(cms,nwd),and(status.in.(pending,assigned),stock_out.eq.true)`),
    db
      .from('deliveries')
      .select('id, order_code, customer_name, locality, rider_id, products, list_product, qty, active_date')
      .in('rider_id', riderIds)
      .in('status', ['pending', 'assigned'])
      .gte('active_date', fromDate),
    db
      .from('return_collections')
      .select('id, delivery_id, rider_id, product_name, qty, notes')
      .in('rider_id', riderIds)
      .eq('verified', false),
  ])

  // A "kept on the van" mark (Settle van) closes the unit only for the round it was settled FOR. Once that round is
  // over, the unit's own status decides again: Devika's 4 CMS sealers were kept for Patrice's 4 Nov round, came back
  // CMS once more, and the old mark still hid them from his van (5 Nov). A plain receipt (no van_confirmed_by) stays closed.
  const muDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Indian/Mauritius' })
  const heldRowsRaw = (heldAll ?? []).filter((d) => !d.stock_verified || (d.van_confirmed_by && d.van_confirmed_at && muDay(d.van_confirmed_at as string) < fromDate))
  const nameOf = new Map((riders ?? []).map((r) => [r.id as string, r.name as string]))
  // Everything that does not depend on the rows above runs in ONE round trip (Returns took 7 s: ~12 sequential queries).
  const lookback = new Date(new Date(`${fromDate}T00:00:00Z`).getTime() - 4 * 86400000).toISOString().slice(0, 10)
  const roundDay0 = new Date(new Date(`${fromDate}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10)
  const since0 = `${roundDay0}T12:00:00+04:00`
  const roundFloor0 = new Date(new Date(`${fromDate}T00:00:00Z`).getTime() - 3 * 86400000).toISOString().slice(0, 10)
  const emptyFloor = new Date(new Date(`${fromDate}T00:00:00Z`).getTime() - 10 * 86400000).toISOString().slice(0, 10)
  const [{ data: prevOpen }, { data: offs }, { data: receivedDeliveries }, { data: receivedLeftovers }, { data: clientItems }, { data: deliveredRecent }, { data: roundAttempts }, { data: emptyings }] = await Promise.all([
    db.from('deliveries').select('rider_id').in('rider_id', riderIds).in('status', ['pending', 'assigned']).lt('active_date', fromDate).gte('active_date', '2026-11-03'),
    db.from('rider_days_off').select('rider_id').eq('off_date', fromDate).in('rider_id', riderIds),
    db.from('deliveries').select('id, rider_id, order_code, customer_name, products, list_product, return_product, sales_type, qty, status, stock_verified_at').in('rider_id', riderIds).eq('stock_verified', true).gte('stock_verified_at', since0).is('van_confirmed_by', null).gte('active_date', roundFloor0),
    db.from('return_collections').select('id, rider_id, product_name, qty, notes, verified_at').in('rider_id', riderIds).eq('verified', true).gte('verified_at', since0).neq('condition', 'kept_on_van').gte('collection_date', roundFloor0),
    db.from('deliveries').select('id, rider_id, order_code, customer_name, return_product, sales_type, active_date').in('rider_id', riderIds).eq('status', 'delivered').in('sales_type', ['exchange', 'trade_in']).not('return_product', 'is', null).not('stock_verified', 'is', true),
    db.from('deliveries').select('rider_id, products, list_product, qty, id, order_code, customer_name, payment_method, amount, delivery_notes, delivered_at, active_date').in('rider_id', riderIds).eq('status', 'delivered').lt('active_date', fromDate).gte('active_date', new Date(new Date(`${fromDate}T00:00:00Z`).getTime() - 7 * 86400000).toISOString().slice(0, 10)),
    db.from('delivery_attempts').select('delivery_id, rider_id, attempt_date').in('rider_id', riderIds).lt('attempt_date', fromDate).gte('attempt_date', lookback),
    // Whole-van receipts ("Return everything"), whatever day they were filed under.
    db.from('van_settlements').select('rider_id, settled_at, received_all:summary->receivedAll').in('rider_id', riderIds).gte('settled_at', `${emptyFloor}T00:00:00+04:00`),
  ])
  const emptiedAt = latestEmptying((emptyings ?? []) as unknown as { rider_id: string; settled_at: string; received_all: unknown }[])
  // Batch readiness: a rider whose previous round still has open entries is not ready to be issued - what he
  // keeps / returns is not final yet. Counted per rider so the storekeeper can prepare the ready vans first.
  const openPreviousOf = new Map<string, number>()
  for (const o of prevOpen ?? []) openPreviousOf.set(o.rider_id as string, (openPreviousOf.get(o.rider_id as string) ?? 0) + 1)
  const openIds = heldRowsRaw.filter((d) => d.status === 'pending' || d.status === 'assigned').map((d) => d.id as string)
  // The unit is with the rider of the LATEST earlier attempt: an order Divesh postponed on 31 Oct that Patrice then
  // carried on 3 Nov is in Patrice's van, not Divesh's.
  const [priorAttempts, { data: handBacks }] = openIds.length
    ? await Promise.all([
      fetchAll((start, end) => db.from('delivery_attempts').select('delivery_id, rider_id, attempt_date, status, notes, created_at').in('delivery_id', openIds).lt('attempt_date', fromDate).not('rider_id', 'is', null).order('attempt_date').order('created_at').order('id').range(start, end)),
      db.from('return_collections').select('delivery_id, rider_id').in('delivery_id', openIds).eq('verified', false),
    ])
    : [[], { data: [] as { delivery_id: string; rider_id: string }[] }]
  // Same day, prefer a recorded outcome to an imported assignment.
  const lastCarrier = new Map<string, string>()
  const lastDay = new Map<string, { date: string; priority: number; status: string; createdAt: string }>()
  const lastPhysicalResult = new Map<string, string>()
  for (const a of priorAttempts) {
    const id = a.delivery_id as string
    const date = a.attempt_date as string
    const status = a.status as string
    const priority = status === 'cms' || status === 'nwd' ? 2 : status !== 'assigned' && !/^(AD list|Rider sheet)/i.test(String(a.notes ?? '')) ? 1 : 0
    if (priority === 2) lastPhysicalResult.set(`${a.rider_id}:${id}`, date)
    const prev = lastDay.get(id)
    if (!prev || date > prev.date || (date === prev.date && priority >= prev.priority)) {
      lastCarrier.set(id, a.rider_id as string)
      lastDay.set(id, { date, priority, status, createdAt: a.created_at as string })
    }
  }
  // A hand-back line for the same order on ANOTHER rider means the unit is on that rider's van (re-route): the
  // order's current rider gets it fresh from the store, so it is not held by him.
  const heldElsewhere = new Map<string, string>()
  for (const h of handBacks ?? []) if (h.delivery_id && h.rider_id) heldElsewhere.set(h.delivery_id as string, h.rider_id as string)
  const carriedBy = (id: string, riderId: string) => lastCarrier.get(id) === riderId && (!heldElsewhere.has(id) || heldElsewhere.get(id) === riderId)
  const offRiderIds = new Set((offs ?? []).map((o) => o.rider_id as string))

  // Units the store has ALREADY received from these vans in the last 36 h - listed in the drill-down so a wrong
  // "Received" tick can be put back on the van.
  // Receipts of THIS round only: from midday Mauritius of the day before `fromDate` (the round was loaded in the
  // morning), never the previous round's returns ticked that morning.

  // The LAST round's deliveries (the day before `fromDate` with results), so a product line can show its whole
  // day: delivered to whom and how paid, next to what came back. Found via attempt/delivery dates per rider.

  // Self-check inputs: each rider's LAST round (latest attempt day before fromDate) and the orders attempted on it.
  const lastRound = new Map<string, string>()
  for (const a of roundAttempts ?? []) { const r = a.rider_id as string; if (!lastRound.has(r) || (a.attempt_date as string) > lastRound.get(r)!) lastRound.set(r, a.attempt_date as string) }
  const roundIds = [...new Set((roundAttempts ?? []).filter((a) => lastRound.get(a.rider_id as string) === a.attempt_date).map((a) => a.delivery_id as string))]
  const returnsByOrder = new Map<string, number>()
  const sheetDays = [...lastRound.values()]
  for (const d of heldRowsRaw) {
    if (d.status !== 'pending' && d.status !== 'assigned') continue
    const returnedAt = latestReturnAt(emptiedAt.get(d.rider_id as string), d)
    if (!returnedAt) continue
    returnsByOrder.set(d.id as string, returnedAt)
    const day = muDay(new Date(returnedAt).toISOString())
    if (day < fromDate) sheetDays.push(day)
  }
  const sheetFloor = sheetDays.sort()[0]
  const [roundOrders, roundLeftovers, roundSheets] = await Promise.all([
    roundIds.length ? db.from('deliveries').select('id, order_code, customer_name, products, list_product, qty, active_date, rider_id, status, no_stock, stock_verified, stock_verified_at, van_confirmed_by, van_confirmed_at, delivery_notes, reschedule_stock_mode, reschedule_reason').in('id', roundIds).then(({ data }) => data ?? []) : [],
    roundIds.length ? db.from('return_collections').select('delivery_id, rider_id').in('delivery_id', roundIds).then(({ data }) => data ?? []) : [],
    sheetFloor && nameOf.size ? fetchAll((start, end) => sheetDb.from('rider_sheet_issues').select('rider_id, sheet_date, issued_at, orders').in('rider_id', [...nameOf.keys()]).gte('sheet_date', sheetFloor).lt('sheet_date', fromDate).order('sheet_date', { ascending: false }).order('issue_no', { ascending: false }).order('id').range(start, end), 100) : [],
  ])
  // "RETURN EVERYTHING" EMPTIES THE VAN (15 Nov, lib/stock/van-emptied.ts): a unit whose last round with this rider
  // was before his whole-van receipt - or that was received on its own since - is on the shelf, not on the van.
  const lastRoundDay = (riderId: string) => lastRound.get(riderId) ?? null
  const backInStore = (riderId: string, roundDay: string | null | undefined, row: ReceiptMarks) => unitBackInStore(roundDay, emptiedAt.get(riderId), row)
  // THE PAPER IS WHAT WENT OUT (owner, 14 Nov): an order on the rider's printed sheet of his last round was loaded, whether or not
  // the store ticked it off the shelf. Tarik's 12 postponed orders of 14 Nov were all on the sheet, none ticked, and showed as
  // "unaccounted" instead of postponed on his van - By day (= the sheet) and this card disagreed.
  const printedOnLastRound = new Map<string, Set<string>>()
  const lastPrintedRoundAt = new Map<string, number>()
  const seenSheets = new Set<string>()
  for (const s of roundSheets) {
    const riderId = s.rider_id as string
    const day = s.sheet_date as string
    const sheetKey = `${riderId}:${day}`
    if (seenSheets.has(sheetKey) || Date.parse(s.issued_at) >= Date.parse(sheetPrintedBefore(day))) continue
    seenSheets.add(sheetKey)
    const ids = ((s.orders ?? []) as { id: string }[]).map((o) => o.id)
    if (lastRound.get(riderId) === day) printedOnLastRound.set(riderId, new Set(ids))
    for (const id of ids) {
      const key = `${riderId}:${id}`
      if (returnsByOrder.has(id) && !lastPrintedRoundAt.has(key)) lastPrintedRoundAt.set(key, roundOutAt(day))
    }
  }
  const attemptedBy = new Map<string, Set<string>>()
  for (const a of roundAttempts ?? []) if (lastRound.get(a.rider_id as string) === a.attempt_date) { const r = a.rider_id as string; if (!attemptedBy.has(r)) attemptedBy.set(r, new Set()); attemptedBy.get(r)!.add(a.delivery_id as string) }

  return riderIds.map((riderId) => {
    // A rider marked NOT WORKING on fromDate hands everything back tonight (owner's rule) - even if an order is
    // already postponed onto a later day for him: the store re-issues it when he actually loads.
    const offDuty = offRiderIds.has(riderId)
    // STOCK FOLLOWS THE ASSIGNMENT OF THE DAY BEING PLANNED (owner, 5 Nov): a rider with no orders assigned on
    // `fromDate` hands EVERYTHING back tonight - even if he has work on a later day (the store re-issues it then).
    // Before, the target was "his next day with any work", so Saqib's van was kept for Saturday over a Friday off.
    const mine = offDuty ? [] : (ahead ?? []).filter((d) => d.rider_id === riderId && d.active_date === fromDate)
    const targetDate = fromDate

    const heldRows: HeldRow[] = []
    for (const d of heldRowsRaw.filter((d) => d.rider_id === riderId)) {
      const ref = { deliveryId: d.id as string, orderCode: d.order_code as string | null, customer: d.customer_name as string | null, note: d.delivery_notes as string | null, date: (d.rescheduled_to ?? d.delivery_date) as string | null }
      if (d.status === 'cms') heldRows.push({ product: d.products, label: d.list_product, qty: d.qty, reason: 'cms', ref })
      else if (d.status === 'nwd') heldRows.push({ product: d.products, label: d.list_product, qty: d.qty, reason: 'nwd', ref })
      // Postponed = moved to a later day than it first went out, and that day is not yet past.
      // Postponed AND actually loaded (stock_out): an order carried forward by the list without ever leaving the
      // store is not on anyone's van.
      // Carried over = loaded AND attempted on an earlier round by this rider. The attempt history is the proof, not
      // the dates: a CMS the owner relisted (Jean Noel Hugues Sansfacon, 4 Nov) has delivery_date = rescheduled_to
      // = the new day, yet the unit is in the van since 3 Nov.
      // ...and ONLY if this rider attempted it on an earlier round. A row handed to him today (re-route, release,
      // keep-stamp) can carry a stock-out tick without the unit being in his van.
      else if (d.stock_out && carriedBy(d.id as string, riderId) && (d.active_date as string) >= fromDate) {
        const id = d.id as string
        const key = `${riderId}:${id}`
        const returnedAt = returnsByOrder.get(id) ?? 0
        const physicalResult = lastPhysicalResult.get(key)
        const loadedAt = Math.max(lastPrintedRoundAt.get(key) ?? 0, physicalResult ? roundOutAt(physicalResult) : 0)
        if (stillCarryingPostponedUnit(d, returnedAt, lastDay.get(id), loadedAt)) heldRows.push({ product: d.products, label: d.list_product, qty: d.qty, reason: 'postponed', ref })
      }
    }
    // Postponed after the round, never ticked out, but printed on his sheet of that round: the unit went out with him.
    const alreadyHeld = new Set(heldRows.map((h) => h.ref?.deliveryId).filter(Boolean) as string[])
    for (const o of roundOrders ?? []) {
      const id = o.id as string
      if (alreadyHeld.has(id) || !printedOnLastRound.get(riderId)?.has(id) || !attemptedBy.get(riderId)?.has(id)) continue
      if (o.rider_id !== riderId || !['pending', 'assigned'].includes(o.status as string) || (o.active_date as string | null) == null || (o.active_date as string) < fromDate) continue
      if (o.no_stock || o.stock_verified || o.reschedule_stock_mode === 'received_back') continue
      if (backInStore(riderId, lastRoundDay(riderId), o)) continue
      if ((roundLeftovers ?? []).some((l) => l.delivery_id === id)) continue
      if (/not loaded|no-stock|no stock/i.test((o.reschedule_reason as string) ?? '') || /sold from .*van|consumed/i.test((o.delivery_notes as string) ?? '')) continue
      heldRows.push({ product: o.products, label: o.list_product, qty: o.qty, reason: 'postponed', ref: { deliveryId: id, orderCode: o.order_code as string | null, customer: o.customer_name as string | null, note: o.delivery_notes as string | null, date: o.active_date as string | null } })
    }
    for (const l of (leftovers ?? []).filter((l) => l.rider_id === riderId)) heldRows.push({ product: l.product_name, qty: l.qty, reason: 'leftover', ref: { deliveryId: (l.delivery_id as string | null) ?? undefined, note: l.notes as string | null } })
    // Client items collected on exchanges / trade-ins: on the van until the store receives them, never re-sold.
    for (const d of (clientItems ?? []).filter((d) => d.rider_id === riderId)) heldRows.push({ product: d.return_product, qty: 1, reason: 'client_item', ref: { deliveryId: d.id as string, orderCode: d.order_code as string | null, customer: d.customer_name as string | null, note: `${d.sales_type} - client's item`, date: d.active_date as string | null } })

    const needRows: NeedRow[] = mine.filter((d) => d.active_date === targetDate).map((d) => ({ product: d.products, label: d.list_product as string | null, qty: d.qty, ref: { deliveryId: d.id as string, orderCode: d.order_code as string | null, customer: d.customer_name as string | null, locality: d.locality as string | null } }))

    const mineDelivered = (deliveredRecent ?? []).filter((d) => d.rider_id === riderId)
    const lastRound = mineDelivered.map((d) => d.active_date as string).sort().reverse()[0]
    const deliveredRows: DeliveredRow[] = mineDelivered
      .filter((d) => d.active_date === lastRound)
      .map((d) => ({ product: d.products, label: d.list_product as string | null, qty: d.qty, ref: { deliveryId: d.id as string, orderCode: d.order_code as string | null, customer: d.customer_name as string | null, payment: d.payment_method as string | null, amount: d.amount == null ? null : Number(d.amount), note: d.delivery_notes as string | null } }))
    const receivedRows: ReceivedRow[] = [
      ...(receivedDeliveries ?? []).filter((d) => d.rider_id === riderId).map((d) => ({ product: ['exchange', 'trade_in'].includes(d.sales_type as string) && d.status === 'delivered' ? d.return_product : d.products, label: d.list_product as string | null, qty: d.qty, ref: { deliveryId: d.id as string, orderCode: d.order_code as string | null, customer: d.customer_name as string | null, at: d.stock_verified_at as string | null, reason: d.status as string } })),
      ...(receivedLeftovers ?? []).filter((l) => l.rider_id === riderId).map((l) => ({ product: l.product_name, qty: l.qty, ref: { leftoverId: l.id as string, at: l.verified_at as string | null, reason: 'leftover', customer: null, orderCode: null } })),
    ]
    const live = buildCarryover(heldRows, needRows, targetDate, deliveredRows, receivedRows)
    const heldIds = new Set(heldRows.map((h) => h.ref?.deliveryId).filter(Boolean) as string[])
    const unaccounted = (roundOrders ?? [])
      .filter((o) => attemptedBy.get(riderId)?.has(o.id as string))
      .filter((o) => !['delivered', 'cancelled'].includes(o.status as string) && !o.no_stock && !o.stock_verified && !heldIds.has(o.id as string))
      .filter((o) => !(roundLeftovers ?? []).some((l) => l.delivery_id === o.id))
      // A postponed order whose unit the store already took back is accounted for (11 Nov: after "Return everything"
      // every postponed client of the round showed as "unaccounted" - 208 false alarms on 8 vans).
      .filter((o) => o.reschedule_stock_mode !== 'received_back')
      // ...and so is one whose van was received in full since, even when its own mark was rewritten by another screen.
      .filter((o) => !backInStore(riderId, lastRoundDay(riderId), o))
      // Never loaded that day (no stock at the store): there is no unit to account for.
      .filter((o) => !/not loaded|no-stock|no stock/i.test((o.reschedule_reason as string) ?? ''))
      .filter((o) => !/sold from .*van|consumed/i.test((o.delivery_notes as string) ?? ''))
      .map((o) => ({ orderCode: o.order_code as string | null, customer: o.customer_name as string | null, product: o.products as string | null, status: o.status as string }))
    const settlement = (settlements ?? []).find((x) => x.rider_id === riderId && x.target_date === targetDate)
    // Once settled, the kept/back rows are closed, so the live picture empties out:
    // show the settled picture instead (it is what the storekeeper acted on).
    if (settlement?.summary?.lines && settlement.summary.totals) {
      // Still-unverified units on this rider = the back units not yet counted in (kept ones were closed at settlement).
      const pendingUnits = live.totals.onHand
      const pendingProducts = live.lines.filter((l) => l.onHand > 0).length
      const pendingByKey = Object.fromEntries(live.lines.map((l) => [l.key, l.onHand]))
      // The snapshot is frozen at settlement; what the store has received since is live - merge it in so the
      // drill-down shows "Received by the store" with Put back on settled vans too.
      const liveByKey = new Map(live.lines.map((l) => [l.key, l]))
      settlement.summary.lines = (settlement.summary.lines as typeof live.lines).map((l) => ({ ...l, receivedRows: liveByKey.get(l.key)?.receivedRows ?? [], heldRows: liveByKey.get(l.key)?.heldRows ?? l.heldRows ?? [] }))
      // What the next round NEEDS keeps moving after the settlement (orders added, moved, postponed): needs and issue are
      // live; van / keep / back stay as settled (11 Nov: the queue said "needs 74" for a rider who by then needed 116).
      const keptUnits = Number(settlement.summary.totals.keep) || 0
      settlement.summary.totals = { ...settlement.summary.totals, needed: live.totals.needed, toIssue: Math.max(0, live.totals.needed - keptUnits) }
      return { riderId, riderName: nameOf.get(riderId) ?? 'Rider', openPrevious: openPreviousOf.get(riderId) ?? 0, settledAt: settlement.settled_at, settledStale: settlement.summary.stale ? (settlement.summary.staleReason as string) ?? 'changed after settlement' : null, validation: { pending: pendingUnits, products: pendingProducts }, pendingByKey, unaccounted, targetDate, lines: settlement.summary.lines, totals: settlement.summary.totals, nothingAssigned: settlement.summary.totals.needed === 0 }
    }
    return { riderId, riderName: nameOf.get(riderId) ?? 'Rider', openPrevious: openPreviousOf.get(riderId) ?? 0, settledAt: null, unaccounted, ...live }
  })
}
