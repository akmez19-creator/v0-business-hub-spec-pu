import type { SupabaseClient } from '@supabase/supabase-js'
import { readItemChange, readDeliveryRevision } from '@/lib/stock/item-change'
import { soldFromVan, NOT_LOADED, NOT_ON_PAPER, VAN_SALE, sheetPrintedBefore, SHEET_BASELINE_FROM } from '@/lib/stock/return-check'

/** "CHANGED BY X: booked 2 x Tile Filler Rs 775 -> took 1 x 500G Waterproof Sealer Rs 475" -> what was booked vs taken. */
const revision = readDeliveryRevision

type Row = {
  id: string; order_code: string | null; customer_name: string | null; rider_id: string | null; products: string | null; list_product: string | null; qty: number | null; status: string
  stock_out: boolean | null; stock_verified: boolean | null; reschedule_stock_mode: string | null; rescheduled_to: string | null
  active_date: string; delivered_at: string | null; sales_type: string | null; no_stock: boolean | null; delivery_notes: string | null
}

export type LedgerLine = { loaded: number; delivered: number; cms: number; postponed: number; open: number; notTaken: number; received: number; stillOut: number }
/** One contribution to "loaded", kept so a difference with the printed sheet can be traced to an order. */
export type LedgerTrace = { riderId: string; deliveryId: string | null; orderCode: string | null; customer: string | null; label: string; loaded: number; delivered: number; kind: 'order' | 'sold_from_van' | 'swap_taken' | 'extra_taken' | 'leftover' }

/**
 * ONE DAY of some riders' vans (owner, 4 Nov): loaded that day, delivered that day, LEFT IN VAN = loaded minus
 * delivered, per product with the reason (CMS / postponed / no result), then what the store has since received back
 * and what is still out. Shared by the Returns "By day" table and the print-vs-ledger checks.
 */
