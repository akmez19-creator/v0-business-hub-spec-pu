/**
 * The inbox "To call" list.
 *
 * A WhatsApp lead who showed interest, got our last message 24 h+ ago and
 * never answered cannot be messaged any more: Meta refuses free text after
 * 24 h of customer silence (#131047), which is why the ladder's 1-day step
 * never delivered. The only channel left is the phone. This module decides
 * who belongs on that list and what the agent sees before dialling.
 */

export const CALL_OUTCOMES = ['ordered', 'callback', 'no-answer', 'not-interested', 'wrong-number'] as const
export type CallOutcome = (typeof CALL_OUTCOMES)[number]

export type CallRecord = {
  key: string
  outcome: CallOutcome
  note: string | null
  attempts: number
  calledAt: string
  calledBy: string | null
  calledByName: string | null
  retryAt: string | null
}

export type CallBrief = {
  brief: string
  product: string | null
  intent: 'wants-to-buy' | 'asked-price' | 'asked-info' | 'unclear'
  lastMessageAt: string | null
  generatedAt: string
  /** How the chat ended on our side, straight from the messages (no model). */
  facts: {
    customerMessages: number
    ourMessages: number
    reattacks: number
    lastReattackAt: string | null
    weAskedFor: 'delivery-place' | 'confirmation' | 'other' | null
    previousOrders: number
  }
}

export const CALL_OUTCOME_LABEL: Record<CallOutcome, string> = {
  ordered: 'Ordered',
  callback: 'Call back later',
  'no-answer': 'No answer',
  'not-interested': 'Not interested',
  'wrong-number': 'Wrong number',
}

/** Silent for at least this long before a call makes sense (WhatsApp window closed). */
export const CALL_AFTER_MS = 24 * 60 * 60 * 1000
/** Default window of the list: our last message within the past 2 days (+ the 24 h wait). */
export const CALL_WINDOW_MS = 3 * 24 * 60 * 60 * 1000
/** "No answer" comes back the next day for a second attempt. */
export const NO_ANSWER_RETRY_MS = 24 * 60 * 60 * 1000
export const MAX_CALL_ATTEMPTS = 3

/**
 * Whether a recorded call still removes the lead from the list. "Ordered",
 * "not interested" and "wrong number" are final; "no answer" and "call back"
 * hide the lead until the retry time, then it comes back with its attempts.
 */
export function callStillOpen(record: CallRecord | null | undefined, now = Date.now()): boolean {
  if (!record) return true
  if (record.outcome === 'ordered' || record.outcome === 'not-interested' || record.outcome === 'wrong-number') return false
  if (record.outcome === 'no-answer' && record.attempts >= MAX_CALL_ATTEMPTS) return false
  const retry = record.retryAt ? Date.parse(record.retryAt) : Number.NaN
  return !Number.isFinite(retry) || retry <= now
}

/** A record older than the customer's last message is history: they wrote again. */
export function callRecordCurrent(record: CallRecord, lastCustomerAt: string | null): boolean {
  if (!lastCustomerAt) return true
  return Date.parse(record.calledAt) >= Date.parse(lastCustomerAt)
}

export function nextRetryAt(outcome: CallOutcome, now = Date.now(), callbackAt?: string | null): string | null {
  if (outcome === 'no-answer') return new Date(now + NO_ANSWER_RETRY_MS).toISOString()
  if (outcome === 'callback') {
    const at = callbackAt ? Date.parse(callbackAt) : Number.NaN
    return new Date(Number.isFinite(at) ? at : now + 3 * 60 * 60 * 1000).toISOString()
  }
  return null
}

/** Dial-able number from a WhatsApp wa_id ("23057123456" -> "+23057123456"). */
export function telHref(waId: string | null | undefined): string | null {
  const digits = (waId ?? '').replace(/\D/g, '')
  return digits.length >= 7 ? `tel:+${digits}` : null
}

export function displayPhone(waId: string | null | undefined): string {
  const digits = (waId ?? '').replace(/\D/g, '')
  if (digits.startsWith('230') && digits.length === 11) return `+230 ${digits.slice(3, 7)} ${digits.slice(7)}`
  return digits ? `+${digits}` : ''
}
