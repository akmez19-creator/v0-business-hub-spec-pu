import { roundCall } from '../confirmation-calls'
import type { AddressCandidate } from '../dispatch-address'
import { canDispatchOrder, canPlanRoundStock, hasRoundIssue, type RoundDispatchOrder } from './live-opening-rows'

export type ReviewOrder = RoundDispatchOrder & AddressCandidate & {
  id: string
  order_code: string | null
  customer_name: string | null
  products: string | null
  product_id?: string | null
  list_product?: string | null
  amount?: number | string | null
  qty: number | null
  rider_id: string | null
  manual_unassigned_on: string | null
  created_at: string
  contact_1: string | null
  riders: { name: string } | { name: string }[] | null
}

export type ChatFlag = 'number' | 'cancellation' | 'quantity' | 'pack'

// This is a read-only explanation of the existing dispatch filters. A
// confirmed address hold can still be in Opening stock. Never add it twice.
export function reviewRound(orders: readonly ReviewOrder[], date: string, holds: ReadonlyMap<string, string>) {
  const excluded: ReviewOrder[] = []
  let assigned = 0, toAssign = 0, withoutRider = 0, inPlan = 0
  for (const order of orders) {
    if (order.status !== 'pending' && order.status !== 'assigned') continue
    if (!canDispatchOrder(order) || holds.has(order.id)) {
      excluded.push(order)
      if (!order.rider_id) withoutRider++
      if (canPlanRoundStock(order)) inPlan += Math.max(1, Number(order.qty) || 1)
    } else if (order.rider_id) assigned++
    else toAssign++
  }
  const manual = excluded.filter(o => !o.rider_id && o.manual_unassigned_on === date).length
  return { assigned, toAssign, excluded, withoutRider, manual, inPlan }
}

export function explainReview(order: ReviewOrder, date: string, address: boolean, hint?: ChatFlag) {
  const call = roundCall(order)
  const reasons: string[] = []
  if (hint === 'cancellation') reasons.push('Possible cancellation in chat')
  if (hint === 'quantity') reasons.push('Quantity change in chat')
  if (hint === 'pack') reasons.push('Pack count and total differ')
  if (call?.outcome === 'cancelled') reasons.push('Cancelled on call')
  if (call?.outcome === 'wrong_number') {
    reasons.push(call.result_reason === 'different_person' ? 'Wrong person reached'
      : call.result_reason === 'invalid_number' ? 'Invalid number' : 'Wrong number')
    if (hint === 'number') reasons.push('New number in chat')
  }
  if (call?.outcome === 'no_answer') reasons.push('No answer')
  if (call?.outcome === 'callback') reasons.push('Callback')
  if (!call && order.sales_type !== 'refund') {
    const raw = order.order_confirmation_calls
    reasons.push((Array.isArray(raw) ? raw[0] : raw)?.outcome === 'confirmed' ? 'Earlier date confirmed' : 'No call logged')
  }
  if (address) reasons.push('Address check')
  if (order.no_stock) reasons.push('Marked no stock')
  const issued = hasRoundIssue(order, date)
  if (issued) reasons.push('Stock already issued')

  const cancel = hint === 'cancellation' || call?.outcome === 'cancelled'
  const action = cancel ? 'Check the exact order with Dispatch before delivery.'
    : hint === 'quantity' ? 'Compare the latest agreement with the saved packs and total before packing.'
    : hint === 'pack' ? 'Check the number of paid sets with Lead Desk.'
    : call?.outcome === 'wrong_number' ? hint === 'number'
      ? 'Verify the new number with Lead Desk and reopen the call.'
      : 'Ask the customer for the correct number in the original chat.'
    : order.no_stock ? 'Check availability with the store before releasing.'
    : address ? 'Verify the locality and street or landmark on the call.'
    : call?.outcome === 'callback' || call?.outcome === 'no_answer' ? 'Check the scheduled retry before calling.'
    : 'Confirm the delivery for this date by phone.'
  return { reasons, action, urgent: cancel || issued || !!hint, issued, inPlan: canPlanRoundStock(order) }
}
