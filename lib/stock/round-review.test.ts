import { describe, expect, it } from 'vitest'
import { reviewRound, explainReview, type ReviewOrder } from './round-review'
import { liveOpeningRows } from './live-opening-rows'

const date = '2026-12-23'
const call = (outcome: string, result_reason: string | null = null) => ({
  outcome, result_reason, called_at: '2026-12-22T14:00:00Z',
})
function line(id: string, changes: Partial<ReviewOrder> = {}): ReviewOrder {
  return {
    id, order_code: id, customer_name: 'Test', products: 'Lamp', locality: 'Rose Hill', qty: 1,
    rider_id: null, riders: null, manual_unassigned_on: date, created_at: '2026-12-22T12:00:00Z',
    contact_1: null, status: 'pending', sales_type: 'sale', no_stock: false, stock_out: false,
    reschedule_at: null, order_confirmation_calls: null, ...changes,
  }
}

describe('assignment reconciliation', () => {
  it('explains nine exceptions after bulk unassignment without changing the 449 lines or their 520 units', () => {
    const ready = Array.from({ length: 449 }, (_, i) => line('r' + i, {
      status: 'assigned', rider_id: 'r' + i % 8, manual_unassigned_on: null,
      qty: i < 389 ? 1 : i < 440 ? 2 : i < 447 ? 3 : 4,
      order_confirmation_calls: [call('confirmed')],
    }))
    const held = Array.from({ length: 7 }, (_, i) => line('a' + i))
    const holds = new Map(held.map(o => [o.id, 'Address check']))
    const wrong = line('wrong', { order_confirmation_calls: call('wrong_number', 'different_person') })
    const invalid = line('invalid', { no_stock: true, order_confirmation_calls: call('wrong_number', 'invalid_number') })
    const before = [...ready, ...held, wrong, invalid]
    const original = JSON.stringify(before)
    const result = reviewRound(before, date, holds)
    expect(result).toMatchObject({ assigned: 449, toAssign: 0, withoutRider: 9, manual: 9, inPlan: 0 })
    expect(result.excluded).toHaveLength(9)
    expect(explainReview(held[0], date, true).reasons).toEqual(['No call logged', 'Address check'])
    expect(explainReview(held[1], date, true, 'cancellation').urgent).toBe(true)
    expect(explainReview(wrong, date, false, 'number').reasons).toEqual(['Wrong person reached', 'New number in chat'])
    expect(explainReview(invalid, date, false).reasons).toEqual(['Invalid number', 'Marked no stock'])
    expect(JSON.stringify(before)).toBe(original)
    const after = before.map(o => o.id === 'a1' ? { ...o, status: 'cancelled' }
      : o.id === 'wrong' ? { ...o, order_confirmation_calls: call('callback') } : o)
    expect(reviewRound(after, date, holds)).toMatchObject({ assigned: 449, toAssign: 0, withoutRider: 8, inPlan: 0 })
    for (const round of [before, after]) {
      const rows = liveOpeningRows(round.map(o => ({
        ...o, list_product: null, no_stock: !!o.no_stock, van_qty: 0, replacement_from_van: false,
      })), [], date)
      expect(rows).toHaveLength(449)
      expect(rows.reduce((sum, o) => sum + o.qty, 0)).toBe(520)
    }
  })

  it('separates rider links from ready lines and counts an address hold already in stock only once', () => {
    const o = line('held', { qty: 3, rider_id: 'linked', order_confirmation_calls: call('confirmed') })
    const ready = line('ready', { order_confirmation_calls: call('confirmed', 'already_called') })
    const refund = line('refund', { sales_type: 'refund', rider_id: 'r' })
    const holds = new Map([[o.id, 'Address check']])
    expect(reviewRound([o, ready, refund], date, holds)).toMatchObject({
      assigned: 1, toAssign: 1, withoutRider: 0, inPlan: 3, excluded: [o],
    })
    expect(explainReview(o, date, true)).toMatchObject({ reasons: ['Address check'], inPlan: true })
    expect(reviewRound([o], date, new Map()).assigned).toBe(1)
  })

  it('distinguishes earlier confirmations, retries, manual holds and issued cancellations', () => {
    const moved = line('moved', { reschedule_at: '2026-12-22T15:00:00Z', order_confirmation_calls: call('confirmed') })
    const retry = line('retry', { manual_unassigned_on: '2026-12-22', order_confirmation_calls: call('no_answer') })
    const cancelled = line('cancel', { stock_out: true, rider_id: 'r', order_confirmation_calls: [call('cancelled')] })
    const result = reviewRound([moved, retry, cancelled, line('done', { status: 'delivered' })], date, new Map())
    expect(result).toMatchObject({ assigned: 0, toAssign: 0, manual: 1, withoutRider: 2, inPlan: 0 })
    expect(explainReview(moved, date, false).reasons).toEqual(['Earlier date confirmed'])
    expect(explainReview(retry, date, false).reasons).toEqual(['No answer'])
    expect(explainReview(cancelled, date, false)).toMatchObject({ urgent: true, issued: true, inPlan: false })
  })
})
