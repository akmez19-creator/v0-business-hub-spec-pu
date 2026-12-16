/**
 * Carry-over stock: what a rider still holds from earlier rounds, netted
 * against what he needs for his next round.
 *
 * Owner's rule (4 Nov 2026): every unit that went out and was NOT delivered is
 * returning stock. If the rider is assigned deliveries on the next day, his
 * opening stock for those new clients is taken FROM what he already carries,
 * and the storekeeper only issues the difference. If he is not assigned,
 * everything comes back to the store.
 *
 * Pure: no React, no DB. The loader in `stock-carryover-data.ts` feeds it and
 * the same panel renders it for the rider, the contractor and the storekeeper,
 * so the three screens cannot disagree.
 */
import { productLabel } from './product-label'
import { returnMergeKey, pickDisplayLabel } from './returns-merge'

/** A unit (or several) the rider physically still has from an earlier round. */
export interface HeldRow {
  product: string | null | undefined
  /** Name as on the AD list ("... - B1G1", "... - Set of 3"); shown instead of the catalogue name when present. */
  label?: string | null
  qty: number | null | undefined
  /** Why it is still with him. */
  reason: 'cms' | 'nwd' | 'postponed' | 'leftover' | 'client_item'
  /** Where it comes from, for the storekeeper's drill-down. */
  ref?: { deliveryId?: string; orderCode?: string | null; customer?: string | null; note?: string | null; date?: string | null }
}

/** A unit he must carry on the target day. */
export interface NeedRow {
  product: string | null | undefined
  label?: string | null
  qty: number | null | undefined
  ref?: { deliveryId?: string; orderCode?: string | null; customer?: string | null; locality?: string | null }
}

/** A unit delivered on the last round (for the per-product drill-down). */
export interface DeliveredRow {
  product: string | null | undefined
  label?: string | null
  qty: number | null | undefined
  ref?: { deliveryId?: string; orderCode?: string | null; customer?: string | null; payment?: string | null; amount?: number | null; note?: string | null }
}

/** A unit already counted in by the store (recent), listed so a wrong tick can be put back. */
export interface ReceivedRow {
  product: string | null | undefined
  label?: string | null
  qty: number | null | undefined
  ref: { deliveryId?: string; leftoverId?: string; orderCode?: string | null; customer?: string | null; at?: string | null; reason?: string | null }
}

export interface CarryoverLine {
  key: string
  label: string
  /** Units still on the van from earlier rounds. */
  onHand: number
  /** Of those: refused (nwd) / client missed (cms) / postponed by the rider / client took fewer than booked. */
  held: { cms: number; nwd: number; postponed: number; leftover: number; client_item: number }
  /** Units needed for the target day. */
  needed: number
  /** Units he keeps on the van because tomorrow's clients want them. */
  keep: number
  /** Units the storekeeper must still issue. */
  toIssue: number
  /** Units that come back to the store. */
  toReturn: number
  /** The rows behind the numbers (held units and next-round needs). */
  heldRows: HeldRow[]
  needRows: NeedRow[]
  /** Units delivered on the last round - completes the product's day picture. */
  delivered: number
  deliveredRows: DeliveredRow[]
  /** Units of this product already received by the store recently (not on the van any more). */
  receivedRows: ReceivedRow[]
}

export interface Carryover {
  targetDate: string
  lines: CarryoverLine[]
  totals: { onHand: number; needed: number; keep: number; toIssue: number; toReturn: number }
  /** True when the rider has no work on the target day: everything returns. */
  nothingAssigned: boolean
}

const units = (q: number | null | undefined) => Math.max(1, Number(q) || 0)

export function buildCarryover(held: HeldRow[], needs: NeedRow[], targetDate: string, delivered: DeliveredRow[] = [], received: ReceivedRow[] = []): Carryover {
  const map = new Map<string, { labels: string[]; held: CarryoverLine['held']; needed: number; heldRows: HeldRow[]; needRows: NeedRow[]; delivered: number; deliveredRows: DeliveredRow[]; receivedRows: ReceivedRow[] }>()
  const slot = (product: string | null | undefined, label?: string | null) => {
    const key = returnMergeKey(product)
    if (!key) return null
    if (!map.has(key)) map.set(key, { labels: [], held: { cms: 0, nwd: 0, postponed: 0, leftover: 0, client_item: 0 }, needed: 0, heldRows: [], needRows: [], delivered: 0, deliveredRows: [], receivedRows: [] })
    const s = map.get(key)!
    // Prefer the list wording (offer + pack size): that is how the storekeeper and riders name the goods.
    s.labels.push(productLabel({ products: product, list_product: label }))
    return s
  }

  for (const h of held) {
    const s = slot(h.product, h.label)
    if (s) { s.held[h.reason] += units(h.qty); s.heldRows.push(h) }
  }
  for (const n of needs) {
    const s = slot(n.product, n.label)
    if (s) { s.needed += units(n.qty); s.needRows.push(n) }
  }
  for (const dl of delivered) {
    const s = slot(dl.product, dl.label)
    if (s) { s.delivered += units(dl.qty); s.deliveredRows.push(dl) }
  }
  for (const rc of received) {
    const s = slot(rc.product, rc.label)
    if (s) s.receivedRows.push(rc)
  }

  const lines: CarryoverLine[] = [...map.entries()].map(([key, s]) => {
    // A client's returned item (exchange / trade-in) is never re-sold from the van: always back.
    const sellable = s.held.cms + s.held.nwd + s.held.postponed + s.held.leftover
    const onHand = sellable + s.held.client_item
    const keep = Math.min(sellable, s.needed)
    return {
      key,
      label: pickDisplayLabel(s.labels),
      onHand,
      held: s.held,
      needed: s.needed,
      keep,
      toIssue: s.needed - keep,
      toReturn: onHand - keep,
      heldRows: s.heldRows,
      needRows: s.needRows,
      delivered: s.delivered,
      deliveredRows: s.deliveredRows,
      receivedRows: s.receivedRows,
    }
  })
    // A product that only has deliveries (nothing on the van, nothing needed) has no stock movement to
    // decide - it stays out of the table; its deliveries still enrich lines that DO move.
    .filter((l) => l.onHand > 0 || l.needed > 0 || l.receivedRows.length > 0)
    // What must move first: returns and issues before lines that simply stay put.
    .sort((a, b) => (b.toReturn + b.toIssue) - (a.toReturn + a.toIssue) || a.label.localeCompare(b.label))

  const totals = lines.reduce(
    (t, l) => ({ onHand: t.onHand + l.onHand, needed: t.needed + l.needed, keep: t.keep + l.keep, toIssue: t.toIssue + l.toIssue, toReturn: t.toReturn + l.toReturn }),
    { onHand: 0, needed: 0, keep: 0, toIssue: 0, toReturn: 0 },
  )

  return { targetDate, lines, totals, nothingAssigned: totals.needed === 0 }
}
