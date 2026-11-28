import { describe, expect, it } from 'vitest'
import { paymentSplit, summarisePreparation, summariseRound, type TvOrder } from './deliveries-tv'

let n = 0
const o = (x: Partial<TvOrder>): TvOrder => ({
  id: `o${++n}`, status: 'assigned', rider_id: 'r1', qty: 1, amount: 475, stock_out: true, no_stock: false, delivered_at: null,
  payment_method: 'cash', payment_cash: 0, payment_juice: 0, payment_bank: 0, cash_collected: false, juice_collected: false, ...x,
})
const names = new Map([['r1', 'PATRICE'], ['r2', 'TARIK']])

describe('summarisePreparation', () => {
  const day = '2026-11-23'
  const request = { order_confirmation_calls: { outcome: 'cancelled' } }

  it('counts an open order once, prioritising cancellation review over stock and rider assignment', () => {
    const summary = summarisePreparation([
      ...Array.from({ length: 143 }, () => ({ ...o({}), delivery_date: '2026-11-21' })),
      ...Array.from({ length: 8 }, () => ({ ...o({ status: 'assigned', rider_id: null }), delivery_date: day })),
      ...Array.from({ length: 6 }, () => o({ no_stock: true, rider_id: null })),
      ...Array.from({ length: 62 }, () => ({ ...o({ no_stock: true }), ...request })),
      ...Array.from({ length: 30 }, () => ({ ...o({}), ...request })),
      { ...o({ status: 'cancelled' }), ...request },
      o({ status: 'delivered' }),
      o({ status: 'postponed' }),
    ], day, true)
    expect(summary).toEqual({ scheduled: 249, withRider: 143, needsRider: 8, stockCheck: 6, stockFlagged: 68, cancellationReview: 92, movedIn: 143, cancelled: 1 })
  })

  it('does not use call outcomes for viewers without confirmation access', () => {
    expect(summarisePreparation([{ ...o({ no_stock: true }), ...request }, { ...o({}), ...request }], day, false))
      .toMatchObject({ scheduled: 2, withRider: 1, stockCheck: 1, stockFlagged: 1, cancellationReview: null })
  })
})

describe('summariseRound', () => {
  it('splits the round into delivered, not reached, refused and still out, and leaves cancelled out', () => {
    const s = summariseRound([o({ status: 'delivered' }), o({ status: 'cms' }), o({ status: 'nwd' }), o({}), o({ status: 'pending' }), o({ status: 'cancelled' })], names)
    expect(s).toMatchObject({ orders: 5, delivered: 1, notReached: 1, refused: 1, out: 2, value: 2375, deliveredValue: 475 })
  })

  it('counts open orders not on a van yet, and no-stock ones apart', () => {
    const s = summariseRound([o({ stock_out: false }), o({ stock_out: false, no_stock: true }), o({}), o({ rider_id: null, stock_out: false })], names)
    expect(s).toMatchObject({ out: 4, notLoaded: 2, noStock: 1, unassigned: 1 })
  })

  it('per rider: results entered, success rate, last delivery, sorted by progress', () => {
    const s = summariseRound([
      o({ status: 'delivered', delivered_at: '2026-11-16T08:45:00Z' }), o({ status: 'delivered', delivered_at: '2026-11-16T09:10:00Z' }), o({ status: 'cms' }), o({}),
      o({ rider_id: 'r2' }), o({ rider_id: 'r2' }),
    ], names)
    expect(s.riders.map((r) => [r.name, r.orders, r.delivered, r.donePct, r.successPct, r.lastDeliveredAt])).toEqual([
      ['PATRICE', 4, 2, 75, 67, '2026-11-16T09:10:00Z'],
      ['TARIK', 2, 0, 0, null, null],
    ])
  })

  it('money: recorded split first, else the whole amount on the method; collected only when ticked', () => {
    const s = summariseRound([
      o({ status: 'delivered', payment_cash: 300, payment_juice: 175 }),
      o({ status: 'delivered', payment_method: 'juice', juice_collected: true }),
      o({ status: 'delivered', cash_collected: true }),
      o({ status: 'cms', payment_cash: 999 }),
    ], names)
    expect(s.money).toEqual({ cash: 775, juice: 650, bank: 0, cashCollected: 475, juiceCollected: 475 })
  })

  it('deliveries per hour in Mauritius time', () => {
    const s = summariseRound([o({ status: 'delivered', delivered_at: '2026-11-16T08:47:00Z' }), o({ status: 'delivered', delivered_at: '2026-11-16T08:59:00Z' })], names)
    expect(s.hourly.find((h) => h.hour === 12)?.delivered).toBe(2)
  })

  it('postponed orders stay in the day (16 Nov: 209 shown of 325 printed); the day % is over every order of the day', () => {
    const s = summariseRound([
      o({ status: 'delivered', onSheet: true }), o({ status: 'delivered', onSheet: true }), o({ status: 'cms', onSheet: true }),
      o({ status: 'postponed', postponedTo: '2026-11-17', onSheet: true }), o({ status: 'postponed', postponedTo: '2026-11-17', onSheet: true }),
      o({ status: 'postponed', postponedTo: '2026-11-20', onSheet: true }),
      o({ status: 'delivered', onSheet: false }), o({ status: 'cancelled', onSheet: true }),
    ], names)
    expect(s).toMatchObject({ orders: 7, opening: 6, added: 1, cancelled: 1, delivered: 3, postponed: 3, notReached: 1, out: 0, dayPct: 43 })
    expect(s.postponedTo).toEqual([{ day: '2026-11-17', orders: 2 }, { day: '2026-11-20', orders: 1 }])
    expect(s.riders[0]).toMatchObject({ orders: 7, postponed: 3, donePct: 100, successPct: 43 })
  })

  it('with no printed sheet, every order of the day is the opening round', () => {
    expect(summariseRound([o({}), o({ status: 'delivered' })], names)).toMatchObject({ orders: 2, opening: 2, added: 0 })
  })

  it('paymentSplit treats bank and already-paid as bank', () => {
    expect(paymentSplit(o({ payment_method: 'already_paid' }))).toEqual({ cash: 0, juice: 0, bank: 475 })
    expect(paymentSplit(o({ payment_method: 'juice_to_rider' }))).toEqual({ cash: 0, juice: 475, bank: 0 })
  })
})
