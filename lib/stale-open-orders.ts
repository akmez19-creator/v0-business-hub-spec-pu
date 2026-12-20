import { shiftYmd } from './inbox/ride-with'
import { SYSTEM_LIVE_FROM } from './business-date'

/**
 * OPEN ORDERS FROM EARLIER DAYS (owner, 20 Nov). An order still pending / assigned after its day was neither
 * delivered, cancelled nor postponed: the rider never entered a result. The storekeeper postpones the batch to
 * the next delivery day, and those clients go to Lead Desk > Confirmation calls to be called for the new day.
 * The AI is deliberately NOT involved (owner: "the AI does not have to do any change here").
 * Older than the window: history, sorted by an admin in All Deliveries.
 */

export const STALE_WINDOW_DAYS = 10
/** Today and the days after it that can be postponed too (owner, 20 Nov: "today's deliveries or the next day"). */
export const AHEAD_DAYS = 14

/** First day still inside the window (never before the day the system went live). */
export function staleWindowStart(today: string): string {
  const start = shiftYmd(today, -STALE_WINDOW_DAYS)
  return start < SYSTEM_LIVE_FROM ? SYSTEM_LIVE_FROM : start
}

export type OpenOrderCallStatus = 'to_call' | 'scheduled' | 'confirmed' | 'review' | 'not_required'
export type OpenOrderBatchMode = 'confirm' | 'request_call'
export type OpenOrderRevision = { id: string; day: string; updated_at: string | null; call_at: string | null; call_outcome: string | null }

export const OPEN_ORDER_BATCH_LIMIT = 1000

export type StaleOrder = {
  id: string
  code: string | null
  customer: string
  phone: string
  product: string
  qty: number
  amount: number
  locality: string
  delivery_verified_addresses?: import('./delivery-address').DeliveryAddressFields['delivery_verified_addresses']
  address_pin_recheck?: boolean
  /** The day it was due (active_date): the one it never got a result on. */
  day: string
  status: 'pending' | 'assigned'
  riderName: string | null
  /** Loaded on a van: its result is entered in Results, not here. */
  onVan: boolean
  /** On the rider's printed sheet for that day: it can still move, the rider sees it as postponed. */
  onSheet: boolean
  postponedBefore: boolean
  callStatus: OpenOrderCallStatus
  callLabel: string
  addressReview?: string
  retryAt: string | null
  revision: OpenOrderRevision
}

export function canScheduleOpenOrder(order: StaleOrder, target: string, mode: OpenOrderBatchMode): boolean {
  if (order.onVan || order.callStatus === 'review' || order.day > target) return false
  if (mode === 'request_call') return order.day < target
  return !order.addressReview && order.callStatus !== 'not_required' && (order.day < target || order.callStatus !== 'confirmed')
}

export type StaleOpenOrders = {
  today: string
  windowStart: string
  windowDays: number
  /** Next working day after today (Sundays and closed days skipped). */
  suggestedDay: string
  /** Is today itself a working day (can it be picked as the target)? */
  todayIsWorking: boolean
  /** Working days from today on, to find "the next working day after X" for any day shown. */
  workingDays: string[]
  addressCheckUnavailable?: boolean
  orders: StaleOrder[]
  /** Open orders older than the window (not selectable here). */
  olderThanWindow: number
}
