import { describe, expect, it } from 'vitest'
import { roundClock, type ClockOrder } from './round-clock'

const o = (x: Partial<ClockOrder>): ClockOrder => ({ rider_id: 'r1', status: 'assigned', locality: 'Pailles', delivered_at: null, status_updated_at: null, ...x })
const none = () => null
const at = (hh: number, mm = 0) => hh * 60 + mm

describe('roundClock without saved windows (spread over 09:00-18:00)', () => {
  const ten = Array.from({ length: 10 }, () => o({}))

  it('nothing is due before 09:00, and the day is 0% gone', () => {
    expect(roundClock(ten, at(8), none)).toMatchObject({ elapsedPct: 0, due: 0, behind: 0 })
  })

  it('at 13:30 half the round is due; with no result, all of it is behind', () => {
    const c = roundClock(ten, at(13, 30), none)
    expect(c).toMatchObject({ elapsedPct: 50, due: 5, done: 0, behind: 5, finishAt: null, windowsSaved: false, noWindow: 10 })
    expect(c.riders[0]).toMatchObject({ due: 5, behind: 5, duePct: 50, quietMinutes: 270, lastResult: null })
  })

  it('results count against what is due, and the pace gives a finish time', () => {
    const orders = [...Array.from({ length: 4 }, () => o({ status: 'delivered', delivered_at: '2026-11-16T08:45:00Z' })), ...Array.from({ length: 6 }, () => o({}))]
    const c = roundClock(orders, at(13, 30), none)
    // 4 results in 4.5 h -> 10 orders take 11.25 h -> 20:15
    expect(c).toMatchObject({ due: 5, done: 4, behind: 1, finishAt: '20:15' })
    expect(c.riders[0]).toMatchObject({ lastResult: '12:45', quietMinutes: 45 })
  })

  it('a pace that would end after midnight says so instead of wrapping the clock', () => {
    const orders = [o({ status: 'delivered' }), ...Array.from({ length: 50 }, () => o({}))]
    expect(roundClock(orders, at(13, 31), none).finishAt).toBe('not today')
  })

  it('after closing time no finish is forecast: it would be a time already gone (25 Nov, 20:11)', () => {
  const orders = [...Array.from({ length: 4 }, () => o({ status: 'delivered', delivered_at: '2026-11-16T08:45:00Z' })), ...Array.from({ length: 6 }, () => o({}))]
  const c = roundClock(orders, at(20, 11), none)
  expect(c).toMatchObject({ elapsedPct: 100, due: 10, done: 4, behind: 6, finishAt: null })
  expect(c.riders[0].finishAt).toBeNull()
  })

  it('a past round is judged as finished: everything was due', () => {
    const c = roundClock([o({ status: 'delivered' }), o({})], null, none)
    expect(c).toMatchObject({ elapsedPct: 100, due: 2, done: 1, behind: 1, finishAt: null })
    expect(c.riders[0].quietMinutes).toBeNull()
  })

  it('cancelled orders are not on the round', () => {
    expect(roundClock([o({ status: 'cancelled' }), o({})], null, none).due).toBe(1)
  })
})

describe('roundClock with saved windows', () => {
  const windowOf = (l: string | null) => (l === 'Pailles' ? '09:00' : l === 'Curepipe' ? '15:00' : null)

  it('an order is due when its window has ended; still out then = overdue', () => {
    const orders = [o({}), o({ status: 'delivered' }), o({ locality: 'Curepipe' }), o({ locality: 'Curepipe' })]
    const c = roundClock(orders, at(12, 30), windowOf)
    expect(c).toMatchObject({ windowsSaved: true, due: 2, done: 1, behind: 1, noWindow: 0 })
    expect(c.riders[0]).toMatchObject({ due: 2, overdue: 1 })
    expect(c.windows).toEqual([
      { start: '09:00', end: '12:00', orders: 2, done: 1, out: 1, state: 'done' },
      { start: '15:00', end: '18:00', orders: 2, done: 0, out: 2, state: 'later' },
    ])
  })

  it('the window running now is marked', () => {
    expect(roundClock([o({ locality: 'Curepipe' })], at(16), windowOf).windows[0].state).toBe('now')
  })

  it('splits per rider', () => {
    const c = roundClock([o({}), o({ rider_id: 'r2', status: 'cms', status_updated_at: '2026-11-16T07:00:00Z' })], at(12, 30), windowOf)
    expect(c.riders.map((r) => [r.riderId, r.due, r.behind, r.lastResult])).toEqual([['r1', 1, 1, null], ['r2', 1, 0, '11:00']])
  })
})
