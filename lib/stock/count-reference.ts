import { exactProductId } from '../orders/product-identity'
import type { LiveOpeningRow } from './opening-stock'

export type CountCatalogue = Parameters<typeof exactProductId>[1]
export type LoadReference = {
  planned: number; carried: number; issued: number; stillToIssue: number
  priorIssue: number; notLoaded: number
}
export type PriorCount = { day: string; qty: number; approved: string }
export type CountReferences = {
  day: string; today: string; next: string
  load: Record<string, LoadReference> | null
  unresolved: number
  issued: Record<string, number>
  unmatchedIssues: number
  campaigns: { ids: string[]; asOf: string; unmapped: number; partial: boolean; stale: boolean } | null
  history: Record<string, PriorCount[]> | null
}

// Display the same pack units as Opening stock. An issue identifies part of
// that load, never another deduction against the quantity counted on shelves.
export function splitLoad(rows: LiveOpeningRow[], catalogue: CountCatalogue) {
  const load: Record<string, LoadReference> = {}
  let unresolved = 0
  for (const row of rows) {
    const id = exactProductId(row.product, catalogue, row.productId)
    if (!id || (row.productId && id !== row.productId)) {
      unresolved++
      continue
    }
    const item = load[id] ??= { planned: 0, carried: 0, issued: 0, stillToIssue: 0, priorIssue: 0, notLoaded: 0 }
    if (row.noStock) { item.notLoaded += row.qty; continue }
    const carried = Math.max(0, Math.min(row.qty, row.vanQty ?? (row.fromVan ? row.qty : 0)))
    if (row.issuedWithoutCall) { if (row.issued) item.priorIssue += row.qty - carried; continue }
    item.planned += row.qty
    item.carried += carried
    if (row.issued) item.issued += row.qty - carried
    else item.stillToIssue += row.qty - carried
  }
  return { load, unresolved }
}

export function advertisedProducts(rows: { id: string; status?: string }[],
  links: { campaign_id: string; product_id: string | null }[], available: Set<string>) {
  const linked = new Map(links.map(l => [String(l.campaign_id), l.product_id]))
  const ids = new Set<string>(), unknown = new Set<string>()
  for (const c of rows) {
    if (c?.status !== 'ACTIVE') continue
    const id = linked.get(String(c.id))
    if (id && available.has(id)) ids.add(id)
    else unknown.add(String(c.id))
  }
  return { ids: [...ids], unmapped: unknown.size }
}

export function countHistory(rows: {
  product_id: string; counted_qty: number
  stock_counts: { count_date: string; reviewed_at: string; status: string } | { count_date: string; reviewed_at: string; status: string }[]
}[]) {
  const result: Record<string, PriorCount[]> = {}
  for (const row of rows) {
    const s = Array.isArray(row.stock_counts) ? row.stock_counts[0] : row.stock_counts
    if (s?.status !== 'approved' || !s.reviewed_at) continue
    const list = result[row.product_id] ??= []
    list.push({ day: s.count_date, qty: row.counted_qty, approved: s.reviewed_at })
    list.sort((a,b) => Date.parse(b.approved) - Date.parse(a.approved))
    list.length = Math.min(3, list.length)
  }
  return result
}

// A second location is a deliberate addition to the draft, never to old book stock.
export function shelfTotal(value: string, previous?: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null
  const total = Number(value) + (previous ?? 0)
  return Number.isSafeInteger(total) && total >= 0 && total <= 1_000_000 ? total : null
}
