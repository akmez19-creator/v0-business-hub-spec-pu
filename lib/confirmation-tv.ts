import { callReasonLabel, scheduledCallRetry, stillToCall, type ConfirmOutcome, type ConfirmCallRecord, type RetryCall } from './confirmation-calls'
import { todayInMauritius } from './business-date'

export const RECAP_INTERVAL_MS = 15 * 60_000
export const CONFIRMATION_TV_ROLES = ['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office']

export const ISSUE_LABELS = {
  no_answer: 'No answer',
  callback: 'Callback requested',
  cancelled: 'Client cancelled',
  wrong_number: 'Wrong number',
  no_window: 'No delivery window',
  dispatch: 'Cancellation needs dispatch review',
  postponement: 'Postponed · needs a call',
} as const

export type IssueKey = keyof typeof ISSUE_LABELS
export type TvCall = RetryCall
export type TvCallOrder = { day: string; hasWindow: boolean; postponed: boolean; call?: TvCall }
export type ConfirmationQueue = {
  toCall: number; dueToday: number; confirmed: number; waitingRetry: number; nextDayRetry: number
  issues: Record<IssueKey, number>
}

export function summarizeConfirmationQueue(orders: TvCallOrder[], today: string, now: number): ConfirmationQueue {
  const result: ConfirmationQueue = {
    toCall: 0, dueToday: 0, confirmed: 0, waitingRetry: 0, nextDayRetry: 0,
    issues: { no_answer: 0, callback: 0, cancelled: 0, wrong_number: 0, no_window: 0, dispatch: 0, postponement: 0 },
  }
  for (const { day, hasWindow, postponed, call } of orders) {
    if (stillToCall(call, now)) {
      result.toCall++
      if (day <= today) result.dueToday++
      if (!hasWindow && day >= today) result.issues.no_window++
      if (postponed) result.issues.postponement++
    } else if (call?.outcome === 'confirmed') result.confirmed++
    else if (call?.outcome === 'cancelled') result.issues.dispatch++
    else if (call?.outcome === 'no_answer' || call?.outcome === 'callback') {
      result.waitingRetry++
      const retryAt = scheduledCallRetry(call)
      if (retryAt && todayInMauritius(new Date(retryAt)) > today) result.nextDayRetry++
    }
    if (call && call.outcome !== 'confirmed') result.issues[call.outcome]++
  }
  return result
}

export const REASON_LABELS = {
  address: 'Address or pin',
  timing: 'Delivery date or time',
  price: 'Price or payment',
  product: 'Product or availability',
  contact: 'Call did not connect',
  callback: 'Client asked to call later',
  changed_mind: 'Changed their mind',
  unspecified: 'No specific reason recorded',
} as const
export type ReasonKey = keyof typeof REASON_LABELS

export function recordedCallReason(note: string | null, outcome?: ConfirmOutcome, reason?: string | null): ReasonKey {
  if (outcome && reason && callReasonLabel(outcome, reason)) {
    if (reason === 'not_given') return 'unspecified'
    if (reason !== 'other') {
      if (outcome === 'no_answer' || outcome === 'wrong_number') return 'contact'
      if (outcome === 'callback') return 'callback'
      if (reason === 'address' || reason === 'timing' || reason === 'price' || reason === 'product' || reason === 'changed_mind') return reason
    }
  }
  const text = note?.trim() ?? ''
  if (!text || /^postponed to .*call the client again/i.test(text)) return 'unspecified'
  if (/\b(price|payment|cash|refund|too expensive|trop cher|tro ser)\b/i.test(text)) return 'price'
  if (/\b(wrong address|address missing|no pin|wrong locality|bad address|adresse incorrecte|move[d]? house)\b/i.test(text)) return 'address'
  if (/\b(delivery date|delivery time|not home|after \d|before \d|reschedule|postpone|too late|too early)\b/i.test(text)) return 'timing'
  if (/\b(wrong item|wrong product|out of stock|no stock|sold out|defective|damaged|broken|colour|color|wrong size)\b/i.test(text)) return 'product'
  return 'unspecified'
}

export type ConfirmationRecap = {
  start: string; end: string; source: 'ai' | 'counts'; headline: string; action: string
  reasons: Record<ReasonKey, number>; outcomes: Record<ConfirmCallRecord['outcome'], number>
}

export type ConfirmationRound = {
  day: string
  queue: ConfirmationQueue
  retryAfterDelivery: number
  recent: Record<ConfirmOutcome, number>
}

export function summarizeConfirmationRounds(orders: (TvCallOrder & { activity?: ConfirmOutcome })[], today: string, now: number): ConfirmationRound[] {
  const byDay = new Map<string, typeof orders>()
  for (const order of orders) {
    const group = byDay.get(order.day) ?? []
    group.push(order)
    byDay.set(order.day, group)
  }
  return Array.from(byDay, ([day, group]) => {
    const recent: ConfirmationRound['recent'] = { confirmed: 0, no_answer: 0, callback: 0, cancelled: 0, wrong_number: 0 }
    let retryAfterDelivery = 0
    for (const { call, activity } of group) {
      if (activity) recent[activity]++
      const retry = scheduledCallRetry(call)
      if (retry && !stillToCall(call, now) && todayInMauritius(new Date(retry)) > day) retryAfterDelivery++
    }
    return { day, queue: summarizeConfirmationQueue(group, today, now), retryAfterDelivery, recent }
  }).sort((a, b) => a.day.localeCompare(b.day))
}

export type ConfirmationWallData = { updatedAt: string; today: string; rounds: ConfirmationRound[] }
