import type { SupabaseClient } from '@supabase/supabase-js'
import { dayLabels } from '@/lib/list-labels'
import { NOT_LOADED, SHEET_BASELINE_FROM, sheetPrintedBefore } from '@/lib/stock/return-check'

export type OpeningRow = { product: string; label: string; qty: number; rider: string | null; noStock: boolean; fromVan?: boolean; vanQty?: number; issuedWithoutCall?: boolean }
export type LiveOpeningRow = OpeningRow & { riderId: string | null; productId?: string | null; listName?: string | null; issued?: boolean }

/**
 * THE OPENING STOCK OF A PAST DAY IS THE PRINTED SHEET (owner, 12 Nov: "need to be exactly the print-out").
 *
 * The matrix was rebuilt from the orders as they stand NOW, so a past day kept moving: orders delivered on a later
 * day dropped out, orders booked or re-routed afterwards came in, quantities edited since changed the load.
 * Tue 10 Nov read 596 units for 689 printed; Wed 11 Nov read 680 for 624. For a day that is over, each rider's
 * column is now the last sheet printed for him before the round, order for order. Today and the days ahead stay
 * live (the lists are still being prepared); a rider with no saved sheet keeps his live rows.
 */
export async function withPrintedSheets(db: SupabaseClient, date: string, today: string, live: LiveOpeningRow[], riderIds?: string[]): Promise<{ rows: OpeningRow[]; printedAt: string | null }> {
  if (date < SHEET_BASELINE_FROM || date >= today || (riderIds && !riderIds.length)) return { rows: live, printedAt: null }
  let query = db.from('rider_sheet_issues').select('rider_id, issue_no, issued_at, orders').eq('sheet_date', date).lt('issued_at', sheetPrintedBefore(date)).order('issue_no', { ascending: false })
  if (riderIds) query = query.in('rider_id', riderIds)
  const { data: issues } = await query
  type Printed = { id: string; product: string; printedLabel?: string; qty: number }
  const latest = new Map<string, { issuedAt: string; orders: Printed[] }>()
  for (const i of issues ?? []) if (!latest.has(i.rider_id as string)) latest.set(i.rider_id as string, { issuedAt: i.issued_at as string, orders: (i.orders ?? []) as Printed[] })
  if (!latest.size) return { rows: live, printedAt: null }

  const printedRiders = [...latest.keys()]
  const [{ data: riders }, { data: attempts }] = await Promise.all([
    db.from('riders').select('id, name').in('id', printedRiders),
    db.from('delivery_attempts').select('delivery_id, rider_id, notes').eq('attempt_date', date).in('rider_id', printedRiders),
  ])
  const nameOf = new Map((riders ?? []).map((r) => [r.id as string, r.name as string]))
  const notLoaded = new Set((attempts ?? []).filter((a) => NOT_LOADED.test((a.notes as string | null) ?? '')).map((a) => `${a.delivery_id}|${a.rider_id}`))
  // The names as the sheet prints them ("500G Waterproof Sealer - B1G1").
  const ids = [...new Set(printedRiders.flatMap((id) => latest.get(id)!.orders.map((o) => o.id)))]
  const named: { products: string | null; list_product: string | null }[] = []
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('deliveries').select('products, list_product').in('id', ids.slice(i, i + 200))
    named.push(...((data ?? []) as typeof named))
  }
  const labelOf = dayLabels(named)

  const rows: OpeningRow[] = []
  for (const [riderId, sheet] of latest) {
    for (const o of sheet.orders) {
      // One row per NAME ON THE PAPER: two catalogue spellings printed under one name are one line, as on the sheet.
      const label = o.printedLabel || labelOf(o.product) || o.product
      rows.push({ product: label, label, qty: Math.max(1, Number(o.qty) || 1), rider: nameOf.get(riderId) ?? null, noStock: notLoaded.has(`${o.id}|${riderId}`) })
    }
  }
  for (const r of live) if (r.riderId && !latest.has(r.riderId)) rows.push(r)
  const printedAt = [...latest.values()].map((s) => s.issuedAt).sort().at(-1) ?? null
  return { rows, printedAt }
}
