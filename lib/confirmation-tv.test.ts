import { describe, expect, it } from 'vitest'
import { recordedCallReason, summarizeConfirmationQueue, summarizeConfirmationRounds } from './confirmation-tv'
import { ALREADY_CALLED_REASON, canMarkAlreadyCalled, callReasonLabel, confirmationQueueScope, nextConfirmRetry, nextUnansweredAttempt, scheduledCallRetry, stillToCall, summarizeRoundCalls, whatsappCallChat, type RetryCall } from './confirmation-calls'
import { showPendingReattempt } from './reschedule-stock'
import { offerLabel, priceFor } from './orders/quick-order'

it('uses the fixed Rs 775 bundle instead of charging two single prices', () => {
  const product = { id: 'example', name: 'Bundle item', price: 475, bundle_prices: { '2': 775 } }
  expect(offerLabel(product)).toBe('2 for Rs775')
  expect(priceFor(product, 2)).toBe(775)
  expect(priceFor(product, 3)).toBe(1250)
})

it('counts earlier confirmations without mixing them with cancellations or open retries', () => {
  const calls = [{ outcome: 'confirmed', result_reason: ALREADY_CALLED_REASON }, { outcome: 'confirmed', result_reason: null },
    { outcome: 'no_answer', result_reason: 'voicemail' }, { outcome: 'callback', result_reason: null },
    { outcome: 'wrong_number', result_reason: 'invalid_number' }, { outcome: 'cancelled', result_reason: 'price' }, null]
  const confirmedForEarlierRound = { order_confirmation_calls: { ...calls[0]!, called_at: '2026-11-22T09:00:00Z' }, reschedule_at: '2026-11-22T11:00:00Z' }
  expect(summarizeRoundCalls([...calls.map((call) => ({ reschedule_at: null, order_confirmation_calls: call && { ...call, called_at: '2026-11-22T10:00:00Z' } })), confirmedForEarlierRound])).toEqual({
    confirmed: 2, alreadyCalled: 1, notLogged: 2, retry: 2, wrongNumber: 1, cancelled: 1,
  })
  expect(canMarkAlreadyCalled(null)).toBe(true)
  expect(canMarkAlreadyCalled('callback')).toBe(true)
  expect(canMarkAlreadyCalled('confirmed')).toBe(false)
  expect(canMarkAlreadyCalled('cancelled')).toBe(false)
  expect(canMarkAlreadyCalled('wrong_number')).toBe(false)
  expect(stillToCall({ outcome: 'confirmed', attempts: 1, retryAt: null, calledAt: '2026-11-22T11:00:00Z' })).toBe(false)
})

const today = '2026-11-20'
const now = Date.parse(`${today}T11:00:00+04:00`)
const retry = (hours: number) => new Date(now + hours * 3_600_000).toISOString()
const booked = { day: today, hasWindow: true, postponed: false }

describe('confirmation wall', () => {
  it('counts work due now separately from same-day and next-day retries', () => {
    const calledAt = retry(-3)
    const queue = summarizeConfirmationQueue([
      { ...booked, hasWindow: false },
      { ...booked, day: '2026-11-21', postponed: true, call: { outcome: 'callback', attempts: 1, retryAt: retry(-1), calledAt } },
      { ...booked, day: '2026-11-19', hasWindow: false, call: { outcome: 'no_answer', attempts: 3, retryAt: retry(-1), calledAt: '2026-11-19T09:00:00Z' } },
      { ...booked, call: { outcome: 'no_answer', attempts: 1, retryAt: retry(1), calledAt } },
      { ...booked, call: { outcome: 'no_answer', attempts: 3, retryAt: retry(-1), calledAt } },
      { ...booked, call: { outcome: 'cancelled', attempts: 1, retryAt: null, calledAt } },
      { ...booked, call: { outcome: 'confirmed', attempts: 1, retryAt: null, calledAt } },
    ], today, now)
    expect(queue).toMatchObject({ toCall: 3, dueToday: 2, waitingRetry: 2, nextDayRetry: 1, confirmed: 1, issues: { no_answer: 3, dispatch: 1, postponement: 1, no_window: 1 } })
  })

  it('separates Monday delivery calls from other rounds even when calls are due before Monday', () => {
    const monday = '2026-11-23'
    const tuesday = '2026-11-24'
    const cancelled = { outcome: 'cancelled', attempts: 1, retryAt: null, calledAt: retry(-1) } as const
    const rounds = summarizeConfirmationRounds([
      { ...booked, day: monday, postponed: true, hasWindow: false },
      { ...booked, day: monday, call: cancelled, activity: 'cancelled' },
      { ...booked, day: monday, call: { outcome: 'callback', attempts: 1, calledAt: retry(-1), retryAt: '2026-11-24T05:00:00Z' } },
      { ...booked, day: tuesday },
      { ...booked, day: tuesday, call: cancelled, activity: 'cancelled' },
    ], today, now)
    expect(rounds).toHaveLength(2)
    expect(rounds[0]).toMatchObject({ day: monday, retryAfterDelivery: 1, queue: { toCall: 1, dueToday: 0, waitingRetry: 1, issues: { dispatch: 1, no_window: 1, postponement: 1 } }, recent: { cancelled: 1 } })
    expect(rounds[1]).toMatchObject({ day: tuesday, retryAfterDelivery: 0, queue: { toCall: 1, waitingRetry: 0, issues: { dispatch: 1, postponement: 0 } }, recent: { cancelled: 1 } })
  })

  it('does not infer a reason when one was not recorded', () => {
    expect(recordedCallReason(null)).toBe('unspecified')
    expect(recordedCallReason('Postponed to 21 Nov - call the client again for the new day')).toBe('unspecified')
    expect(recordedCallReason('Wrong address')).toBe('address')
    expect(recordedCallReason('Too expensive')).toBe('price')
    expect(recordedCallReason('Wrong address', 'no_answer', 'voicemail')).toBe('contact')
    expect(recordedCallReason('Too expensive', 'cancelled', 'not_given')).toBe('unspecified')
    expect(recordedCallReason(null, 'cancelled', 'changed_mind')).toBe('changed_mind')
  })
})

