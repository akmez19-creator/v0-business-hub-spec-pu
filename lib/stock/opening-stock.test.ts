import { expect, it } from 'vitest'
import { canDispatchOrder, canIncludeInLiveLoad, canPlanRoundStock, liveOpeningRows } from './live-opening-rows'
import { ALREADY_CALLED_REASON } from '../confirmation-calls'

const base = {
  id: 'open', products: 'Desk lamp', list_product: null, qty: 3, rider_id: 'rider-1', riders: { name: 'Sample rider' },
  status: 'assigned', no_stock: false, van_qty: 1, replacement_from_van: false,
  delivery_date: '2026-11-23', rescheduled_to: null, reschedule_at: null,
  order_confirmation_calls: { outcome: 'confirmed', result_reason: null, called_at: '2026-11-22T10:00:00Z' },
}

it('only includes new stock for calls confirmed for this round, including Already called', () => {
  const date = base.delivery_date
  const already = { ...base, id: 'already', products: 'Kettle', order_confirmation_calls: [{ ...base.order_confirmation_calls, result_reason: ALREADY_CALLED_REASON }] }
  const moved = { ...base, id: 'moved', delivery_date: '2026-11-22', rescheduled_to: date, reschedule_at: '2026-11-22T12:00:00Z' }
  const missing = { ...base, id: 'missing', products: 'Held clock', order_confirmation_calls: null }
  const refused = { ...base, id: 'cancelled', order_confirmation_calls: { ...base.order_confirmation_calls, outcome: 'cancelled' } }
  const waiting = { ...base, id: 'waiting', order_confirmation_calls: { ...base.order_confirmation_calls, outcome: 'no_answer' } }
  const issued = { ...missing, id: 'issued', products: 'Issued watch', stock_out: true }
  const staleIssue = { ...moved, stock_out: true, stock_out_at: '2026-11-22T11:00:00Z' }
  const shortage = { ...missing, id: 'short', products: 'Short charger', no_stock: true }
  const rows = liveOpeningRows([base, already, missing, refused, waiting, issued, staleIssue, shortage], [], date)
  expect(rows.map((row) => row.product)).toEqual(['Desk lamp', 'Kettle', 'Issued watch', 'Short charger'])
  expect(rows.filter((row) => row.issuedWithoutCall).map((row) => row.product)).toEqual(['Issued watch'])
  expect(canIncludeInLiveLoad({ ...moved, order_confirmation_calls: { ...base.order_confirmation_calls, called_at: '2026-11-22T12:30:00Z' } }, date)).toBe(true)
  expect(liveOpeningRows([missing], [], undefined)).toHaveLength(1)
})

it('uses the agreed round for rider work and separates an issued cancellation from dispatch', () => {
  const date = base.delivery_date
  const moved = { ...base, delivery_date: '2026-11-20', rescheduled_to: date, reschedule_at: '2026-11-22T12:00:00Z' }
  const reconfirmed = { ...moved, order_confirmation_calls: { ...base.order_confirmation_calls, result_reason: ALREADY_CALLED_REASON, called_at: moved.reschedule_at } }
  const issued = { ...moved, stock_out: true, stock_out_at: '2026-11-22T13:00:00Z' }
  const cancelled = { ...issued, order_confirmation_calls: { ...base.order_confirmation_calls, outcome: 'cancelled' } }
  expect(canDispatchOrder(moved)).toBe(false)
  expect(canDispatchOrder(reconfirmed)).toBe(true)
  expect(canDispatchOrder({ ...reconfirmed, no_stock: true })).toBe(false)
  expect(canDispatchOrder({ ...base, order_confirmation_calls: { ...base.order_confirmation_calls, outcome: 'wrong_number' } })).toBe(false)
  expect(canDispatchOrder({ ...base, status: 'pending', order_confirmation_calls: null })).toBe(false)
  expect(canDispatchOrder({ ...base, sales_type: 'refund', order_confirmation_calls: null })).toBe(true)
  expect(canDispatchOrder(issued)).toBe(false)
  expect(canDispatchOrder(cancelled)).toBe(false)
  expect(liveOpeningRows([cancelled], [], date)).toMatchObject([{ issuedWithoutCall: true, qty: 3 }])
  const carryStamp = { ...cancelled, replacement_from_van: true, reschedule_stock_mode: 'from_van', van_qty: 0 }
  expect(liveOpeningRows([carryStamp], [], date)).toEqual([])
  expect(liveOpeningRows([{ ...carryStamp, replacement_from_van: false }], [], date)).toEqual([])
  expect(liveOpeningRows([{ ...reconfirmed, replacement_from_van: true, van_qty: 3 }], [], date)).toMatchObject([{ issuedWithoutCall: false, vanQty: 3 }])
})

it('uses the same ready lines for assignment, the rider roster and new stock, while retaining genuine issues separately', () => {
  const candle = { ...base, id: 'candle', products: 'Candle LED', qty: 1, order_confirmation_calls: { ...base.order_confirmation_calls, outcome: 'cancelled' } }
  const rows = [base, candle, { ...candle, id: 'short-candle', no_stock: true },
    { ...candle, id: 'wrong-number', products: 'Alarm', order_confirmation_calls: { ...base.order_confirmation_calls, outcome: 'wrong_number' } },
    { ...candle, id: 'already-issued', products: 'Watch', stock_out: true, stock_out_at: '2026-11-23T06:00:00Z' },
    { ...base, id: 'already-called', products: 'Kettle', qty: 2, order_confirmation_calls: { ...base.order_confirmation_calls, result_reason: ALREADY_CALLED_REASON } },
    { ...base, id: 'awaiting-call', products: 'Charger', order_confirmation_calls: null },
  ]
  expect(rows.filter(canDispatchOrder).map((row) => row.id)).toEqual(['open', 'already-called'])
  expect(rows.filter(canPlanRoundStock).map((row) => row.id)).toEqual(['open', 'already-called'])
  const stock = liveOpeningRows(rows, [{ ...candle, id: 'rolled-short-candle', no_stock: true }], base.delivery_date)
  expect(stock.filter((row) => !row.issuedWithoutCall).reduce((sum, row) => sum + row.qty, 0)).toBe(5)
  expect(stock.filter((row) => row.issuedWithoutCall).map((row) => row.product)).toEqual(['Watch'])
  expect(stock.some((row) => row.product === 'Candle LED')).toBe(false)
})

it('uses the same due, van and rolled shortage rows for both live stock grids', () => {
  const oldResult = { ...base, id: 'old', status: 'cms' }
  const reattempt = { ...oldResult, id: 'retry', delivery_date: '2026-11-21', rescheduled_to: '2026-11-23' }
  const shortage = { ...base, id: 'short', no_stock: true, van_qty: 0, qty: 2, rescheduled_to: '2026-11-24' }
  expect(liveOpeningRows([base, oldResult, reattempt], [base, shortage])).toMatchObject([
    { rider: 'Sample rider', qty: 3, vanQty: 1, noStock: false },
    { rider: 'Sample rider', qty: 3, vanQty: 1, noStock: false },
    { rider: 'Sample rider', qty: 2, vanQty: 0, noStock: true },
  ])
})