export async function computeDayLedger(db: SupabaseClient, riderIds: string[], selected: string): Promise<{ perRider: Map<string, Map<string, LedgerLine>>; trace: LedgerTrace[] }> {
  const perRider = new Map<string, Map<string, LedgerLine>>()
  const trace: LedgerTrace[] = []
  if (!riderIds.length) return { perRider, trace }

  // Orders on these riders' round that day: attempt row dated that day, or active that day, or delivered that day.
  const { data: attempts } = await db.from('delivery_attempts').select('delivery_id, rider_id').eq('attempt_date', selected).in('rider_id', riderIds)
  const attemptRider = new Map((attempts ?? []).map((a) => [a.delivery_id as string, a.rider_id as string]))
  const cols = 'id, order_code, customer_name, rider_id, products, list_product, qty, status, stock_out, stock_verified, reschedule_stock_mode, rescheduled_to, active_date, delivered_at, sales_type, no_stock, delivery_notes'
  // The ROUND DAY is active_date (= rescheduled_to or delivery_date), never delivered_at: results are often typed in
  // the next morning (3 Nov's deliveries were entered at 04:46 on 4 Nov and showed up as 4 Nov).
  const attemptIds = [...attemptRider.keys()]
  const a: Row[] = []
  for (let i = 0; i < attemptIds.length; i += 200) {
    const { data } = await db.from('deliveries').select(cols).in('id', attemptIds.slice(i, i + 200))
    a.push(...((data ?? []) as Row[]))
  }
  const { data: b } = await db.from('deliveries').select(cols).in('rider_id', riderIds).eq('active_date', selected)
  const rows = new Map<string, Row>()
  for (const r of [...a, ...((b ?? []) as Row[])]) if (!rows.has(r.id)) rows.set(r.id, r)
  // Only THESE riders' hand-back lines count here (a verified line on the previous rider says nothing about what
  // this van still holds).
  const rowIds = [...rows.keys()]
  const handBacks: { delivery_id: string; rider_id: string; verified: boolean | null }[] = []
  for (let i = 0; i < rowIds.length; i += 200) {
    const { data } = await db.from('return_collections').select('delivery_id, rider_id, verified').in('delivery_id', rowIds.slice(i, i + 200)).in('rider_id', riderIds)
    handBacks.push(...((data ?? []) as typeof handBacks))
  }
  const backLine = new Map(handBacks.map((h) => [h.delivery_id, !!h.verified]))

  const line = (rid: string, product: string) => {
    if (!perRider.has(rid)) perRider.set(rid, new Map())
    const m = perRider.get(rid)!
    if (!m.has(product)) m.set(product, { loaded: 0, delivered: 0, cms: 0, postponed: 0, open: 0, notTaken: 0, received: 0, stillOut: 0 })
    return m.get(product)!
  }
  // ONE label per product = the LIST name ("500G Waterproof Sealer - B1G1"), as printed on the sheet, even for rows
  // or leftover lines that only carry the raw catalogue name. B1G1 = one unit (one pack) on the sheet and here.
  const listName = new Map<string, string>()
  for (const r of rows.values()) if (r.list_product && r.products) listName.set(r.products.trim().toLowerCase(), r.list_product.trim())
  const labelOf = (raw: string | null | undefined, list?: string | null) => (list?.trim() || listName.get((raw ?? '').trim().toLowerCase()) || (raw ?? '').trim() || '?')
  for (const r of rows.values()) {
    if (r.status === 'cancelled' || r.sales_type === 'refund' || r.no_stock) continue
    const rid = attemptRider.get(r.id) ?? r.rider_id
    if (!rid || !riderIds.includes(rid)) continue
    const deliveredThatDay = r.status === 'delivered' && r.active_date === selected
    // Received back after that round (stock_out now false) still means it was on the sheet and came back.
    const receivedAfterRound = attemptRider.has(r.id) && r.reschedule_stock_mode === 'received_back'
    const onSheet = deliveredThatDay || r.stock_out || r.status === 'cms' || r.status === 'nwd' || backLine.has(r.id) || receivedAfterRound
    if (!onSheet) continue
    const q = Math.max(1, Number(r.qty) || 1)
    const who = { riderId: rid, deliveryId: r.id, orderCode: r.order_code, customer: r.customer_name }
    // SOLD FROM THE VAN to another client (swap / door extra): it left the van as a delivery, it is not a CMS coming back.
    if (soldFromVan(r)) { const label = labelOf(r.products, r.list_product); const l0 = line(rid, label); l0.loaded += q; l0.delivered += q; trace.push({ ...who, label, loaded: q, delivered: q, kind: 'sold_from_van' }); continue }
    const rev = deliveredThatDay ? revision(r.delivery_notes) : null
    if (rev && rev.bookedProduct.toLowerCase() !== rev.tookProduct.toLowerCase()) {
      // SWAP: the booked units come back on their own leftover line; the unit taken came off the van's stock of the
      // other product (already loaded under its own order), so it is a DELIVERY of that product, not a new load.
      // Kavish Sat 7: Mourgen booked Epoxy Chain, took a sealer - the sealer column read 12 loaded for 11 on the van.
      const label = labelOf(rev.tookProduct); const lt = line(rid, label); lt.delivered += rev.tookQty; trace.push({ ...who, label, loaded: 0, delivered: rev.tookQty, kind: 'swap_taken' }); continue
    }
    if (rev && rev.tookQty > rev.bookedQty) {
      // MORE UNITS THAN BOOKED (Coletta: booked 1, took 2): loaded = what was booked; the extra was a van unit.
      const label = labelOf(r.products, r.list_product); const l1 = line(rid, label); l1.loaded += rev.bookedQty; l1.delivered += rev.tookQty; trace.push({ ...who, label, loaded: rev.bookedQty, delivered: rev.tookQty, kind: 'extra_taken' }); continue
    }
    const label = labelOf(r.products, r.list_product)
    const l = line(rid, label)
    l.loaded += q
    trace.push({ ...who, label, loaded: q, delivered: deliveredThatDay ? q : 0, kind: 'order' })
    if (deliveredThatDay) { l.delivered += q; continue }
    // Delivered on a LATER day: that day it was postponed and either came back to the store (received_back, re-issued
    // later - Ouwais' 4 humidifiers on Fri 6 Nov) or stayed on the van. Counted like any postponed unit.
    const postponedOff = r.status === 'delivered' || (!!r.rescheduled_to && r.rescheduled_to > selected)
    if (r.status === 'cms' || r.status === 'nwd') l.cms += q
    else if (postponedOff || r.active_date > selected) l.postponed += q
    else l.open += q
    const cameBack = (r.status === 'cms' && r.stock_verified) || r.reschedule_stock_mode === 'received_back' || backLine.get(r.id) === true
    if (cameBack) l.received += q; else l.stillOut += q
  }

  // Units that were LOADED for an order but did not go to the client: "client took 1 of 2" (not taken) and
  // "client took X instead" (the booked product came back). The order row no longer carries them, the leftover
  // line does - without this the second hat / bucket Kheyur still has never appears on the day.
  const { data: dayLeftovers } = await db.from('return_collections').select('rider_id, product_name, qty, verified, notes, delivery_id').in('rider_id', riderIds).eq('collection_date', selected).or('notes.ilike.%not taken%,notes.ilike.%instead%')
  for (const lo of dayLeftovers ?? []) {
    const rid = lo.rider_id as string
    const q = Math.max(1, Number(lo.qty) || 1)
    // Same label as the order it came from, so "Sun Protection Sleeve" (raw) and "Sun Protection Sleeve - Set of 3"
    // (list name) are one line, not two.
    const src = lo.delivery_id ? rows.get(lo.delivery_id as string) : undefined
    // The leftover carries ITS product: on a swap the source row now names the product TAKEN, not the one coming back.
    const sameAsRow = !!src && (src.products ?? '').trim().toLowerCase() === String(lo.product_name ?? '').trim().toLowerCase()
    const label = labelOf(lo.product_name as string, sameAsRow ? src?.list_product : null)
    const l = line(rid, label)
    l.loaded += q
    l.notTaken += q
    if (lo.verified) l.received += q; else l.stillOut += q
    trace.push({ riderId: rid, deliveryId: (lo.delivery_id as string | null) ?? null, orderCode: src?.order_code ?? null, customer: src?.customer_name ?? null, label, loaded: q, delivered: 0, kind: 'leftover' })
  }
  return { perRider, trace }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// THE PRINTED SHEET IS THE BASELINE (owner, 12 Nov: "By day loaded ... need to be exactly the print out").
//
// The table above rebuilds a past day from the orders' CURRENT state, so it drifted from the paper: an order flagged
// "no stock" days later vanished from the day it really went out, a quantity edited afterwards changed the past, an
// order booked the same morning and answered "not on delivery list" counted as loaded, and re-routing wiped the marks
// that proved a unit had come back (26 units of difference on 10-11 Nov). Every print is already remembered per rider
// (`rider_sheet_issues`), so the last printed sheet of the day is used as the fixed starting point and each line of
// it is then explained by what happened that day.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type SheetLine = {
  /** Units on the printed sheet (null = no sheet saved for that rider and day: figures rebuilt from the orders). */
  sheet: number | null
  loaded: number; delivered: number; cms: number; postponed: number; open: number; notTaken: number
  /** On the paper but not loaded: no stock at the store. */
  notLoaded: number
  /** On the paper but delivered that same day by another rider: it did not go out with this van. */
  removed: number
  /** On the paper, moved in the system after the print, no result that day: it went out and is due back (in `loaded`). */
  moved: number
  /** Not on the paper but handled on the round (delivered, CMS or postponed with the goods). */
  added: number
  /** Delivered to someone with a unit that was already on the van (extra at the door, new client, swap). */
  vanSold: number
  received: number; stillOut: number
}
export type SheetNote = { kind: 'not_loaded' | 'removed' | 'moved' | 'added' | 'van_sale' | 'off_sheet' | 'qty'; orderCode: string | null; customer: string | null; product: string; qty: number; text: string }
export type RiderDay = {
  riderId: string
  hasSheet: boolean
  issueNo: number | null
  issuedAt: string | null
  sheetOrders: number
  lines: Map<string, SheetLine>
  notes: SheetNote[]
  /** Where the units that were not delivered that day are now: "CMS", "due 2026-11-12", "delivered 2026-11-11", "UNRESOLVED". */
  followUp: Map<string, number>
  /** The whole van was received after that round ("Return everything"). */
  fullReceipt: boolean
  /** Units held back BEFORE the print because the store had none (never on the paper, never loaded) - a count only. */
  heldNoStock: number
  /** The orders behind "left in van", and whether each unit is back in the store. */
  leftOrders: LeftOrder[]
}
/** `sold` = this order's unit went to another client from the van (it is neither back nor out). */
export type LeftOrder = { deliveryId: string; product: string; qty: number; back: boolean; sold: boolean }


