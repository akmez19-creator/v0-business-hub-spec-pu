import { expect, it } from 'vitest'
import { cancellationBrief, cancellationCase, reviewDay, summarizeCancellationReview, type CancellationCase, type CancellationOrder } from './cancellation-review'

const base: CancellationOrder = {
  id: 'one', order_code: 'AK-1', status: 'assigned', rider_id: 'rider', products: 'A product', stock_out: false,
  no_stock: false, stock_out_at: null, picked_up_at: null, cancel_reason: null, cancelled_at: null,
  order_confirmation_calls: { outcome: 'cancelled', result_reason: 'price', note: 'Private note 55551234', called_at: '2026-11-21T12:00:00Z' },
}
const make = (patch: Partial<CancellationOrder> = {}, printed = false) => cancellationCase({ ...base, ...patch }, printed)!
const call = (result_reason: string | null, note: string | null = null, outcome = 'cancelled') => ({ result_reason, note, outcome, called_at: null })

it('validates Mauritius delivery-date parameters before querying', () => {
  expect(reviewDay('2026-11-23')).toBe('2026-11-23')
  for (const value of ['2026-11-02', '2026-11-32', '2026-02-30', '2026-11-23,or()', '2026-2-01', null]) expect(reviewDay(value)).toBeNull()
})

it('does not treat assignment or warehouse shortage as a handover, and detects any current printed sheet or stock tick', () => {
  expect(make()).toMatchObject({ open: true, assigned: true, handoverFlag: false })
  expect(make({ no_stock: true }).handoverFlag).toBe(false)
  expect(make({ rider_id: null }, true)).toMatchObject({ printed: true, handoverFlag: true })
  expect(make({ stock_out: true, stock_out_at: '2026-11-19T10:00:00Z' }).handoverFlag).toBe(true)
  const carryStamp = { stock_out: true, replacement_from_van: true, reschedule_stock_mode: 'from_van' }
  expect(make(carryStamp)).toMatchObject({ open: true, handoverFlag: false, stockMarked: false })
  expect(make(carryStamp, true).handoverFlag).toBe(true)
})

it('distinguishes open cancellations, completed cancellations, and other outcomes without double counting', () => {
  const noAnswer = cancellationCase({ ...base, order_confirmation_calls: call('rang_out', null, 'no_answer') }, false)
  expect(noAnswer).toBeNull()
  const cases: CancellationCase[] = [make({ no_stock: true }, true), make({ status: 'pending', rider_id: null }), make({ status: 'delivered' }), make({ status: 'cancelled', cancel_reason: 'Duplicate of another order' })]
  const summary = summarizeCancellationReview(cases)
  expect(summary).toMatchObject({ total: 4, open: 2, assigned: 1, cancelled: 1, otherStatus: 1, delivered: 1, checkHandover: 1, stockFlagged: 1 })
  expect(summary.reasons).toEqual([
    { label: 'Price or payment', open: 2, cancelled: 0, otherStatus: 1, total: 3 },
    { label: 'Duplicate order', open: 0, cancelled: 1, otherStatus: 0, total: 1 },
  ])
  expect(JSON.stringify(summary)).not.toMatch(/55551234|A product|AK-1/)
})

it('keeps a missing or vague reason separate from evidence found in the call note', () => {
  expect(make({ order_confirmation_calls: call('not_given', 'Too expensive') }).reason).toBe('unspecified')
  expect(make({ order_confirmation_calls: call('other', 'Too expensive') })).toMatchObject({ reason: 'price', source: 'Call note' })
  expect(make({ order_confirmation_calls: call(null, 'Needs Dispatch to check') }).reason).toBe('other')
  expect(make({ status: 'cancelled', cancel_reason: 'Client cancelled', order_confirmation_calls: null }).reason).toBe('unspecified')
  expect(make({ order_confirmation_calls: call('other', 'No stock') })).toMatchObject({ reason: 'stock', source: 'Call note' })
})

it('does not confuse stock checks with handover signals in the AI-guided brief', () => {
  const summary = summarizeCancellationReview([make({ no_stock: true }), make({ no_stock: true }), make({}, true)])
  expect(cancellationBrief(summary, 0)).toMatchObject({ overview: expect.stringContaining('3 still open'), nextStep: expect.stringContaining('the one open order') })
  expect(() => cancellationBrief(summary, 999)).toThrow('Invalid cancellation focus')
})
