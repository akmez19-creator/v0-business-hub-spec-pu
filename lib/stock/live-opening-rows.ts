import { ROUND_CALL_FIELDS, roundCall, type RoundCallOrder } from '../confirmation-calls'
import { dayLabels } from '../list-labels'
import { hasStaleStockOut, hasStoreIssueTick, isPendingReattempt, type RescheduleStockRow } from '../reschedule-stock'
import type { LiveOpeningRow } from './opening-stock'

export const ROUND_ASSIGNABLE_STATUSES = ['pending', 'assigned'] as const
export const ROUND_DISPATCH_FIELDS = `status, sales_type, no_stock, ${ROUND_CALL_FIELDS}` as const
export const OPENING_STOCK_COLUMNS = `id, products, product_id, list_product, qty, rider_id, stock_out, stock_out_at, replacement_from_van, reschedule_stock_mode, van_qty, delivery_date, rescheduled_to, riders(name), ${ROUND_DISPATCH_FIELDS}` as const
export const rolledNoStockFor = (date: string) => `Not loaded on ${date} (no stock at store)%`

type RoundLoadOrder = RoundCallOrder & RescheduleStockRow
export type RoundDispatchOrder = RoundLoadOrder & { sales_type?: string | null; no_stock?: boolean | null }

export function isOpenRoundOrder(order: RescheduleStockRow): boolean {
  return order.status === 'assigned' || order.status === 'pending' || order.status === 'picked_up'
}

export function hasRoundIssue(order: RoundLoadOrder, date: string): boolean {
  return hasStoreIssueTick(order) && !hasStaleStockOut(order, date)
}

export function isCallExcludedFromRound(order: RoundCallOrder): boolean {
  const outcome = roundCall(order)?.outcome
  return outcome === 'cancelled' || outcome === 'wrong_number'
}

export function canDispatchOrder(order: RoundDispatchOrder): boolean {
  if (!isOpenRoundOrder(order) || order.no_stock === true || isCallExcludedFromRound(order)) return false
  return order.sales_type === 'refund' || roundCall(order)?.outcome === 'confirmed'
}

type LoadOrder = RoundDispatchOrder & {
  id: string; product_id?: string | null; products: string | null; list_product: string | null; qty: number | null
  rider_id: string | null; riders: unknown; no_stock: boolean | null
  van_qty: number | null; replacement_from_van: boolean | null
}

export function canPlanRoundStock(order: RoundDispatchOrder): boolean {
  return order.sales_type !== 'refund' && (canDispatchOrder(order) ||
    (order.no_stock !== true && isPendingReattempt(order) && roundCall(order)?.outcome === 'confirmed'))
}

export function canIncludeInLiveLoad(order: RoundDispatchOrder, date: string): boolean {
  // A past handover is stock history, not permission to issue another unit.
  return order.status === 'delivered' || hasRoundIssue(order, date) || canPlanRoundStock(order)
}

export function liveOpeningRows(due: LoadOrder[], rolled: LoadOrder[], liveDate?: string): LiveOpeningRow[] {
  const seen = new Set(due.map((row) => row.id))
  const rows = [...due.filter((row) =>
    (row.status === 'pending' || row.status === 'assigned' || row.status === 'delivered' || isPendingReattempt(row)) &&
    (!liveDate || canIncludeInLiveLoad(row, liveDate) || (row.no_stock && !isCallExcludedFromRound(row))),
  ), ...rolled.filter((row) => !seen.has(row.id) && (!liveDate || !isCallExcludedFromRound(row)))]
  const labelOf = dayLabels(rows)
  return rows.map((order) => {
    const qty = Math.max(1, Number(order.qty) || 1)
    const rider = (Array.isArray(order.riders) ? order.riders[0] : order.riders) as { name?: string } | null
    return {
      productId: order.product_id, listName: order.list_product, issued: !!(liveDate && hasRoundIssue(order, liveDate)),
      product: order.products ?? '', label: labelOf(order.products), qty,
      rider: rider?.name ?? null, riderId: order.rider_id,
      noStock: order.no_stock === true, vanQty: Math.max(0, Math.min(qty, Number(order.van_qty ?? (order.replacement_from_van ? qty : 0)))),
      issuedWithoutCall: !!(liveDate && !order.no_stock && roundCall(order)?.outcome !== 'confirmed'),
    }
  })
}
