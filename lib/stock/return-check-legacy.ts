import type { SupabaseClient } from '@supabase/supabase-js'
import { returnMergeKey } from '@/lib/returns-merge'
import type { ExpectedLine } from '@/lib/stock/return-check'

// THE RETURNS CHECK AS IT STOOD ON 12 NOV, kept unchanged for the days already closed with it (before Tue 10 Nov):
// their photos, receipts and shortfalls were settled against these exact lists, case by case with the owner.
// From 10 Nov the check reads the printed sheet (lib/stock/return-check.ts). Do not edit - nothing new runs here.

/** A unit that left the van for ANOTHER client (swap / extra at the door): it is not coming back. */
const soldFromVan = (row: { delivery_notes?: string | null; stock_verified?: boolean | null }) => Boolean(row.stock_verified) && /SOLD FROM VAN:|Taken from the van for|taken from the van for|Sold from the van to/i.test(row.delivery_notes ?? '')


/**
 * WHAT SHOULD BE IN THE RETURN PHOTO for a rider's day: every unit that left with him and was NOT delivered that
 * day - CMS, postponed, no result - plus leftovers he reported. Units already received in store before the photo
 * still count (the photo is of the whole hand-back). Grouped per product with the clients behind each unit.
 */
export async function expectedReturnsLegacy(db: SupabaseClient, riderId: string, day: string): Promise<ExpectedLine[]> {
  const { data: attempts } = await db.from('delivery_attempts').select('delivery_id').eq('attempt_date', day).eq('rider_id', riderId)
  const ids = new Set((attempts ?? []).map((a) => a.delivery_id as string))
  const cols = 'id, order_code, customer_name, contact_1, products, list_product, qty, status, active_date, stock_out, no_stock, sales_type, rescheduled_to, reschedule_stock_mode, stock_verified, stock_verified_at, delivered_at, delivery_notes, replacement_from_van, return_product'
  const [{ data: a }, { data: b }, { data: leftovers }] = await Promise.all([
    ids.size ? db.from('deliveries').select(cols).in('id', [...ids]) : Promise.resolve({ data: [] }),
    db.from('deliveries').select(cols).eq('rider_id', riderId).eq('active_date', day),
    db.from('return_collections').select('product_name, qty, notes, delivery_id, condition').eq('rider_id', riderId).eq('collection_date', day).neq('condition', 'sold_from_van'),
  ])
  const rows = new Map<string, NonNullable<typeof a>[number]>()
  for (const r of [...(a ?? []), ...(b ?? [])]) if (!rows.has(r.id as string)) rows.set(r.id as string, r)
  const withHandBackLine = new Set((leftovers ?? []).map((lo) => lo.delivery_id as string | null).filter((id): id is string => !!id))
  const lines = new Map<string, ExpectedLine>()
  const add = (product: string, qty: number, client: ExpectedLine['clients'][number]) => {
    const key = returnMergeKey(product) || product.toLowerCase()
    const line = lines.get(key) ?? { key, product, expected: 0, clients: [] }
    line.expected += qty
    line.clients.push(client)
    lines.set(key, line)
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
    if (r.status === 'cancelled' || r.no_stock || r.sales_type === 'refund') continue
    if (soldFromVan(r)) continue
    // On the round that day (attempt row) and since RECEIVED BACK into the store = it was in the hand-back, even
    // though its stock_out flag is now false. Tarik, Fri 6 Nov: 4 humidifiers ticked Received at 18:02 vanished
    // from the photo's expected list and the owner counted 8 in the boxes, not 4.
    // Both sources count (attempt row that day OR active that day on this rider): Paul Alex, Thu 5 Nov, had no
    // attempt row yet was on Hishaam's sheet and came back.
    const cameBackAlready = r.reschedule_stock_mode === 'received_back'
    // A re-route after the round clears stock_out and writes the rider's hand-back line (Dhookhy, Dheeraj - Patrice,
    // Sat 7): the line is the proof the unit went out with him and comes back.
    const wentOut = r.stock_out || r.status === 'cms' || r.status === 'nwd' || cameBackAlready || withHandBackLine.has(r.id as string)
    if (!wentOut) continue
    if (r.status === 'delivered' && r.active_date === day) continue
    // Delivered on a LATER day: it is in this day's hand-back only if the store received it back that day (then
    // re-issued). Kept on the van and delivered later = never came back = not in the photo.
    if (r.status === 'delivered') {
      // toveeka (Patrice, Thu 5): postponed after the round, re-issued Thursday evening, delivered Friday - the unit
      // was in Thursday's hand-back although no receipt was ticked. Only an explicit "kept on the van" mark says otherwise.
      const keptOnVan = r.reschedule_stock_mode === 'from_van' || r.replacement_from_van === true
      const receivedBackThatDay = (r.reschedule_stock_mode === 'received_back' && !!r.stock_verified_at && r.stock_verified_at.slice(0, 10) >= day && (!r.delivered_at || r.stock_verified_at < r.delivered_at)) || (!keptOnVan && r.reschedule_stock_mode !== 'received_back')
      if (!receivedBackThatDay) continue
    }
    const q = Math.max(1, Number(r.qty) || 1)
    const why = r.status === 'cms' ? 'CMS - client not reached' : r.rescheduled_to && r.rescheduled_to > day ? `postponed to ${r.rescheduled_to}` : r.status === 'pending' || r.status === 'assigned' ? 'no result entered' : r.status
    add((r.list_product ?? r.products ?? '?').trim(), q, { orderCode: r.order_code, customer: r.customer_name, phone: r.contact_1, qty: q, status: r.status, why })
  }
  for (const c of clientItems) add(c.product, c.qty, c.client)
  // CARRIED UNITS THAT CAME BACK THAT EVENING: an order postponed on an EARLIER round whose unit stayed on the van for a
  // later day is not on this day's round, yet when the van is emptied ("Return everything") its unit is in the boxes.
  // 10 Nov: 34 such units came back and the check did not list them. Only units the store actually took back that
  // evening count (received between noon of the day and noon of the next).
  {
    const next = new Date(new Date(`${day}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10)
    const { data: carried } = await db.from('deliveries').select('id, order_code, customer_name, contact_1, products, list_product, qty, active_date, no_stock, sales_type, delivery_notes')
      .eq('rider_id', riderId).in('status', ['pending', 'assigned']).eq('reschedule_stock_mode', 'received_back')
      .gte('stock_verified_at', `${day}T12:00:00+04:00`).lt('stock_verified_at', `${next}T12:00:00+04:00`)
    for (const r of carried ?? []) {
      if (rows.has(r.id as string) || r.no_stock || r.sales_type === 'refund') continue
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
    // Skip only when the source order is itself expected back (its units are already on its line); a leftover of a
    // DELIVERED order (swap: booked units come back; partial: units not taken) IS expected.
    const src = lo.delivery_id ? rows.get(lo.delivery_id as string) : undefined
    if (src && src.status !== 'delivered') continue
    const q = Math.max(1, Number(lo.qty) || 1)
    const f = lo.delivery_id ? foreignBy.get(lo.delivery_id as string) : undefined
    // The order went to another rider and HE delivered it: the unit reached the client, it is not in this van's
    // boxes (Sanjeeta's humidifier: line on Ouwais, delivered by Hishaam on 6 Nov).
    if (f && f.status === 'delivered') continue
    const owner = f ?? src
    add(String(lo.product_name ?? 'Leftover'), q, { orderCode: owner?.order_code ?? null, customer: owner?.customer_name ?? null, phone: owner?.contact_1 ?? null, qty: q, status: 'leftover', why: String(lo.notes ?? 'leftover reported by the rider').replace(/^AK-\d+:?\s*/, '') })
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
