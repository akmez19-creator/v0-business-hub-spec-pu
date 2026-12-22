import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ExtendDialog, type ExtendTarget } from './extend-dialog'

// Keep the real dialog calculations and controls, without a DOM portal.
vi.mock('@/components/ui/dialog', () => {
  const box = ({ children }: { children: ReactNode }) => <div>{children}</div>
  return { Dialog: box, DialogContent: box, DialogDescription: box, DialogHeader: box, DialogTitle: box, DialogFooter: box }
})
vi.mock('@/components/ui/calendar', () => ({ Calendar: () => <div>Classic calendar</div> }))

const item = { id: 'a', name: 'Fan', stopTime: '2026-12-23T20:30:00Z', lifetime: 1000, remaining: 100 }
const second = { ...item, id: 'b', name: 'Light', stopTime: '2026-12-24T20:30:00Z', remaining: 600 }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-21T20:30:00Z')) })
afterEach(() => { vi.useRealTimers() })

function render(items: ExtendTarget[], tablet?: boolean, busy = false, blocked = false) {
  return renderToStaticMarkup(<ExtendDialog open tablet={tablet} candidates={items} initialSelected={items.map(t => t.id)}
    busy={busy} blocked={blocked} progress={busy ? { done: 1, total: 2 } : null} status={busy ? 'Checking Facebook' : null}
    onOpenChange={vi.fn()} onConfirm={vi.fn()} />)
}

it('keeps the classic calendar and budget options by default', () => {
  const classic = render([item])
  expect(classic).toContain('Classic calendar')
  expect(classic).toContain('Keep budget')
  expect(classic).toContain('Add budget')
  expect(classic).not.toContain('Fund extra days')
  expect(classic).not.toContain('Estimated increase')
})
it('shows a different Mauritius end for each campaign and the exact combined minimum top-up', () => {
  const html = render([item, second], true)
  for (const text of ['24 Dec 2026', '28 Dec 2026', '25 Dec 2026', '29 Dec 2026', 'value="2026-12-29"',
    '$10.00 → $15.00', '$10.00 → $18.00', '$13.00 · Rs 748', 'Includes $1.00 · Rs 58 minimum top-up',
    'Keep budget', 'Fund extra days', '$4.00 for 4 extra days at $1.00/day minimum',
    '$8.00 for 4 extra days at $2.00/day', 'Extend by 4 days']) expect(html).toContain(text)
})
it('shows the restart date and minimum for an ended campaign', () => {
  const html = render([{ ...item, stopTime: '2026-12-01T12:00:00Z', remaining: 0 }], true)
  expect(html).toContain('Ended · extends from now')
  expect(html).toContain('26 Dec 2026')
  expect(html).toContain('$4.00 · Rs 230')
})
it('blocks invalid end dates and an empty selection', () => {
  for (const items of [[], [{ ...item, stopTime: 'bad' }], [{ ...item, stopTime: '2027-03-15T00:00:00Z' }]]) {
    const html = render(items, true)
    expect(html).toMatch(/<button [^>]*disabled=""[^>]*>Extend by 4 days/)
    expect(html).not.toContain('NaN')
  }
})
it('blocks confirmation and removes the stale quote when ad figures expire', () => {
  const html = render([item], true, false, true)
  expect(html).toContain('Ad data is out of date.')
  expect(html).toMatch(/<button [^>]*disabled=""[^>]*>Extend by 4 days/)
  expect(html).toContain('<strong>—</strong>')
  expect(html).not.toMatch(/<button [^>]*disabled=""[^>]*>Cancel/)
})
it('keeps progress visible and locks selections during Facebook retries even if figures expire', () => {
  const html = render([item, second], true, true, true)
  expect(html).not.toContain('Ad data is out of date.')
  expect(html).toContain('Checking Facebook')
  expect(html).toContain('Extending 1/2')
  expect(html).toMatch(/<fieldset [^>]*disabled=""/)
  expect(html).toMatch(/<button [^>]*disabled=""[^>]*>Cancel/)
})
