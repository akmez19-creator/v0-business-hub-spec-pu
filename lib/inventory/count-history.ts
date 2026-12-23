import { shelfStatus } from './shelf-status'

type Approval = { count_date: string; reviewed_at: string | null; status: string }
type CountRow = {
  id: string; product_id: string; system_qty: number; counted_qty: number; is_baseline: boolean
  stock_counts: Approval | Approval[] | null
}
export type ApprovalLine = {
  id: string; day: string; approved: string; quantity: number; previous: number | null
}
export type CountHistory = Record<string, ApprovalLine[]>

// A count replaces the previous balance. Never total snapshots or add receipts
// to them. Keep all approved rows for the product, newest approval first.
export function approvalHistory(rows: CountRow[]): CountHistory {
  const history: CountHistory = {}
  for (const row of rows) {
    const session = Array.isArray(row.stock_counts) ? row.stock_counts[0] : row.stock_counts
    if (session?.status !== 'approved' || !session.reviewed_at) continue
    const list = history[row.product_id] ??= []
    list.push({ id: row.id, day: session.count_date, approved: session.reviewed_at,
      quantity: row.counted_qty, previous: row.is_baseline ? null : row.system_qty })
  }
  for (const list of Object.values(history)) {
    list.sort((a, b) => Date.parse(b.approved) - Date.parse(a.approved) || b.id.localeCompare(a.id))
  }
  return history
}

export function exportBalance(p: Parameters<typeof shelfStatus>[0], last: ApprovalLine | undefined) {
  const shelf = shelfStatus(p)
  return {
    'In Store': shelf.quantity ?? '',
    'Last approved quantity': last?.quantity ?? '',
    'Count date': last?.day ?? '',
    'Approval date': shelf.countDate ?? '',
    'Stock Counted': last || shelf.countDate ? 'Yes' : 'No',
  }
}