describe('confirmation calls', () => {
  it('spaces unanswered attempts by two hours and restarts at one the following morning', () => {
    const log = (previous: RetryCall | null, at: number): RetryCall => {
      const attempts = nextUnansweredAttempt(previous, at)
      return { outcome: 'no_answer', attempts, retryAt: nextConfirmRetry('no_answer', attempts, at), calledAt: new Date(at).toISOString() }
    }
    const first = log(null, now)
    expect(stillToCall(first, Date.parse(retry(1)))).toBe(false)
    expect(stillToCall(first, Date.parse(retry(2)))).toBe(true)
    const second = log(first, Date.parse(retry(2)))
    const third = log(second, Date.parse(retry(4)))
    expect([first.attempts, second.attempts, third.attempts]).toEqual([1, 2, 3])
    expect(third.retryAt).toBe('2026-11-21T05:00:00.000Z')
    expect(stillToCall(third, Date.parse(third.retryAt!) - 1)).toBe(false)
    expect(stillToCall(third, Date.parse(third.retryAt!))).toBe(true)
    expect(log(third, Date.parse(third.retryAt!)).attempts).toBe(1)
  })

  it('does not schedule a late retry after hours and repairs old third-attempt schedules', () => {
    const late = Date.parse('2026-11-20T17:15:00+04:00')
    expect(nextConfirmRetry('no_answer', 1, late)).toBe('2026-11-21T05:00:00.000Z')
    expect(nextConfirmRetry('callback', 1, late)).toBe('2026-11-21T05:00:00.000Z')
    expect(scheduledCallRetry({ outcome: 'no_answer', attempts: 3, calledAt: retry(-1), retryAt: retry(1) })).toBe('2026-11-21T05:00:00.000Z')
    expect(stillToCall({ outcome: 'wrong_number', attempts: 1, calledAt: retry(-1), retryAt: null }, now)).toBe(false)
    expect(confirmationQueueScope(Date.parse('2026-11-20T21:00:00Z'))).toMatchObject({ today: '2026-11-21', earliestDay: '2026-11-14' })
  })

  it('accepts only reasons for the selected result and gives WhatsApp links only to mobile numbers', () => {
    expect(callReasonLabel('no_answer', 'voicemail')).toBe('Went to voicemail')
    expect(callReasonLabel('no_answer', 'price')).toBeUndefined()
    expect(callReasonLabel('cancelled', 'toString')).toBeUndefined()
    expect(whatsappCallChat('+230 5765 4804')).toBe('https://wa.me/23057654804')
    expect(whatsappCallChat('4123456')).toBeNull()
  })
})

describe('delivery retry display', () => {
  const order = { status: 'cms', delivery_date: '2026-11-11', rescheduled_to: '2026-11-17', reschedule_at: '2026-11-11T15:05:00Z' }
  it('keeps the retry only when the old result precedes the new round', () => {
    expect(showPendingReattempt({ ...order, status_updated_at: '2026-11-11T16:00:00Z' }, false)).toBe(true)
    expect(showPendingReattempt({ ...order, status_updated_at: '2026-11-17T16:27:00Z' }, false)).toBe(false)
  })
  it('suppresses a retry when the client cancelled even if the old date remains', () => {
    expect(showPendingReattempt(order, true)).toBe(false)
  })
})
