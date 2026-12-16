import { expect, it } from 'vitest'
import { PHONE_HEIGHT, PHONE_WIDTH, phoneScale } from './viewport'

it('uses the full Pro Max viewport on a tall desktop without stretching it', () => {
  expect([PHONE_WIDTH, PHONE_HEIGHT]).toEqual([440, 956])
  expect(phoneScale(442, 970, false)).toBe(1)
  expect(phoneScale(800, 1200, true)).toBe(1)
})

it.each([[441, 610], [390, 718], [320, 510], [440, 956], [442, 1100]])(
  'fits the whole screen inside %i × %i, with an optional full-width view',
  (w, h) => {
    const fit = phoneScale(w, h, false)
    expect(fit * PHONE_HEIGHT).toBeLessThanOrEqual(h + 0.001)
    expect(fit * PHONE_WIDTH).toBeLessThanOrEqual(w + 0.001)
    expect(phoneScale(w, h, true) * PHONE_WIDTH).toBeCloseTo(Math.min(w, 440))
    expect(phoneScale(w, h, true)).toBeGreaterThanOrEqual(fit)
  },
)
