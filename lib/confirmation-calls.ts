/**
 * CONFIRMATION CALL ON EVERY CONFIRMED ORDER (owner, 15 Nov, whiteboard "MARKETING"):
 *  1. Page + client name / product / price - and the REAL name for the receipt.
 *  2. Delivery time (the locality's window) + specific location (ask for the pin).
 *  3. An offer to boost the sale.
 *  4. The WhatsApp hotline for adjustments (change of address).
 * Pure helpers shared by the Lead Desk screen and its server action.
 */

export const CONFIRM_OUTCOMES = ['confirmed', 'no_answer', 'callback', 'cancelled', 'wrong_number'] as const
export type ConfirmOutcome = (typeof CONFIRM_OUTCOMES)[number]

export const CONFIRM_OUTCOME_LABEL: Record<ConfirmOutcome, string> = {
  confirmed: 'Confirmed',
  no_answer: 'No answer',
  callback: 'Call back later',
  cancelled: 'Client cancels',
  wrong_number: 'Wrong number',
}

export const ALREADY_CALLED_REASON = 'already_called'

export function canMarkAlreadyCalled(outcome: ConfirmOutcome | null | undefined): boolean {
  return outcome == null || outcome === 'no_answer' || outcome === 'callback'
}

type RoundCall = { outcome: string; result_reason: string | null; called_at: string }
export type RoundCallOrder = { reschedule_at: string | null; order_confirmation_calls: RoundCall | RoundCall[] | null }
export const ROUND_CALL_FIELDS = 'reschedule_at, order_confirmation_calls(outcome, result_reason, called_at)'

export function isEarlierRoundConfirmation(call: { outcome: string; calledAt: string } | null | undefined, rescheduledAt: string | null): boolean {
  return !!(call?.outcome === 'confirmed' && rescheduledAt && Date.parse(call.calledAt) < Date.parse(rescheduledAt))
}

export function roundCall(order: RoundCallOrder): RoundCall | undefined {
  const record = order.order_confirmation_calls
  const call = Array.isArray(record) ? record[0] : record
  if (!call || isEarlierRoundConfirmation({ outcome: call.outcome, calledAt: call.called_at }, order.reschedule_at)) return undefined
  return call
}

export function summarizeRoundCalls(orders: RoundCallOrder[]) {
  const counts = { confirmed: 0, alreadyCalled: 0, notLogged: 0, retry: 0, wrongNumber: 0, cancelled: 0 }
  for (const order of orders) {
    const call = roundCall(order)
    switch (call?.outcome) {
      case 'confirmed':
        counts.confirmed++
        if (call.result_reason === ALREADY_CALLED_REASON) counts.alreadyCalled++
        break
      case 'no_answer':
      case 'callback': counts.retry++; break
      case 'wrong_number': counts.wrongNumber++; break
      case 'cancelled': counts.cancelled++; break
      default: counts.notLogged++
    }
  }
  return counts
}

export const MAX_CONFIRM_ATTEMPTS = 3
export const RETRY_MS = 2 * 60 * 60 * 1000
export const CONFIRM_CALL_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000

export const CALL_REASONS = {
  no_answer: { rang_out: 'Rang out', voicemail: 'Went to voicemail', unreachable: 'Phone off / unreachable', busy: 'Line busy', whatsapp_unavailable: 'WhatsApp call did not connect', other: 'Other (add a note)' },
  callback: { client_busy: 'Client busy', requested_time: 'Client asked for another time', needs_to_check: 'Client needs to check something', other: 'Other (add a note)' },
  cancelled: { price: 'Price or payment', timing: 'Delivery date or time', address: 'Address or pin', product: 'Product or availability', changed_mind: 'Changed their mind', not_given: 'Client gave no reason', other: 'Other (add a note)' },
  wrong_number: { different_person: 'Number belongs to someone else', invalid_number: 'Invalid or disconnected number', other: 'Other (add a note)' },
} as const

export const CALL_CHANNELS = { phone: 'Phone call', whatsapp: 'WhatsApp call' } as const
export type CallChannel = keyof typeof CALL_CHANNELS
export type FollowUpOutcome = Exclude<ConfirmOutcome, 'confirmed'>
export type UnansweredAttempt = { at: string; channel: CallChannel; reason: string; note?: string | null }

