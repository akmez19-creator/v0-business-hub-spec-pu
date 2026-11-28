import { describe, expect, it } from 'vitest'
import { computeDefaultDeliveryDate, firstDeliveryDate, upcomingDeliveryDates } from './quick-order'

// Real calendar of the 31 Oct 2026 incident: Mon 2 Nov and Sun 8 Nov are closed.
const holidays = [
  { id: 'h-2026-11-02', start: '2026-11-02', end: '2026-11-02', type: 'fixed', label: 'Arrival of Indentured Labourers' },
  { id: 'h-2026-11-08', start: '2026-11-08', end: '2026-11-08', type: 'variable', label: 'Divali' },
] as never[]
const CUTOFF = '20:30'
const SAT_TO_MON = { '6': 1 }
const at = (day: number, h: number, m = 0) => new Date(2026, 10 - 1, day, h, m) // October 2026, local time
const nov = (day: number, h: number, m = 0) => new Date(2026, 11 - 1, day, h, m)

describe('scheme "Saturday -> Monday" when that Monday is a holiday', () => {
  it('falls to the next working day, not the Monday a week later', () => {
    expect(computeDefaultDeliveryDate(at(31, 9), CUTOFF, SAT_TO_MON, holidays)).toEqual({ date: '2026-11-03', afterCutoff: false, fromScheme: true })
  })
  it('a scheme day has no cut-off: a Saturday evening order still makes the Monday run', () => {
    expect(computeDefaultDeliveryDate(at(31, 23), CUTOFF, SAT_TO_MON, holidays).date).toBe('2026-11-03')
  })
  it('a day without mapping keeps the cut-off: Sunday 20:30 -> Wednesday', () => {
    expect(computeDefaultDeliveryDate(nov(1, 20, 29), CUTOFF, SAT_TO_MON, holidays).date).toBe('2026-11-03')
    expect(computeDefaultDeliveryDate(nov(1, 20, 30), CUTOFF, SAT_TO_MON, holidays).date).toBe('2026-11-04')
  })
  it('a normal Saturday still goes to Monday', () => {
    expect(computeDefaultDeliveryDate(at(24, 9), CUTOFF, SAT_TO_MON, holidays).date).toBe('2026-10-26')
  })
})

describe('pinned date respects the cut-off', () => {
  it('before the cut-off the pin is offered as is', () => {
    expect(firstDeliveryDate(at(31, 14), CUTOFF, SAT_TO_MON, holidays, '2026-11-03')).toBe('2026-11-03')
  })
  it('after the cut-off an order has missed the pinned run and slips one working day', () => {
    expect(firstDeliveryDate(nov(1, 21), CUTOFF, SAT_TO_MON, holidays, '2026-11-03')).toBe('2026-11-04')
    expect(firstDeliveryDate(nov(3, 21), CUTOFF, {}, holidays, '2026-11-04')).toBe('2026-11-05')
  })
  it('on a scheme day the pin ignores the cut-off like the rule does', () => {
    expect(firstDeliveryDate(at(31, 21), CUTOFF, SAT_TO_MON, holidays, '2026-11-03')).toBe('2026-11-03')
  })
  it('a pin further out than the next run is not moved by the cut-off', () => {
    expect(firstDeliveryDate(nov(1, 21, 39), CUTOFF, {}, holidays, '2026-11-04')).toBe('2026-11-04')
    expect(firstDeliveryDate(nov(1, 21), CUTOFF, {}, holidays, '2026-11-09')).toBe('2026-11-09')
  })
  it('a pin on today has expired: an order booked that morning goes to the next working day, not the same day', () => {
    expect(firstDeliveryDate(nov(11, 7, 41), CUTOFF, SAT_TO_MON, holidays, '2026-11-11')).toBe('2026-11-12')
    expect(firstDeliveryDate(nov(10, 14), CUTOFF, SAT_TO_MON, holidays, '2026-11-11')).toBe('2026-11-11')
  })
  it('the offered list starts from the effective first day', () => {
    expect(upcomingDeliveryDates(nov(1, 21), CUTOFF, SAT_TO_MON, holidays, 3, '2026-11-03')).toEqual(['2026-11-04', '2026-11-05', '2026-11-06'])
  })
})
