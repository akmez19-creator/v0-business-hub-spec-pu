import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Recount one contractor's `contractor_daily_stock` day from the orders that
 * were on his vans that day. Called after a round outcome is recorded so the
 * opening-stock sheet (expected / delivered / postponed / returning) follows
 * the contractor's own entries.
 *
 * The day's load = orders due that day, plus orders that were due that day and
 * were postponed off it afterwards (they still went out on the van).
 * delivered -> delivered_qty; cms -> returning_qty; postponed or nwd -> postponed_qty.
 * Rows not in the sheet (a product never generated) are left alone.
 */
export async function refreshDailyStockCounts(db: SupabaseClient, contractorId: string, stockDate: string) {
  const { data: riders } = await db.from('riders').select('id').eq('contractor_id', contractorId)
  const riderIds = (riders ?? []).map((r) => r.id)
  if (riderIds.length === 0) return

  const { data: sheet } = await db.from('contractor_daily_stock').select('id, product, expected_qty').eq('contractor_id', contractorId).eq('stock_date', stockDate).eq('source', 'main')
  if (!sheet || sheet.length === 0) return

  // Orders postponed OFF this day: every postponement writes a `delivery_attempts` row for the day it
  // failed, so that history - not `delivery_date` - says which orders were on the van that day.
  // Attributed to the rider who ATTEMPTED them that day, not whoever holds the order now (a postponed order
  // may since have been handed to another van - the unit still left on this contractor's load).
  // Attempt rows WITHOUT a rider are list carry-forwards of orders that were never on a van - not load.
  const { data: attempts } = await db.from('delivery_attempts').select('delivery_id').eq('attempt_date', stockDate).in('rider_id', riderIds)
  const attemptIds = [...new Set((attempts ?? []).map((a) => a.delivery_id as string))]
  const [{ data: due }, { data: movedOff }] = await Promise.all([
    db.from('deliveries').select('products, qty, status, rescheduled_to, delivery_date').in('rider_id', riderIds).eq('active_date', stockDate).neq('status', 'cancelled').neq('sales_type', 'refund'),
    attemptIds.length
      ? db.from('deliveries').select('products, qty, status, rescheduled_to, delivery_date, no_stock').in('id', attemptIds).gt('rescheduled_to', stockDate).in('status', ['pending', 'assigned']).neq('sales_type', 'refund')
      : Promise.resolve({ data: [] as { products: string | null; qty: number | null; status: string; rescheduled_to: string | null; delivery_date: string }[] }),
  ])

  const counts = new Map<string, { delivered: number; postponed: number; returning: number }>()
  const bump = (product: string | null, field: 'delivered' | 'postponed' | 'returning', qty: number | null) => {
    const key = (product || '').trim().toLowerCase()
    if (!key) return
    if (!counts.has(key)) counts.set(key, { delivered: 0, postponed: 0, returning: 0 })
    counts.get(key)![field] += Math.max(1, Number(qty) || 0)
  }
  for (const d of due ?? []) {
    if (d.status === 'delivered' || d.status === 'picked_up') bump(d.products, 'delivered', d.qty)
    else if (d.status === 'cms') bump(d.products, 'returning', d.qty)
    else if (d.status === 'nwd') bump(d.products, 'postponed', d.qty)
  }
  // Never loaded (no stock) = not postponed stock either; it reduces what was actually RECEIVED.
  const noStock = new Map<string, number>()
  for (const d of movedOff ?? []) {
    if ((d as { no_stock?: boolean | null }).no_stock) { const k = (d.products || '').trim().toLowerCase(); noStock.set(k, (noStock.get(k) || 0) + Math.max(1, Number(d.qty) || 0)); continue }
    bump(d.products, 'postponed', d.qty)
  }
  // Units the client did not take (booked 4, took 1): recorded as return_collections for the day.
  const { data: leftovers } = await db.from('return_collections').select('product_name, qty').in('rider_id', riderIds).eq('collection_date', stockDate)
  for (const l of leftovers ?? []) bump(l.product_name, 'returning', l.qty)

  const now = new Date().toISOString()
  await Promise.all(
    sheet.map((row) => {
      const c = counts.get((row.product || '').trim().toLowerCase()) ?? { delivered: 0, postponed: 0, returning: 0 }
      const notLoaded = noStock.get((row.product || '').trim().toLowerCase()) || 0
      return db.from('contractor_daily_stock').update({ delivered_qty: c.delivered, postponed_qty: c.postponed, returning_qty: c.returning, ...(notLoaded ? { received_qty: Math.max(0, Number((row as { expected_qty?: number }).expected_qty ?? 0) - notLoaded) } : {}), updated_at: now }).eq('id', row.id)
    }),
  )
  // A product that moved but was never on the load sheet (client took ANOTHER item from the van, or a leftover
  // of a product not loaded that day) must still appear - with expected 0 - so the over-delivery is visible
  // instead of silently vanishing from the stock picture.
  const onSheet = new Set(sheet.map((r) => (r.product || '').trim().toLowerCase()))
  const missing = [...counts.entries()].filter(([key, c]) => !onSheet.has(key) && (c.delivered || c.postponed || c.returning))
  if (missing.length) {
    const label = (key: string) => [...(due ?? []), ...(movedOff ?? [])].find((d) => (d.products || '').trim().toLowerCase() === key)?.products?.trim() ?? key
    await db.from('contractor_daily_stock').upsert(
      missing.map(([key, c]) => ({ contractor_id: contractorId, stock_date: stockDate, product: label(key), expected_qty: 0, received_qty: 0, is_validated: true, source: 'main', delivered_qty: c.delivered, postponed_qty: c.postponed, returning_qty: c.returning, notes: 'Not on the load sheet - taken from the van / swapped at the door', updated_at: now })),
      { onConflict: 'contractor_id,stock_date,product,source' },
    )
  }
}
