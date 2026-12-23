import { todayInMauritius } from '../business-date'

// This is the recorded product balance. Dates describe the last approval,
// never the freshness of a value subsequently changed by an editor.
export const LOW_STOCK_UNITS = 5
type ShelfProduct = {
  quantity?: number | null
  last_counted_at?: string | null
  has_variants?: boolean | null
}

export type ShelfStatus = {
  kind: 'variants' | 'uncounted' | 'zero' | 'low' | 'recorded'
  quantity: number | null
  countDate: string | null
  label: string
}

export function shelfStatus(p: ShelfProduct): ShelfStatus {
  const stamp = Date.parse(p.last_counted_at || '')
  const countDate = Number.isFinite(stamp) ? todayInMauritius(new Date(stamp)) : null
  const q = p.quantity
  if (p.has_variants) return { kind: 'variants', quantity: null, countDate, label: 'Variants' }
  if (q == null || !Number.isFinite(q) || q < 0 || (q === 0 && !countDate)) {
    return { kind: 'uncounted', quantity: null, countDate, label: 'To count' }
  }
  if (q === 0) return { kind: 'zero', quantity: 0, countDate, label: 'Recorded zero' }
  if (q <= LOW_STOCK_UNITS) return { kind: 'low', quantity: q, countDate, label: 'Low stock' }
  return { kind: 'recorded', quantity: q, countDate, label: 'Recorded' }
}
