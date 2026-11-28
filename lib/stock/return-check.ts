import type { SupabaseClient } from '@supabase/supabase-js'
import { returnMergeKey } from '@/lib/returns-merge'
import { expectedReturnsLegacy } from '@/lib/stock/return-check-legacy'
import { dayLabels } from '@/lib/list-labels'
import { ITEM_CHANGE_LINE, readDeliveryRevision } from '@/lib/stock/item-change'

/**
 * From this day the printed sheet is the baseline of the By-day table and of the returns check. Earlier days were
 * closed and settled with the previous lists and are left exactly as they were.
 */
export const SHEET_BASELINE_FROM = '2026-11-10'

/** A unit that left the van for ANOTHER client (swap / extra at the door): it is not coming back. */
export const soldFromVan = (row: { delivery_notes?: string | null; stock_verified?: boolean | null }) => Boolean(row.stock_verified) && /SOLD FROM VAN:|Taken from the van for|taken from the van for|Sold from the van to/i.test(row.delivery_notes ?? '')

/** Words that say a unit never left the store that day (attempt note, result note). */
export const NOT_LOADED = /not loaded|never loaded|no stock|out of stock|no-stock|rupture|pas de stock/i
/** The rider answered that the order was not on his paper. */
export const NOT_ON_PAPER = /not on (the )?(delivery )?(list|sheet|paper)|not appear on (the )?(paper|list|sheet)|pas sur (la )?liste/i
/** A delivery made with a unit that was already on the van (extra at the door, new client, swap). */
export const VAN_SALE = /sold from (the )?van|extra item sold|van sale|bought from .{0,30}van|taken from the van for/i
/**
 * A saved sheet stands for the paper the rider LEFT WITH only when it was printed before the round. The first saved
 * sheets (Wed 4 Nov) were printed at 19:08 that same evening: they show the end of the day, not the morning load.
 */
export const sheetPrintedBefore = (day: string) => `${day}T16:00:00+04:00`
/** "500G Waterproof Sealer - B1G1" and "500G Waterproof Sealer" are one product. */
const productBase = (v: string) => returnMergeKey(v.replace(/\s*-\s*(b1g1|set of \d+|pack of \d+)\s*$/i, '').trim()) || v.trim().toLowerCase()

export type ExpectedLine = {
  key: string
  product: string
  expected: number
  /**
   * Units in the boxes that were NOT part of that day's load, kept on a line of their own so the product's main line
   * reads exactly like "Left" in the By-day table: carried over from an earlier round, or a client's own item.
   */
  apart?: 'carried' | 'client_item'
  /** Every order unit behind this line: who it was for, so a shortfall can be traced to a client. */
  clients: { orderCode: string | null; customer: string | null; phone: string | null; qty: number; status: string; why: string }[]
}

/**
 * WHAT SHOULD BE IN THE RETURN PHOTO for a rider's day: every unit that left with him and was NOT delivered that
 * day - CMS, postponed, no result - plus leftovers he reported. Units already received in store before the photo
 * still count (the photo is of the whole hand-back). Grouped per product with the clients behind each unit.
 */
