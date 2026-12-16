import { matchesProductLabel } from '../product-label'
import { exactProductId } from '../orders/product-identity'
import type { LiveOpeningRow } from './opening-stock'

type Catalogue = Parameters<typeof exactProductId>[1]

// The matrix counts confirmed units only. Report any conflicting source
// labels and links separately without changing the order or issuing stock.
export function checkOpeningProducts(rows: LiveOpeningRow[], catalogue: Catalogue | null) {
  const byId = new Map(catalogue?.map(p => [p.id, p]))
  const warnings = new Map<string, { product: string; ignored: string; linked: string; qty: number; issued: number; riders: Map<string, number> }>()
  let checked = 0, missing = 0, conflicts = 0
  for (const row of rows) {
    if (row.noStock || row.issuedWithoutCall) continue
    const ignored = row.listName?.trim() && !matchesProductLabel(row.product, row.listName) ? row.listName.trim() : ''
    const p = row.productId && byId.get(row.productId)
    let linked = ''
    if (!row.productId) missing += row.qty
    else if (catalogue) {
      if (p && exactProductId(row.product, [p]) === p.id) checked += row.qty
      else {
        conflicts += row.qty
        linked = p ? p.name : 'Unknown item'
      }
    }
    if (!ignored && !linked) continue
    const key = JSON.stringify([row.label, ignored, linked])
    const group = warnings.get(key) ?? { product: row.label || 'Unknown item', ignored, linked, qty: 0, issued: 0, riders: new Map<string, number>() }
    const rider = row.rider || 'Unassigned'
    group.qty += row.qty
    if (row.issued) group.issued += row.qty
    group.riders.set(rider, (group.riders.get(rider) ?? 0) + row.qty)
    warnings.set(key, group)
  }
  return { checked, missing, conflicts, warnings: [...warnings.values()] }
}
