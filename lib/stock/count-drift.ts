import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { productTextCandidates } from '../orders/order-lines'
import { returnMergeKey } from '../returns-merge'
import { incomingToStore, outgoingQty, stripReturnCount } from '../stock-direction'
import { fetchAll } from '../supabase/fetch-all'

export type CountWarning = {
  token: string
  items: { id: string; name: string; counted: number; reasons: string[] }[]
}

type Product = {
  name: string; quantity: number | null; last_counted_at: string | null
  product_variants?: { attribute_value: string }[] | null
}
type Line = {
  id: string; product_id: string; created_at: string; system_qty: number; counted_qty: number
  products: Product | Product[] | null
}
type Delivery = {
  id: string; product_id: string | null; products: string | null; qty: number | null
  status: string; sales_type: string | null; return_product: string | null
  stock_out: boolean; stock_out_at: string | null; replacement_from_van: boolean; van_qty: number | null
  stock_verified: boolean; stock_verified_at: string | null; van_confirmed_by: string | null
  reschedule_stock_mode: string | null
}
type Collection = { id: string; product_name: string; verified_at: string; condition: string | null; qty: number }
type Movement = { id: string; product_id: string; created_at: string; quantity: number; movement_type: string }

// Signals to recheck, never a calculated adjustment. An issue and a return can
// refer to the same parcel. Each line has its own start time, even over midnight.
export function countWarning(countId: string, lines: Line[], deliveries: Delivery[], returns: Collection[], movements: Movement[]): CountWarning | null {
  const byName = new Map<string, Set<string>>()
  const byId = new Map(lines.map(line => {
    const product = Array.isArray(line.products) ? line.products[0] : line.products
    if (!product?.name || !Number.isFinite(Date.parse(line.created_at))) throw new Error('Incomplete stock count')
    if (product.last_counted_at && !Number.isFinite(Date.parse(product.last_counted_at))) throw new Error('Invalid count time')
    const names = [product.name, ...(product.product_variants ?? []).map(v => product.name + ' - ' + v.attribute_value)]
    for (const name of names) {
      const key = returnMergeKey(name)
      const ids = byName.get(key) ?? new Set<string>()
      ids.add(line.product_id)
      byName.set(key, ids)
    }
    return [line.product_id, { line, product, events: [] as string[], reasons: new Set<string>() }]
  }))

  // Historical rows can have only a name. A conflicting ID and exact label
  // are both worth checking. Never infer a movement from a partial name.
  function record(at: string | null, id: string | null, text: string | null, reason: string, event: unknown) {
    if (!at) return
    if (!Number.isFinite(Date.parse(at))) throw new Error('Invalid stock activity time')
    const ids = new Set(id ? [id] : [])
    for (const part of text?.split(/[,;+]/) ?? []) {
      for (const key of productTextCandidates(stripReturnCount(returnMergeKey(part)))) {
        const matches = byName.get(key)
        if (!matches) continue
        for (const match of matches) ids.add(match)
        break
      }
    }
    for (const key of ids) {
      const item = byId.get(key)
      if (!item || Date.parse(at) <= Date.parse(item.line.created_at)) continue
      item.reasons.add(reason)
      item.events.push(JSON.stringify([at, reason, event]))
    }
  }

  for (const d of deliveries) {
    const issued = outgoingQty(d) - (d.van_qty ?? 0)
    if (d.stock_out && issued > 0) record(d.stock_out_at, d.product_id, d.products, 'Stock issued', [d.id, issued])
    if (d.van_confirmed_by || (!d.stock_verified && d.reschedule_stock_mode !== 'received_back')) continue
    const back = incomingToStore(d)
    // A completed exchange returns the old item. Its product_id is for the replacement.
    const collected = back?.kind === 'collected' && d.return_product
    // A receipt can outlive the unsuccessful attempt after reassignment.
    // Do not invent a receipt for a completed sale or a missed refund.
    if (back || d.reschedule_stock_mode === 'received_back' ||
      (d.sales_type !== 'refund' && d.status !== 'delivered' && d.stock_verified)) {
      record(d.stock_verified_at, collected ? null : d.product_id, back?.product ?? d.products, 'Return recorded', [d.id, d.return_product, d.qty])
    }
  }
  for (const row of returns) {
    if (row.condition === 'kept_on_van' || row.condition === 'sold_from_van') continue
    record(row.verified_at, null, row.product_name, 'Return verified', [row.id, row.qty, row.condition])
  }
  for (const m of movements) record(m.created_at, m.product_id, null, 'Stock movement recorded', m)

  const items: CountWarning['items'] = []
  const fingerprint = createHash('sha256').update(countId)
  for (const { line, product, events, reasons } of byId.values()) {
    const current = product.quantity ?? 0
    if (current !== line.system_qty) reasons.add('Book quantity changed from ' + line.system_qty + ' to ' + current)
    if (product.last_counted_at && Date.parse(product.last_counted_at) > Date.parse(line.created_at)) reasons.add('A newer count was approved')
    // Bind acknowledgement to every submitted value and individual event, even
    // when two different issues produce identical plain-language warnings.
    fingerprint.update(JSON.stringify([line.id, line.product_id, line.created_at, line.counted_qty, line.system_qty,
      product.name, current, product.last_counted_at, events.sort()]))
    if (reasons.size) {
      const details = [...reasons]
      if (events.length > 1) details.push(events.length + ' activity records')
      items.push({ id: line.id, name: product.name, counted: line.counted_qty, reasons: details })
    }
  }
  return items.length ? { token: fingerprint.digest('hex'), items } : null
}

// Called afresh on both approval attempts. The existing SQL function remains
// responsible for the atomic application and the final submitted-status lock.
export async function readCountWarning(db: SupabaseClient, countId: string) {
  const lines = await fetchAll((a,b) => db.from('stock_count_items')
    .select('id,product_id,created_at,system_qty,counted_qty,stock_counts!inner(status),products(name,quantity,last_counted_at,product_variants(attribute_value))')
    .eq('count_id', countId).eq('stock_counts.status', 'submitted').order('id').range(a,b))
  if (!lines.length) throw new Error('No submitted lines to review')
  const since = new Date(Math.min(...lines.map(l => Date.parse(l.created_at)))).toISOString()
  const [deliveries, returns, movements] = await Promise.all([
    fetchAll((a,b) => db.from('deliveries')
      .select('id,product_id,products,qty,status,sales_type,return_product,stock_out,stock_out_at,replacement_from_van,van_qty,stock_verified,stock_verified_at,van_confirmed_by,reschedule_stock_mode')
      .or('stock_out_at.gt.' + since + ',stock_verified_at.gt.' + since).order('id').range(a,b)),
    fetchAll((a,b) => db.from('return_collections').select('id,product_name,verified_at,condition,qty')
      .eq('verified', true).gt('verified_at', since).order('id').range(a,b)),
    fetchAll((a,b) => db.from('stock_movements').select('id,product_id,created_at,quantity,movement_type')
      .not('product_id','is',null).gt('created_at', since).order('id').range(a,b)),
  ])
  if ([lines, deliveries, returns, movements].some(rows => rows.length >= 100_000)) throw new Error('Incomplete movement history')
  return countWarning(countId, lines, deliveries, returns, movements)
}
