import { describe, expect, it } from 'vitest'
import { pickPlanDay, vansRunOn } from './planning-day'

const holidays = [{ start: '2026-11-02', end: '2026-11-02' }]

describe('vansRunOn', () => {
  it('runs Monday to Saturday', () => {
    expect(vansRunOn('2026-11-14', holidays)).toBe(true) // Saturday
    expect(vansRunOn('2026-11-16', holidays)).toBe(true) // Monday
  })
  it('does not run on a Sunday or a holiday', () => {
    expect(vansRunOn('2026-11-15', holidays)).toBe(false) // Sunday
    expect(vansRunOn('2026-11-02', holidays)).toBe(false) // holiday Monday
  })
})

describe('pickPlanDay', () => {
  const sat = { today: '2026-11-14', tomorrow: '2026-11-16', vansRunToday: true }
  it('working day, morning: today', () => {
    expect(pickPlanDay({ ...sat, hourMU: 9, loadedToday: true })).toBe('2026-11-14')
  })
  it('working day, afternoon, round has left: the next working day', () => {
    expect(pickPlanDay({ ...sat, hourMU: 15, loadedToday: true })).toBe('2026-11-16')
  })
  it('working day, afternoon, nothing loaded yet: still today', () => {
    expect(pickPlanDay({ ...sat, hourMU: 15, loadedToday: false })).toBe('2026-11-14')
  })
  it('Sunday night plans Monday, not Sunday (15 Nov, 22:20)', () => {
    expect(pickPlanDay({ today: '2026-11-15', tomorrow: '2026-11-16', hourMU: 22, vansRunToday: false, loadedToday: false })).toBe('2026-11-16')
  })
  it('Sunday morning plans Monday too', () => {
    expect(pickPlanDay({ today: '2026-11-15', tomorrow: '2026-11-16', hourMU: 8, vansRunToday: false, loadedToday: false })).toBe('2026-11-16')
  })
})