export function callReasonLabel(outcome: ConfirmOutcome, reason: unknown): string | undefined {
  if (outcome === 'confirmed' || typeof reason !== 'string') return undefined
  const options: Record<string, string> = CALL_REASONS[outcome]
  return Object.hasOwn(options, reason) ? options[reason] : undefined
}

/** WhatsApp hotline per business (the numbers clients may message for any change). */
export const HOTLINE: Record<string, string> = {
  MBM: '5940 6784',
  DBM: '5250 0684',
}

export type ConfirmCallRecord = {
  outcome: ConfirmOutcome
  attempts: number
  retryAt: string | null
  calledAt: string
  calledByName: string | null
  receiptName: string | null
  note: string | null
  reason: string | null
  unansweredHistory: UnansweredAttempt[]
}

export type RetryCall = Pick<ConfirmCallRecord, 'outcome' | 'attempts' | 'retryAt' | 'calledAt'>

const MU_OFFSET_MS = 4 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const muMidnight = (now: number) => Math.floor((now + MU_OFFSET_MS) / DAY_MS) * DAY_MS - MU_OFFSET_MS

export function confirmationQueueScope(now = Date.now()) {
  const today = new Date(now + MU_OFFSET_MS).toISOString().slice(0, 10)
  const since = new Date(now - CONFIRM_CALL_LOOKBACK_MS).toISOString()
  const earliestDay = new Date(now + MU_OFFSET_MS - CONFIRM_CALL_LOOKBACK_MS).toISOString().slice(0, 10)
  return { today, earliestDay, filter: `and(active_date.gte.${today},or(created_at.gte.${since},reschedule_at.gte.${since})),followup.not.is.null` }
}

export function nextConfirmRetry(outcome: ConfirmOutcome, attempts: number, now = Date.now()): string | null {
  if (outcome !== 'no_answer' && outcome !== 'callback') return null
  const midnight = muMidnight(now)
  const opens = midnight + 9 * 60 * 60 * 1000
  const closes = midnight + 18 * 60 * 60 * 1000
  const spaced = Math.max(now + RETRY_MS, opens)
  return new Date((outcome === 'no_answer' && attempts >= MAX_CONFIRM_ATTEMPTS) || spaced > closes ? opens + DAY_MS : spaced).toISOString()
}

export function scheduledCallRetry(record: RetryCall | null | undefined): string | null {
  if (record?.outcome !== 'no_answer' && record?.outcome !== 'callback') return null
  const stored = Date.parse(record.retryAt ?? '')
  // Older rows stored a two-hour retry even on attempt three, then never surfaced it.
  const thirdTry = record.outcome === 'no_answer' && record.attempts >= MAX_CONFIRM_ATTEMPTS ? Date.parse(record.calledAt) : Number.NaN
  if (!Number.isFinite(thirdTry)) return Number.isFinite(stored) ? record.retryAt : null
  const nextMorning = Date.parse(nextConfirmRetry('no_answer', MAX_CONFIRM_ATTEMPTS, thirdTry)!)
  return new Date(Number.isFinite(stored) ? Math.max(stored, nextMorning) : nextMorning).toISOString()
}

export function stillToCall(record: RetryCall | null | undefined, now = Date.now()): boolean {
  if (!record) return true
  if (record.outcome !== 'no_answer' && record.outcome !== 'callback') return false
  const retry = scheduledCallRetry(record)
  return !retry || Date.parse(retry) <= now
}

export function nextUnansweredAttempt(record: RetryCall | null | undefined, now = Date.now()): number {
  return record?.outcome === 'no_answer' && muMidnight(Date.parse(record.calledAt)) === muMidnight(now)
    ? Math.min(record.attempts + 1, MAX_CONFIRM_ATTEMPTS) : 1
}

export function confirmationCallTime(instant: string): string {
  return new Date(instant).toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}

/** "57654804" -> "tel:+23057654804"; null when it is not a dialable number. */
export function telFor(phone: string | null | undefined): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '').replace(/^230(?=\d{7,8}$)/, '')
  return digits.length >= 7 ? `tel:+230${digits}` : null
}

export function whatsappCallChat(phone: string | null | undefined): string | null {
  const number = telFor(phone)?.slice('tel:+'.length)
  return number && /^2305\d{7}$/.test(number) ? `https://wa.me/${number}` : null
}

export function dayLabel(date: string | null | undefined): string {
  if (!date) return 'the agreed day'
  return new Date(`${date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
}