type FullRow = Row & { created_at: string; stock_out_at: string | null; stock_verified_at: string | null; reschedule_reason: string | null }

export async function computeSheetLedger(db: SupabaseClient, riderIds: string[], day: string, today: string): Promise<Map<string, RiderDay>> {
  const out = new Map<string, RiderDay>()
  if (!riderIds.length) return out
  const { dayLabels } = await import('@/lib/list-labels')

  const [{ data: issues }, { data: attempts }, { data: settlements }] = await Promise.all([
    db.from('rider_sheet_issues').select('rider_id, issue_no, issued_at, orders').eq('sheet_date', day).in('rider_id', riderIds).lt('issued_at', sheetPrintedBefore(day)).order('issue_no', { ascending: false }),
    db.from('delivery_attempts').select('delivery_id, rider_id, status, notes').eq('attempt_date', day).in('rider_id', riderIds),
    db.from('van_settlements').select('rider_id, settled_at, summary').in('rider_id', riderIds).gte('settled_at', `${day}T12:00:00+04:00`),
  ])
  type Printed = { id: string; code: string | null; customer: string | null; product: string; qty: number }
  const latest = new Map<string, { issueNo: number; issuedAt: string; orders: Printed[] }>()
  for (const i of day < SHEET_BASELINE_FROM ? [] : issues ?? []) if (!latest.has(i.rider_id as string)) latest.set(i.rider_id as string, { issueNo: i.issue_no as number, issuedAt: i.issued_at as string, orders: ((i.orders ?? []) as Printed[]) })
  const attemptOf = new Map<string, { status: string; notes: string | null }>()
  for (const a of attempts ?? []) attemptOf.set(`${a.delivery_id}|${a.rider_id}`, { status: a.status as string, notes: (a.notes as string | null) ?? null })
  const fullReceipt = new Set((settlements ?? []).filter((s) => (s.summary as { receivedAll?: boolean } | null)?.receivedAll).map((s) => s.rider_id as string))

  const cols = 'id, order_code, customer_name, rider_id, products, list_product, qty, status, stock_out, stock_out_at, stock_verified, stock_verified_at, reschedule_stock_mode, rescheduled_to, reschedule_reason, active_date, delivered_at, sales_type, no_stock, delivery_notes, created_at'
  const wanted = new Set<string>()
  for (const l of latest.values()) for (const o of l.orders) wanted.add(o.id)
  for (const a of attempts ?? []) wanted.add(a.delivery_id as string)
  const rows = new Map<string, FullRow>()
  const ids = [...wanted]
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('deliveries').select(cols).in('id', ids.slice(i, i + 200))
    for (const r of (data ?? []) as FullRow[]) rows.set(r.id, r)
  }
  const { data: dayRows } = await db.from('deliveries').select(cols).in('rider_id', riderIds).eq('active_date', day)
  for (const r of (dayRows ?? []) as FullRow[]) if (!rows.has(r.id)) rows.set(r.id, r)
  const rowIds = [...rows.keys()]
  const backLines: { delivery_id: string; rider_id: string; verified: boolean | null; collection_date: string }[] = []
  for (let i = 0; i < rowIds.length; i += 200) {
    const { data } = await db.from('return_collections').select('delivery_id, rider_id, verified, collection_date').in('delivery_id', rowIds.slice(i, i + 200)).in('rider_id', riderIds)
    backLines.push(...((data ?? []) as typeof backLines))
  }
  const lineOf = (deliveryId: string, riderId: string) => backLines.filter((b) => b.delivery_id === deliveryId && b.rider_id === riderId && b.collection_date >= day)

  // The names as the sheet prints them ("500G Waterproof Sealer - B1G1").
  const label = dayLabels([...rows.values()])

  const fallbackRiders = riderIds.filter((id) => !latest.has(id))
  const fallback = fallbackRiders.length ? (await computeDayLedger(db, fallbackRiders, day)).perRider : new Map<string, Map<string, LedgerLine>>()

  for (const riderId of riderIds) {
    const printed = latest.get(riderId)
    const lines = new Map<string, SheetLine>()
    const notes: SheetNote[] = []
    const followUp = new Map<string, number>()
    let heldNoStock = 0
    const leftOrders: LeftOrder[] = []
    const line = (product: string) => {
      if (!lines.has(product)) lines.set(product, { sheet: printed ? 0 : null, loaded: 0, delivered: 0, cms: 0, postponed: 0, open: 0, notTaken: 0, notLoaded: 0, removed: 0, moved: 0, added: 0, vanSold: 0, received: 0, stillOut: 0 })
      return lines.get(product)!
    }
    if (!printed) {
      const old = fallback.get(riderId)
      if (!old) continue
      for (const [product, l] of old) Object.assign(line(product), { loaded: l.loaded, delivered: l.delivered, cms: l.cms, postponed: l.postponed, open: l.open, notTaken: l.notTaken, received: l.received, stillOut: l.stillOut })
      out.set(riderId, { riderId, hasSheet: false, issueNo: null, issuedAt: null, sheetOrders: 0, lines, notes, followUp, fullReceipt: fullReceipt.has(riderId), heldNoStock: 0, leftOrders: [] })
      continue
    }

    const whole = fullReceipt.has(riderId)
    const roundNoon = new Date(`${day}T12:00:00+04:00`).getTime()
    /** A unit that stayed on the van that day: is it back in the store? */
    const settle = (l: SheetLine, r: FullRow | undefined, q: number) => {
      const stamp = r?.stock_verified_at ? new Date(r.stock_verified_at).getTime() : 0
      const stampAfterRound = stamp >= roundNoon
      // Still on THIS day's round with no result: a receipt stamp only counts when it is newer than the last time
      // the unit was issued (yesterday's "received back" must not make today's van look returned).
      const openOnItsDay = !!r && r.rider_id === riderId && r.active_date === day && (r.status === 'pending' || r.status === 'assigned')
      const reissuedSince = !!r?.stock_out && !!r.stock_out_at && new Date(r.stock_out_at).getTime() > stamp
      const back = openOnItsDay
        ? whole || (stampAfterRound && !reissuedSince)
        : whole || (!!r && ((r.status === 'cms' && !!r.stock_verified) || stampAfterRound || (r.reschedule_stock_mode === 'received_back' && !stamp) || lineOf(r.id, riderId).some((b) => b.verified) || (r.status === 'delivered' && r.active_date > day)))
      if (back) l.received += q; else l.stillOut += q
      if (r) leftOrders.push({ deliveryId: r.id, product: [...lines.entries()].find(([, v]) => v === l)?.[0] ?? '', qty: q, back, sold: soldFromVan(r) })
    }
    const follow = (r: FullRow | undefined, q: number) => {
      const where = !r ? 'order removed' : r.status === 'cms' ? 'CMS' : r.status === 'cancelled' ? 'cancelled' : r.status === 'delivered' ? `delivered ${r.active_date}` : r.active_date > day ? `due ${r.active_date}` : day < today ? 'UNRESOLVED' : 'no result yet'
      followUp.set(where, (followUp.get(where) ?? 0) + q)
    }
    const who = (o: { code?: string | null; customer?: string | null }, r?: FullRow) => ({ orderCode: r?.order_code ?? o.code ?? null, customer: r?.customer_name ?? o.customer ?? null })

    const printedIds = new Set(printed.orders.map((o) => o.id))
    for (const o of printed.orders) {
      const r = rows.get(o.id)
      const q = Math.max(1, Number(o.qty) || 1)
      const product = label(o.product) || o.product
      const l = line(product)
      l.sheet = (l.sheet ?? 0) + q
      const att = attemptOf.get(`${o.id}|${riderId}`)
      const mine = !!r && r.rider_id === riderId && r.active_date === day
      if (r && mine && r.status === 'delivered') {
        const rev = revision(r.delivery_notes)
        l.loaded += q
        if (rev && rev.bookedProduct.toLowerCase() !== rev.tookProduct.toLowerCase()) {
          // SWAP: the booked units come back; the unit taken came from the van's stock of the other product.
          l.notTaken += q; settle(l, r, q)
          const taken = line(label(rev.tookProduct) || rev.tookProduct)
          taken.delivered += rev.tookQty; taken.vanSold += rev.tookQty
          notes.push({ kind: 'van_sale', ...who(o, r), product: label(rev.tookProduct) || rev.tookProduct, qty: rev.tookQty, text: `took ${rev.tookQty} x ${rev.tookProduct} instead of ${q} x ${product} - the ${product} comes back` })
          continue
        }
        const dq = Math.max(1, Number(r.qty) || 1)
        l.delivered += dq
        if (dq > q) { l.vanSold += dq - q; notes.push({ kind: 'qty', ...who(o, r), product, qty: dq - q, text: `sheet ${q}, client took ${dq} - ${dq - q} extra came from the van` }) }
        if (dq < q) { l.notTaken += q - dq; settle(l, r, q - dq); notes.push({ kind: 'qty', ...who(o, r), product, qty: q - dq, text: `sheet ${q}, delivered ${dq} - ${q - dq} not taken, comes back` }) }
        continue
      }
      if (att && NOT_LOADED.test(att.notes ?? '')) {
        l.notLoaded += q
        notes.push({ kind: 'not_loaded', ...who(o, r), product, qty: q, text: `no stock - ${r && r.active_date > day ? `now due ${r.active_date}` : 'not loaded'}` })
        continue
      }
      if (att) {
        l.loaded += q; l.postponed += q; settle(l, r, q); follow(r, q)
        // Postponed with ANOTHER ITEM for the new day: the unit printed here was on the van and comes back.
        const changed = readItemChange(r?.delivery_notes, day)
        if (changed && (changed.now.product !== changed.was.product || changed.now.qty !== changed.was.qty)) notes.push({ kind: 'qty', ...who(o, r), product, qty: q, text: `postponed - client wants ${changed.now.qty} x ${changed.now.product} next time; the ${q} x ${product} on the van comes back` })
        continue
      }
      if (r && mine && (r.status === 'cms' || r.status === 'nwd')) { l.loaded += q; l.cms += q; settle(l, r, q); follow(r, q); continue }
      if (r && mine && (r.status === 'pending' || r.status === 'assigned')) {
        if (r.no_stock) { l.notLoaded += q; notes.push({ kind: 'not_loaded', ...who(o, r), product, qty: q, text: 'no stock - not loaded' }); continue }
        l.loaded += q; l.open += q; settle(l, r, q); follow(r, q); continue
      }
      // No result that day and no longer on this rider's day: it left the sheet after the print.
      if (r && lineOf(r.id, riderId).length) { l.loaded += q; l.postponed += q; settle(l, r, q); follow(r, q); continue }
      // Another rider delivered it that same day: the unit cannot also have gone out with this one.
      if (r && r.status === 'delivered' && r.active_date === day) {
        l.removed += q
        notes.push({ kind: 'removed', ...who(o, r), product, qty: q, text: 'delivered that day by another rider - did not go out with this van' })
        continue
      }
      // ON THE PAPER, MOVED IN THE SYSTEM AFTERWARDS, NO RESULT THAT DAY. The van is loaded from the paper, so the
      // unit went out and comes back (owner, 12 Nov: Ally's sealer was on Ouwais's sheet of 11 Nov and re-assigned at
      // 12:28, after the vans had left - By day read 4 left, the returns list 3). Never "not loaded".
      l.loaded += q; l.moved += q; settle(l, r, q); follow(r, q)
      const why = !r ? 'order removed' : r.status === 'cancelled' ? 'cancelled' : r.active_date !== day ? `moved to ${r.active_date}` : 'moved to another rider'
      notes.push({ kind: 'moved', ...who(o, r), product, qty: q, text: `${why} after the print, no result that day - it was on the van, due back` })
    }

    // Handled on this rider's round that day but NOT on his paper.
    for (const r of rows.values()) {
      if (printedIds.has(r.id) || r.status === 'cancelled' || r.sales_type === 'refund') continue
      const att = attemptOf.get(`${r.id}|${riderId}`)
      const mine = r.rider_id === riderId && r.active_date === day
      if (!att && !mine) continue
      const q = Math.max(1, Number(r.qty) || 1)
      const product = label(r.products) || (r.products ?? '?')
      const id = { orderCode: r.order_code, customer: r.customer_name }
      const afterPrint = r.created_at > printed.issuedAt
      const text = `${r.delivery_notes ?? ''} ${att?.notes ?? ''}`
      if (mine && r.status === 'delivered') {
        const l = line(product)
        l.delivered += q
        if (afterPrint || VAN_SALE.test(text)) { l.vanSold += q; notes.push({ kind: 'van_sale', ...id, product, qty: q, text: 'sold from the van - not on the sheet' }) }
        else { l.added += q; l.loaded += q; notes.push({ kind: 'added', ...id, product, qty: q, text: 'delivered - was not on the printed sheet' }) }
        continue
      }
      // A result on an order that was never on the paper only counts when nothing says it stayed at the store.
      const neverOut = afterPrint || r.no_stock || NOT_LOADED.test(text) || NOT_ON_PAPER.test(text) || /^client asked for/i.test(att?.notes ?? '') || r.active_date < day || (mine && (r.status === 'pending' || r.status === 'assigned') && !r.stock_out)
      // Held back before the print for lack of stock: the order was never on the paper - counted, not listed.
      if (!afterPrint && r.status !== 'cms' && (r.no_stock || NOT_LOADED.test(text)) && !NOT_ON_PAPER.test(text)) { heldNoStock += q; continue }
      if (neverOut) { notes.push({ kind: 'off_sheet', ...id, product, qty: q, text: afterPrint ? 'booked after the sheet was printed - not loaded' : NOT_ON_PAPER.test(text) ? 'not on the delivery list - not loaded' : 'not on the sheet - not loaded' }); continue }
      const l = line(product)
      l.added += q; l.loaded += q
      if (r.status === 'cms' || r.status === 'nwd') l.cms += q; else if (mine) l.open += q; else l.postponed += q
      settle(l, r, q); follow(r, q)
      notes.push({ kind: 'added', ...id, product, qty: q, text: `${r.status === 'cms' ? 'CMS' : 'result'} entered - was not on the printed sheet` })
    }

    // Units sold from the van came out of what was left: take them off "back / still out" so Left = Back + Out.
    // The same units are taken off the orders behind them (the order whose unit was sold first), so anything that
    // reads the orders - the reconciliation by value - shows the same count as this table.
    for (const [product, l] of lines) {
      let extra = l.received + l.stillOut - Math.max(0, l.loaded - l.delivered)
      if (extra <= 0) continue
      const mine = leftOrders.filter((o) => o.product === product && o.qty > 0)
      for (const o of [...mine.filter((x) => x.sold), ...mine.filter((x) => !x.sold && !x.back), ...mine.filter((x) => !x.sold && x.back)]) {
        if (extra <= 0) break
        const d = Math.min(extra, o.qty, o.back ? l.received : l.stillOut)
        o.qty -= d; extra -= d
        if (o.back) l.received -= d; else l.stillOut -= d
      }
      if (extra > 0) { const a = Math.min(extra, l.stillOut); l.stillOut -= a; extra -= a; l.received -= Math.min(extra, l.received) }
    }
    out.set(riderId, { riderId, hasSheet: true, issueNo: printed.issueNo, issuedAt: printed.issuedAt, sheetOrders: printed.orders.length, lines, notes, followUp, fullReceipt: whole, heldNoStock, leftOrders })
  }
  return out
}
