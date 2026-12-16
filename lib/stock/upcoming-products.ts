import { exactProductId } from '../orders/product-identity'
import { matchesProductLabel } from '../product-label'
import { isPendingReattempt } from '../reschedule-stock'

type Scheduled = {
  active_date: string; products: string | null; product_id: string | null; list_product: string | null
  qty: number | null; status: string; delivery_date: string | null; rescheduled_to: string | null
}
type Catalogue = Parameters<typeof exactProductId>[1]

/** One read-only check across scheduled orders, before the confirmation and
 * rider filters used to build a load. No customer information is needed. */
export function upcomingProducts(orders: Scheduled[], catalogue: Catalogue) {
  const days = new Map<string, { orders: number; units: number; linked: number; matchedByName: number; ignored: number; review: number; items: Map<string, { name: string; qty: number }>; totals: Map<string, number> }>()
  const names = new Map(catalogue.map(p => [p.id, p.name]))
  const cache = new Map<string, string | null>()
  for (const row of orders) {
    if (!['assigned', 'pending', 'picked_up'].includes(row.status) && !isPendingReattempt(row)) continue
    const date = row.active_date
    const day = days.get(date) ?? { orders: 0, units: 0, linked: 0, matchedByName: 0, ignored: 0, review: 0, items: new Map<string, { name: string; qty: number }>(), totals: new Map<string, number>() }
    const qty = Math.max(0, Number(row.qty ?? 1))
    day.orders++
    day.units += qty
    const name = row.products?.trim() || ''
    day.totals.set(name, (day.totals.get(name) ?? 0) + qty)
    const key = JSON.stringify([name, row.product_id])
    if (!cache.has(key)) cache.set(key, exactProductId(name, catalogue, row.product_id))
    const match = cache.get(key)
    const reasons: string[] = []
    if (row.list_product?.trim() && !matchesProductLabel(name, row.list_product)) {
      day.ignored += qty
      reasons.push('ignored label “' + row.list_product.trim() + '”')
    }
    if (row.product_id && match === row.product_id) day.linked += qty
    else if (!row.product_id && match) day.matchedByName += qty
    else {
      day.review += qty
      reasons.push(row.product_id ? 'check ID linked to “' + (names.get(row.product_id) ?? 'unknown') + '”' : 'no unique catalogue match')
    }
    if (reasons.length) {
      const detail = (name || 'Missing product name') + ' · ' + reasons.join(' · ')
      day.items.set(detail, { name, qty: (day.items.get(detail)?.qty ?? 0) + qty })
    }
    days.set(date, day)
  }
  return days
}