export async function expectedReturns(db: SupabaseClient, riderId: string, day: string): Promise<ExpectedLine[]> {
  if (day < SHEET_BASELINE_FROM) return expectedReturnsLegacy(db, riderId, day)
  const { data: attempts } = await db.from('delivery_attempts').select('delivery_id, notes').eq('attempt_date', day).eq('rider_id', riderId)
  const ids = new Set((attempts ?? []).map((a) => a.delivery_id as string))
  const attemptNote = new Map((attempts ?? []).map((a) => [a.delivery_id as string, (a.notes as string | null) ?? '']))
  // THE PRINTED SHEET of that day (last print for this rider), when one was saved: what was really on his paper.
  const { data: issue } = await db.from('rider_sheet_issues').select('issued_at, orders').eq('sheet_date', day).eq('rider_id', riderId).lt('issued_at', sheetPrintedBefore(day)).order('issue_no', { ascending: false }).limit(1).maybeSingle()
  const printed = issue ? new Map(((issue.orders ?? []) as { id: string; qty: number }[]).map((o) => [o.id, Math.max(1, Number(o.qty) || 1)])) : null
  /** The product each order was printed with: what the van carried, even if the order names another item since. */
  const printedProduct = new Map(((issue?.orders ?? []) as { id: string; product?: string | null }[]).filter((o) => o.product).map((o) => [o.id, String(o.product)]))
  const printedAt = (issue?.issued_at as string | undefined) ?? null
  const cols = 'id, order_code, customer_name, contact_1, rider_id, products, list_product, qty, status, active_date, stock_out, no_stock, sales_type, rescheduled_to, reschedule_stock_mode, stock_verified, stock_verified_at, delivered_at, delivery_notes, replacement_from_van, return_product, created_at'
  const [{ data: a }, { data: b }, { data: leftovers }] = await Promise.all([
    ids.size ? db.from('deliveries').select(cols).in('id', [...ids]) : Promise.resolve({ data: [] }),
    db.from('deliveries').select(cols).eq('rider_id', riderId).eq('active_date', day),
    db.from('return_collections').select('product_name, qty, notes, delivery_id, condition, created_at').eq('rider_id', riderId).eq('collection_date', day).neq('condition', 'sold_from_van'),
  ])
  const rows = new Map<string, NonNullable<typeof a>[number]>()
  for (const r of [...(a ?? []), ...(b ?? [])]) if (!rows.has(r.id as string)) rows.set(r.id as string, r)
  // A hand-back line written while the lists were still being shuffled (BEFORE this rider's last print) for an order
  // that is not on his final sheet: the unit changed box in the store, it never left with him. 11 Nov, 02:30: orders
  // moved between Ouwais, Tarik and Divesh after the ticks - 40 units were asked back from vans that never had them.
  const shuffledInStore = (lo: { delivery_id?: unknown; created_at?: unknown }) => !!printed && !!printedAt && !!lo.delivery_id && !printed.has(lo.delivery_id as string) && String(lo.created_at ?? '') <= printedAt
  const withHandBackLine = new Set((leftovers ?? []).filter((lo) => !shuffledInStore(lo)).map((lo) => lo.delivery_id as string | null).filter((id): id is string => !!id))
  // POSTPONED WITH ANOTHER ITEM: the order now names the new item, the hand-back line names what was on the van.
  const bookedUnits = new Map((leftovers ?? []).filter((lo) => lo.delivery_id && ITEM_CHANGE_LINE.test(String(lo.notes ?? ''))).map((lo) => [lo.delivery_id as string, { product: String(lo.product_name ?? ''), qty: Math.max(1, Number(lo.qty) || 1) }]))
  const lines = new Map<string, ExpectedLine>()
  const addedIds = new Set<string>()
  // Hand-back lines of that day already closed because their unit went to another client.
  const { data: closedLines } = await db.from('return_collections').select('delivery_id, product_name, qty').eq('rider_id', riderId).eq('collection_date', day).eq('condition', 'sold_from_van')
  const deliveredCodes = new Set([...rows.values()].filter((r) => r.status === 'delivered' && r.active_date === day && r.order_code).map((r) => r.order_code as string))
  /** Units taken off the expected list because they went to another client, per product. */
  const consumed = new Map<string, number>()
  // ONE LINE PER PRODUCT, NAMED AS ON THE PAPER (owner, 12 Nov: the list showed "500G Waterproof Sealer - B1G1" 6 and
  // "500G Waterproof Sealer" 1 where By day reads 7). Units that were not part of that day's load go on their own line.
  const paperName = dayLabels([...rows.values()] as { products?: string | null; list_product?: string | null }[])
  const APART = { carried: 'carried over from an earlier day', client_item: "client's own item - keep apart" } as const
  const add = (rawProduct: string, qty: number, client: ExpectedLine['clients'][number]) => {
    const apart = client.status === 'carried' ? 'carried' : client.status === 'client_item' ? 'client_item' : undefined
    const named = paperName(rawProduct) || rawProduct
    const product = apart ? `${named} (${APART[apart]})` : named
    const key = returnMergeKey(product) || product.toLowerCase()
    let line = lines.get(key) ?? (apart ? undefined : [...lines.values()].find((l) => !l.apart && productBase(l.product) === productBase(product)))
    if (!line) { line = { key, product, expected: 0, clients: [], ...(apart ? { apart } : {}) }; lines.set(key, line) }
    // Two spellings met: keep the fuller one (the list name carries "- B1G1" / "- Set of 3").
    else if (!apart && product.length > line.product.length) { lines.delete(line.key); line.key = key; line.product = product; lines.set(key, line) }
    line.expected += qty
    line.clients.push(client)
  }
  // CLIENT ITEMS (owner, 11 Nov: "refund, trade-in and the scenarios relevant to that"). An exchange or trade-in
  // DELIVERED that day brings the client's own item back; a refund brings the product itself back. They are in the
  // boxes, so they are in the check - on the product's line, named as the client's item (kept apart, never re-sold).
  const clientItems: { product: string; qty: number; client: ExpectedLine['clients'][number] }[] = []
  for (const r of rows.values()) {
    if (r.status !== 'delivered' || r.active_date !== day) continue
    const kind = r.sales_type === 'exchange' ? 'exchange' : r.sales_type === 'trade_in' ? 'trade-in' : r.sales_type === 'refund' ? 'refund' : null
    if (!kind) continue
    const item = String((kind === 'refund' ? r.return_product ?? r.products : r.return_product) ?? '').replace(/^\s*in\s*:\s*/i, '').trim()
    if (!item) continue
    const q = kind === 'refund' ? Math.max(1, Number(r.qty) || 1) : 1
    clientItems.push({ product: item, qty: q, client: { orderCode: r.order_code, customer: r.customer_name, phone: r.contact_1, qty: q, status: 'client_item', why: `${kind} - the client's own item coming back (keep apart, not for resale)` } })
  }
  for (const r of rows.values()) {
    // THE PAPER IS THE LOAD: an order on this rider's printed sheet went out with him unless that day's own record
    // says it was not loaded. Whatever happened to it afterwards (cancelled, re-routed, flagged) does not change that.
    const onPaper = !!printed && printed.has(r.id as string)
    if ((r.status === 'cancelled' && !onPaper) || r.sales_type === 'refund') continue
    // A "no stock" flag set on a LATER day does not erase the day the unit went out (Avinash's candle: on Patrice's
    // sheet and postponed on the 10th, flagged no stock on the 11th - it had vanished from the 10th).
    const paperResult = !!printed && printed.has(r.id as string) && ids.has(r.id as string) && !NOT_LOADED.test(attemptNote.get(r.id as string) ?? '')
    const heldOnTheDay = !ids.has(r.id as string) && (r.status === 'pending' || r.status === 'assigned')
    if (r.no_stock && !paperResult && !(onPaper && !heldOnTheDay)) continue
    // ITS UNIT WENT TO ANOTHER CLIENT THAT DAY. A CMS row is stamped; a postponed row only carries the note (its
    // van marks are cleared), so the note is read too - but only when the buyer it names was delivered that day,
    // because the note stays on the order after the store re-issues it.
    const soldNote = /SOLD FROM VAN:(.*)$/i.exec((r.delivery_notes as string | null) ?? '')?.[1] ?? ''
    const soldThatDay = !(r.status === 'delivered' && r.active_date === day) && (soldNote.match(/AK-\d+/g) ?? []).some((code) => deliveredCodes.has(code))
    // The stamp sits on the order, whatever day it was made: a unit sold on the 13th was still on the van on the 10th-12th.
    if ((soldFromVan(r) && r.active_date === day) || soldThatDay) {
      const k = productBase(String(r.list_product ?? r.products ?? ''))
      consumed.set(k, (consumed.get(k) ?? 0) + (printed?.get(r.id as string) ?? Math.max(1, Number(r.qty) || 1)))
      continue
    }
    // NEVER LEFT THE STORE THAT DAY (owner, 12 Nov - 11 Nov's check asked for 4 units that were never loaded):
    //  - settled on an EARLIER day (an attempt row dated today written by a date change, the order delivered before);
    //  - the day's own note says not loaded / no stock;
    //  - not on the printed sheet AND booked after the print, or answered "not on delivery list", or only a date change.
    if (r.status === 'delivered' && (r.active_date as string) < day) continue
    const dayNote = attemptNote.get(r.id as string) ?? ''
    if (NOT_LOADED.test(dayNote)) continue
    if (printed && !printed.has(r.id as string)) {
      const text = `${(r.delivery_notes as string | null) ?? ''} ${dayNote}`
      if ((printedAt && (r.created_at as string) > printedAt) || NOT_ON_PAPER.test(text) || NOT_LOADED.test(text) || /^client asked for/i.test(dayNote)) continue
    }
    // On the round that day (attempt row) and since RECEIVED BACK into the store = it was in the hand-back, even
    // though its stock_out flag is now false. Tarik, Fri 6 Nov: 4 humidifiers ticked Received at 18:02 vanished
    // from the photo's expected list and the owner counted 8 in the boxes, not 4.
    // Both sources count (attempt row that day OR active that day on this rider): Paul Alex, Thu 5 Nov, had no
    // attempt row yet was on Hishaam's sheet and came back.
    const cameBackAlready = r.reschedule_stock_mode === 'received_back'
    // A re-route after the round clears stock_out and writes the rider's hand-back line (Dhookhy, Dheeraj - Patrice,
    // Sat 7): the line is the proof the unit went out with him and comes back.
    const wentOut = r.stock_out || r.status === 'cms' || r.status === 'nwd' || cameBackAlready || withHandBackLine.has(r.id as string) || onPaper
    if (!wentOut) continue
    if (r.status === 'delivered' && r.active_date === day) continue
    // Delivered on a LATER day: it is in this day's hand-back only if the store received it back that day (then
    // re-issued). Kept on the van and delivered later = never came back = not in the photo.
    if (r.status === 'delivered') {
      // toveeka (Patrice, Thu 5): postponed after the round, re-issued Thursday evening, delivered Friday - the unit
      // was in Thursday's hand-back although no receipt was ticked. Only an explicit "kept on the van" mark says otherwise.
      const keptOnVan = r.reschedule_stock_mode === 'from_van' || r.replacement_from_van === true
      const receivedBackThatDay = (r.reschedule_stock_mode === 'received_back' && !!r.stock_verified_at && r.stock_verified_at.slice(0, 10) >= day && (!r.delivered_at || r.stock_verified_at < r.delivered_at)) || (!keptOnVan && r.reschedule_stock_mode !== 'received_back')
      // On the paper and not delivered that day = left that day, whatever happened to the unit later.
      if (!receivedBackThatDay && !onPaper) continue
    }
    // The quantity that was on the paper that day (a later edit or "took 2" must not change the past).
    const booked = bookedUnits.get(r.id as string)
    const q = booked?.qty ?? printed?.get(r.id as string) ?? Math.max(1, Number(r.qty) || 1)
    // THE ITEM THAT WAS ON THE VAN: the hand-back line of an item change, else the printed product when the order
    // names another one since - never the item the client asked for next time.
    const onPaperName = printedProduct.get(r.id as string)
    const wasOnVan = booked?.product || (onPaperName && productBase(onPaperName) !== productBase(String(r.products ?? '')) ? onPaperName : null)
    addedIds.add(r.id as string)
    const why = r.status === 'cms' ? 'CMS - client not reached' : r.status === 'delivered' ? `not delivered that day - delivered ${r.active_date}` : r.status === 'cancelled' ? 'cancelled after the round' : (r.active_date as string) > day ? `postponed to ${r.active_date}` : r.status === 'pending' || r.status === 'assigned' ? 'no result entered' : r.status
    add((wasOnVan ?? r.list_product ?? r.products ?? '?').trim(), q, { orderCode: r.order_code, customer: r.customer_name, phone: r.contact_1, qty: q, status: r.status, why: wasOnVan ? `${why} - client wants ${String(r.products ?? 'another item')} next time, this unit comes back` : why })
  }
  // ON THE PAPER, MOVED IN THE SYSTEM AFTERWARDS, NO RESULT THAT DAY (Ally's sealer: on Ouwais's sheet of 11 Nov,
  // re-assigned at 12:28 after the vans had left). It is no longer among this rider's orders of the day, so it is
  // read from the sheet: it went out with him and is due back - the same unit By day counts as left.
  if (printed) {
    const movedIds = [...printed.keys()].filter((id) => !rows.has(id))
    const moved: NonNullable<typeof a>[number][] = []
    for (let i = 0; i < movedIds.length; i += 200) {
      const { data } = await db.from('deliveries').select(cols).in('id', movedIds.slice(i, i + 200))
      moved.push(...(data ?? []))
    }
    for (const r of moved) {
      // Delivered that same day by another rider: it did not go out with this one.
      if (r.status === 'delivered' && r.active_date === day) continue
      const q = printed.get(r.id as string)!
      // Sold from a van that SAME day = gone. A sale on a later day (Arshad's robot: on Tarik's sheet 10-12 Nov, re-routed
      // to Ouwais, whose van sold it on the 13th) leaves the unit on Tarik's van on the earlier days, as By day counts it.
      if (soldFromVan(r) && r.active_date === day) { const k = productBase(String(r.list_product ?? r.products ?? '')); consumed.set(k, (consumed.get(k) ?? 0) + q); continue }
      addedIds.add(r.id as string)
      const where = r.status === 'cancelled' ? 'cancelled' : r.status === 'delivered' ? `delivered ${r.active_date}` : r.active_date !== day ? `moved to ${r.active_date}` : 'moved to another rider'
      // Named as the paper named it: the order may carry another item since (Allison: printed as a Make Up Pen on Tarik's
      // sheet of 11 Nov, changed to an Ice Cube Mold, delivered the 13th) - the unit on the van was the pen.
      add(String(printedProduct.get(r.id as string) ?? r.list_product ?? r.products ?? '?').trim(), q, { orderCode: r.order_code, customer: r.customer_name, phone: r.contact_1, qty: q, status: 'moved', why: `on the printed sheet, ${where} afterwards - no result that day` })
    }
  }
  for (const c of clientItems) add(c.product, c.qty, c.client)
  // PRINTED MORE THAN DELIVERED, with no "not taken" line (Kushal, Thierry 11 Nov: sheet 3 grinders, 1 delivered and
  // nothing recorded for the other 2): the remainder was on the van and comes back.
  if (printed) {
    const withLine = new Set([...(leftovers ?? []), ...(closedLines ?? [])].map((lo) => lo.delivery_id as string | null).filter(Boolean) as string[])
    for (const r of rows.values()) {
      if (r.status !== 'delivered' || r.active_date !== day || !printed.has(r.id as string) || withLine.has(r.id as string)) continue
      // SWAP with no hand-back line (Alvino, Hishaam Sat 7: booked an Ice Tray Mold, took an Ice Cube Mold, and no
      // line was written): the booked item was on the van and comes back.
      const swap = readDeliveryRevision(r.delivery_notes as string | null)
      if (swap && swap.bookedProduct.toLowerCase() !== swap.tookProduct.toLowerCase()) {
        const back = printed.get(r.id as string)!
        add(swap.bookedProduct, back, { orderCode: r.order_code, customer: r.customer_name, phone: r.contact_1, qty: back, status: 'not_taken', why: `took ${swap.tookProduct} instead - the ${swap.bookedProduct} booked comes back` })
        continue
      }
      const rest = printed.get(r.id as string)! - Math.max(1, Number(r.qty) || 1)
      if (rest > 0) add(String(r.list_product ?? r.products ?? '?').trim(), rest, { orderCode: r.order_code, customer: r.customer_name, phone: r.contact_1, qty: rest, status: 'not_taken', why: `sheet ${printed.get(r.id as string)}, delivered ${Math.max(1, Number(r.qty) || 1)} - ${rest} not taken` })
    }
  }
  // CARRIED UNITS THAT CAME BACK THAT EVENING: an order postponed on an EARLIER round whose unit stayed on the van for a
  // later day is not on this day's round, yet when the van is emptied ("Return everything") its unit is in the boxes.
  // 10 Nov: 34 such units came back and the check did not list them. Only units the store actually took back that
  // evening count (received between noon of the day and noon of the next).
  {
    const next = new Date(new Date(`${day}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10)
    const { data: carried } = await db.from('deliveries').select('id, order_code, customer_name, contact_1, products, list_product, qty, active_date, no_stock, sales_type, delivery_notes')
      .eq('rider_id', riderId).in('status', ['pending', 'assigned']).eq('reschedule_stock_mode', 'received_back')
      .gte('stock_verified_at', `${day}T12:00:00+04:00`).lt('stock_verified_at', `${next}T12:00:00+04:00`)
    // The order must have been on THIS rider's van: an earlier round of his own, and no round with anyone that day.
    // (Re-routing changes rider_id: on 12 Nov Divesh's orders went to Ouwais, and 61 units received from Divesh's van
    // on the 11th then showed as carried by Ouwais.)
    const carriedIds = (carried ?? []).map((r) => r.id as string)
    const { data: history } = carriedIds.length ? await db.from('delivery_attempts').select('delivery_id, rider_id, attempt_date').in('delivery_id', carriedIds).lte('attempt_date', day) : { data: [] }
    const hadHisEarlierRound = new Set((history ?? []).filter((h) => h.rider_id === riderId && (h.attempt_date as string) < day).map((h) => h.delivery_id as string))
    const onSomeRoundThatDay = new Set((history ?? []).filter((h) => h.attempt_date === day).map((h) => h.delivery_id as string))
    // ...AND STILL ON IT THAT DAY. A whole-van receipt ("Return everything") since the order's last round put the
    // unit back on the shelf, so it was not riding on the van. Diamond Heart's sealer (Thierry): out on Sat 7, van
    // emptied on the 9th and the 10th, issued again for Thu 12 and taken back at 11:22 that morning - that last
    // receipt fell inside the 11th's window and the list asked for 4 sealers where 3 were on the van (owner, 12 Nov).
    const lastRound = new Map<string, string>()
    for (const h of history ?? []) {
      if (h.rider_id !== riderId || (h.attempt_date as string) >= day) continue
      const id = h.delivery_id as string
      if ((lastRound.get(id) ?? '') < (h.attempt_date as string)) lastRound.set(id, h.attempt_date as string)
    }
    const { data: emptied } = carriedIds.length ? await db.from('van_settlements').select('settled_at, summary').eq('rider_id', riderId).lt('settled_at', `${day}T12:00:00+04:00`) : { data: [] }
    const emptiedAt = (emptied ?? []).filter((s) => (s.summary as { receivedAll?: boolean } | null)?.receivedAll === true).map((s) => new Date(s.settled_at as string).getTime())
    const backSinceLastRound = (id: string) => { const from = new Date(`${lastRound.get(id)}T12:00:00+04:00`).getTime(); return emptiedAt.some((t) => t >= from) }
    for (const r of carried ?? []) {
      if (rows.has(r.id as string) || r.no_stock || r.sales_type === 'refund') continue
      if (!hadHisEarlierRound.has(r.id as string) || onSomeRoundThatDay.has(r.id as string)) continue
      if (backSinceLastRound(r.id as string)) continue
      if (/SOLD FROM VAN:|Sold from the van to|Taken from the van for/i.test((r.delivery_notes as string) ?? '')) continue
      const q = Math.max(1, Number(r.qty) || 1)
      add(String(r.list_product ?? r.products ?? '?').trim(), q, { orderCode: r.order_code as string | null, customer: r.customer_name as string | null, phone: r.contact_1 as string | null, qty: q, status: 'carried', why: `carried on the van for ${r.active_date} - came back that evening` })
    }
  }
  // Hand-back lines of orders that LEFT this van that day (re-routed / reassigned): the order is on another rider
  // now, so it is not in `rows` - fetch it to name the client instead of printing "Leftover".
  const foreignIds = [...new Set((leftovers ?? []).map((lo) => lo.delivery_id as string | null).filter((id): id is string => !!id && !rows.has(id)))]
  const { data: foreign } = foreignIds.length ? await db.from('deliveries').select('id, order_code, customer_name, contact_1, status').in('id', foreignIds) : { data: [] }
  const foreignBy = new Map((foreign ?? []).map((f) => [f.id as string, f]))
  for (const lo of leftovers ?? []) {
    if (shuffledInStore(lo)) continue
    // Its order is already on the list from the printed sheet.
    if (lo.delivery_id && addedIds.has(lo.delivery_id as string)) continue
    // Skip only when the source order is itself expected back (its units are already on its line); a leftover of a
    // DELIVERED order (swap: booked units come back; partial: units not taken) IS expected.
    const src = lo.delivery_id ? rows.get(lo.delivery_id as string) : undefined
    // Already counted on its own line (it was double once the order got delivered on a later day), or not delivered.
    if (src && (addedIds.has(src.id as string) || src.status !== 'delivered')) continue
    // A re-route line of an order this rider then delivered that same day: nothing to hand back.
    if (src && src.status === 'delivered' && src.active_date === day && /re-routed|reassigned|moved to|goods still on|unit still on/i.test(String(lo.notes ?? ''))) continue
    const q = Math.max(1, Number(lo.qty) || 1)
    const f = lo.delivery_id ? foreignBy.get(lo.delivery_id as string) : undefined
    // The order went to another rider and HE delivered it: the unit reached the client, it is not in this van's
    // boxes (Sanjeeta's humidifier: line on Ouwais, delivered by Hishaam on 6 Nov).
    if (f && f.status === 'delivered') continue
    const owner = f ?? src
    add(String(lo.product_name ?? 'Leftover'), q, { orderCode: owner?.order_code ?? null, customer: owner?.customer_name ?? null, phone: owner?.contact_1 ?? null, qty: q, status: 'leftover', why: String(lo.notes ?? 'leftover reported by the rider').replace(/^AK-\d+:?\s*/, '') })
  }
  // DELIVERED BEYOND THE PAPER (extra at the door, "took 2" for 1 booked, a swap, a client added after the print):
  // each such unit came off that day's load. Most are matched to a source when the result is typed (the source is
  // skipped above, or its leftover line is closed); the ones that found no source still left the van - the
  // product's due-back count drops by them, exactly like the By-day table (Vghn took 2 sealers for 1 on Divesh's
  // sheet, 11 Nov: the check still asked for 15 back when 14 could be there).
  if (printed) {
    type DayRow = NonNullable<typeof a>[number]
    const sold = new Map<string, { n: number; buyers: DayRow[] }>()
    const soldAdd = (product: string, n: number, r: DayRow) => { const k = productBase(product); const cur = sold.get(k) ?? { n: 0, buyers: [] as DayRow[] }; cur.n += n; cur.buyers.push(r); sold.set(k, cur) }
    const marked = new Map<string, number>()
    for (const r of rows.values()) {
      if (r.status !== 'delivered' || r.active_date !== day || r.rider_id !== riderId || r.sales_type === 'refund') continue
      const note = (r.delivery_notes as string | null) ?? ''
      const product = String(r.list_product ?? r.products ?? '').trim()
      const dq = Math.max(1, Number(r.qty) || 1)
      const mark = /VAN SALE UNMATCHED (\d+)/.exec(note)
      if (mark) marked.set(productBase(product), (marked.get(productBase(product)) ?? 0) + Math.max(1, Number(mark[1]) || 1))
      const onPaper = printed.get(r.id as string)
      const rev = readDeliveryRevision(note)
      if (onPaper !== undefined) {
        if (rev && rev.bookedProduct.toLowerCase() !== rev.tookProduct.toLowerCase()) soldAdd(rev.tookProduct, rev.tookQty || 1, r)
        else if (dq > onPaper) soldAdd(product, dq - onPaper, r)
      } else if ((printedAt && (r.created_at as string) > printedAt) || VAN_SALE.test(note)) soldAdd(product, dq, r)
    }
    for (const l of closedLines ?? []) { const k = productBase(String(l.product_name ?? '')); consumed.set(k, (consumed.get(k) ?? 0) + Math.max(1, Number(l.qty) || 1)) }
    for (const [k, s] of sold) {
      const open = s.n - (consumed.get(k) ?? 0) - (marked.get(k) ?? 0)
      if (open <= 0) continue
      const line = [...lines.values()].find((l) => productBase(l.product) === k)
      if (!line) continue
      const drop = Math.min(open, line.expected)
      if (drop <= 0) continue
      line.expected -= drop
      const buyer = s.buyers[s.buyers.length - 1]
      line.clients.push({ orderCode: buyer.order_code, customer: buyer.customer_name, phone: buyer.contact_1, qty: -drop, status: 'van_sale', why: `took ${drop} from the van that day (not on the sheet) - not coming back` })
      if (line.expected <= 0) lines.delete(line.key)
    }
  }
  // VAN SALES OF THAT DAY WITH NO MATCHED UNIT (owner, 9 Nov: Khadija's sealer on Patrice's Thursday): the unit
  // came off that day's load, so the product's due-back count drops by it and the buyer is named on the line.
  for (const r of rows.values()) {
    const mark = /VAN SALE UNMATCHED (\d+)/.exec(r.delivery_notes ?? '')
    if (!mark || r.status !== 'delivered') continue
    const n = Math.max(1, Number(mark[1]) || 1)
    // The sale row carries the catalogue name ("500G Waterproof Sealer"); the day's line may carry the LIST name
    // ("500G Waterproof Sealer - B1G1"). Match on the key first, then on the name without its list suffix.
    const base = (v: string) => returnMergeKey(v.replace(/\s*-\s*(b1g1|set of \d+|pack of \d+)\s*$/i, '').trim()) || v.trim().toLowerCase()
    const key = returnMergeKey((r.list_product ?? r.products ?? '').trim()) || (r.products ?? '').toLowerCase()
    const line = lines.get(key) ?? [...lines.values()].find((l) => base(l.product) === base(r.products ?? '')) ?? null
    if (!line) continue
    const drop = Math.min(n, line.expected)
    line.expected -= drop
    line.clients.push({ orderCode: r.order_code, customer: r.customer_name, phone: r.contact_1, qty: -drop, status: 'van_sale', why: `bought ${drop} from the van that day - not coming back` })
    if (line.expected <= 0) lines.delete(line.key)
  }
  return [...lines.values()].sort((x, y) => y.expected - x.expected || x.product.localeCompare(y.product))
}

/**
 * TWO (OR MORE) DAYS IN ONE PICTURE (owner, 9 Nov): a rider hands back Friday's and Saturday's returns together.
 * The expected list is the union over the covered days, each order counted ONCE (a CMS carried from Friday to
 * Saturday is one unit, under its latest reason); anything delivered in the meantime is not expected back.
 */
export async function expectedReturnsBetween(db: SupabaseClient, riderId: string, fromDay: string, toDay: string): Promise<ExpectedLine[]> {
  if (fromDay >= toDay) return expectedReturns(db, riderId, toDay)
  const days: string[] = []
  for (let d = new Date(`${fromDay}T00:00:00Z`); d.toISOString().slice(0, 10) <= toDay; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10))
  const perDay = await Promise.all(days.map((d) => expectedReturns(db, riderId, d)))
  const byOrder = new Map<string, { product: string; client: ExpectedLine['clients'][number]; apart?: ExpectedLine['apart'] }>()
  const leftovers: { product: string; client: ExpectedLine['clients'][number]; apart?: ExpectedLine['apart'] }[] = []
  // Later days overwrite earlier ones for the same order (latest reason wins); leftovers have no order code.
  for (const lines of perDay) for (const line of lines) for (const c of line.clients) {
    if (c.orderCode) byOrder.set(c.orderCode, { product: line.product, client: c, apart: line.apart })
    else leftovers.push({ product: line.product, client: c, apart: line.apart })
  }
  const out = new Map<string, ExpectedLine>()
  const add = (product: string, client: ExpectedLine['clients'][number], apart?: ExpectedLine['apart']) => {
    const key = returnMergeKey(product) || product.toLowerCase()
    const line = out.get(key) ?? { key, product, expected: 0, clients: [], ...(apart ? { apart } : {}) }
    line.expected += client.qty
    line.clients.push(client)
    out.set(key, line)
  }
  for (const { product, client, apart } of byOrder.values()) add(product, client, apart)
  for (const { product, client, apart } of leftovers) add(product, client, apart)
  return [...out.values()].sort((x, y) => y.expected - x.expected || x.product.localeCompare(y.product))
}

export type SeenItem = { name: string; count: number; confidence: number; note?: string }
export type CheckLine = { product: string; expected: number; seen: number; status: 'ok' | 'short' | 'over' | 'unseen'; clients: ExpectedLine['clients'] }

/** Compare what the AI saw with what should be there; a shortfall carries the clients it could concern. */
export function compareReturns(expected: ExpectedLine[], seen: SeenItem[]): { lines: CheckLine[]; extras: SeenItem[] } {
  const norm = (s: string) => returnMergeKey(s) || s.trim().toLowerCase()
  const seenBy = new Map<string, number>()
  const used = new Set<number>()
  seen.forEach((s, i) => { const k = norm(s.name); if (expected.some((e) => e.key === k)) { seenBy.set(k, (seenBy.get(k) ?? 0) + s.count); used.add(i) } })
  const lines: CheckLine[] = expected.map((e) => {
    const n = seenBy.get(e.key) ?? 0
    const status: CheckLine['status'] = n === e.expected ? 'ok' : n === 0 ? 'unseen' : n < e.expected ? 'short' : 'over'
    return { product: e.product, expected: e.expected, seen: n, status, clients: status === 'ok' || status === 'over' ? [] : e.clients }
  })
  const extras = seen.filter((_, i) => !used.has(i) && seen[i].count > 0)
  return { lines, extras }
}
