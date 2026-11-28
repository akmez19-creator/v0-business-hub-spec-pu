import { CALL_REASONS, callReasonLabel } from './confirmation-calls'
import { REASON_LABELS, recordedCallReason } from './confirmation-tv'
import { SYSTEM_LIVE_FROM } from './business-date'
import { hasStoreIssueTick, type RescheduleStockRow } from './reschedule-stock'

export const CANCELLATION_REVIEW_PATH = '/dashboard/deliveries/cancellations'

export function reviewDay(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= SYSTEM_LIVE_FROM
    && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value ? value : null
}

const reasons = {
  price: CALL_REASONS.cancelled.price,
  timing: CALL_REASONS.cancelled.timing,
  address: CALL_REASONS.cancelled.address,
  product: CALL_REASONS.cancelled.product,
  changed_mind: CALL_REASONS.cancelled.changed_mind,
  correction: 'Order correction or re-entry',
  duplicate: 'Duplicate order',
  stock: 'Out of stock',
  contact: 'Not reachable (order record)',
  other: 'Other — details in the order record',
  unspecified: REASON_LABELS.unspecified,
} as const

type Reason = keyof typeof reasons
export type CancellationCall = { outcome: string; result_reason: string | null; note: string | null; called_at: string | null }
export type CancellationOrder = Pick<RescheduleStockRow, 'replacement_from_van' | 'reschedule_stock_mode'> & {
  id: string; order_code: string | null; status: string; rider_id: string | null; riders?: { name: string } | { name: string }[] | null
  products: string | null; stock_out: boolean | null; no_stock: boolean | null; cancel_reason: string | null; cancelled_at: string | null
  stock_out_at: string | null; picked_up_at: string | null
  order_confirmation_calls: CancellationCall | CancellationCall[] | null
}

export function cancellationCase(order: CancellationOrder, printed: boolean) {
  const lastCall = Array.isArray(order.order_confirmation_calls) ? order.order_confirmation_calls[0] : order.order_confirmation_calls
  const call = lastCall?.outcome === 'cancelled' ? lastCall : null
  if (order.status !== 'cancelled' && !call) return null

  const done = order.status === 'cancelled'
  const open = !done && ['pending', 'assigned'].includes(order.status)
  const assigned = Boolean(order.rider_id)
  const stockMarked = hasStoreIssueTick(order)
  const pickedUp = Boolean(order.picked_up_at)
  const handoverFlag = printed || stockMarked || pickedUp
  const { reason, source } = reasonFor(call, done ? order.cancel_reason : null)
  return {
    id: order.id, code: order.order_code, product: order.products, status: order.status, assigned, open, done, printed, stockMarked, pickedUp,
    handoverFlag, noStock: order.no_stock === true,
    rider: (Array.isArray(order.riders) ? order.riders[0]?.name : order.riders?.name) ?? null,
    stockMarkedAt: stockMarked ? order.stock_out_at : null,
    reason, reasonLabel: reasons[reason], source, callNote: call?.note ?? null,
    callReason: callReasonLabel('cancelled', call?.result_reason) ?? null,
    calledAt: call?.called_at ?? null, orderReason: done ? order.cancel_reason : null, cancelledAt: done ? order.cancelled_at : null,
  }
}

function reasonFor(call: CancellationCall | null, orderReason: string | null): { reason: Reason; source: 'Call selection' | 'Call note' | 'Order cancellation record' | null } {
  const orderText = orderReason?.trim() ?? ''
  if (/^wrong (colour \/ item|details)\s*-\s*re-entered/i.test(orderText)) return { reason: 'correction', source: 'Order cancellation record' }
  if (/^duplicate(?:\b|$)/i.test(orderText)) return { reason: 'duplicate', source: 'Order cancellation record' }
  if (/^out of stock\b/i.test(orderText)) return { reason: 'stock', source: 'Order cancellation record' }
  if (/^client not reachable\b/i.test(orderText)) return { reason: 'contact', source: 'Order cancellation record' }
  if (call) {
    const key = call.result_reason
    if (key === 'not_given') return { reason: 'unspecified', source: 'Call selection' }
    if (key === 'price' || key === 'timing' || key === 'address' || key === 'product' || key === 'changed_mind') return { reason: key, source: 'Call selection' }
    if (/\b(out of stock|no stock|sold out)\b/i.test(call.note ?? '')) return { reason: 'stock', source: 'Call note' }
    const fromNote = recordedCallReason(call.note)
    if (fromNote === 'price' || fromNote === 'timing' || fromNote === 'address' || fromNote === 'product') return { reason: fromNote, source: 'Call note' }
    if (call.note?.trim()) return { reason: 'other', source: 'Call note' }
  }
  if (orderText && !/^client cancel(?:led|s)?(?:\s+on (?:the )?confirmation call)?[.!]?$/i.test(orderText)) {
    return { reason: 'other', source: 'Order cancellation record' }
  }
  return { reason: 'unspecified', source: null }
}

export type CancellationCase = NonNullable<ReturnType<typeof cancellationCase>>
export type CancellationSummary = ReturnType<typeof summarizeCancellationReview>

export function summarizeCancellationReview(cases: CancellationCase[]) {
  const grouped = new Map<Reason, { label: string; open: number; cancelled: number; otherStatus: number }>()
  let open = 0, assigned = 0, checkHandover = 0, stockFlagged = 0, cancelled = 0, otherStatus = 0, delivered = 0
  for (const row of cases) {
    const group = grouped.get(row.reason) ?? { label: row.reasonLabel, open: 0, cancelled: 0, otherStatus: 0 }
    if (row.open) {
      open++
      group.open++
      if (row.assigned) assigned++
      if (row.handoverFlag) checkHandover++
      if (row.noStock) stockFlagged++
    } else if (row.done) {
      cancelled++
      group.cancelled++
    } else {
      otherStatus++
      group.otherStatus++
      if (row.status === 'delivered') delivered++
    }
    grouped.set(row.reason, group)
  }
  const reasons = [...grouped.values()].map(group => ({ ...group, total: group.open + group.cancelled + group.otherStatus }))
    .sort((a, b) => b.open - a.open || b.total - a.total || a.label.localeCompare(b.label))
  return { open, assigned, checkHandover, stockFlagged, cancelled, otherStatus, delivered, total: cases.length, reasons }
}

export function cancellationBrief(summary: CancellationSummary, focus: number) {
  const reason = summary.reasons[focus]
  if (!reason) throw new Error('Invalid cancellation focus')
  const overview = `Cancellation review: ${summary.total} ${summary.total === 1 ? 'order' : 'orders'} — ${summary.open} still open, ${summary.cancelled} cancelled in the system.${summary.otherStatus ? ` Another ${summary.otherStatus} ${summary.otherStatus === 1 ? 'has' : 'have'} a different delivery result (${summary.delivered} marked delivered).` : ''} Reason to investigate: ${reason.label} (${reason.total} recorded, ${reason.open} still open).`
  const nextStep = summary.checkHandover > 0
    ? `First verify handover on ${summary.checkHandover === 1 ? 'the one open order' : `the ${summary.checkHandover} open orders`} with a print, stock tick or pickup flag.${summary.open > summary.checkHandover ? ' Review the other open orders before printing or loading.' : ''}`
    : summary.open > 0 ? 'Review the open orders with Dispatch before printing or loading. A cancelled call does not block dispatch.'
      : summary.otherStatus > 0 ? 'Check why the final delivery result differs from the cancelled call record.'
        : 'No open cancellation requests to clear for this date. Use the recorded reasons for follow-up with the team.'
  return { overview, nextStep }
}
