import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { CountReferences } from '@/lib/stock/count-reference'
import { CountContext, CountGuide } from './count-guide'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
const today = '2026-12-23'
const products = ['Fan', 'Lamp', 'Tray', 'Planned only'].map(name => ({ id: name, name, shelf_code: null, last_counted_at: null }))
const refs: CountReferences = {
  day: today, today, next: '2026-12-24', unresolved: 0, unmatchedIssues: 0, history: {},
  load: { 'Planned only': { planned: 20, issued: 0, carried: 0, stillToIssue: 20, priorIssue: 0, notLoaded: 0 } },
  campaigns: { asOf: '2026-12-23T00:16:00Z', ids: ['Fan', 'Tray'], partial: false, stale: false, unmapped: 0 },
  issued: { Fan: 1, Lamp: 12 },
}
const render = (data: CountReferences, counted = new Set<string>()) =>
  renderToStaticMarkup(<CountGuide products={products} refs={data} counted={counted} onPick={() => {}} />)

it('shows issued products and ads once and removes counted items only from the remaining list', () => {
  const html = render(refs, new Set(['Tray']))
  expect(html).toContain('2 left in this list')
  expect(html).toContain('1 of 3 in draft')
  expect(html).toContain('MBM + Destockage')
  expect(html).toContain('12 issued')
  expect(html.indexOf('Fan')).toBeLessThan(html.indexOf('Lamp'))
  expect(html).not.toMatch(/Planned only|Tray|without a product match/)
  expect(renderToStaticMarkup(<CountContext refs={refs} id="Lamp" />)).toContain('12 units in total')
})

it('keeps the advertised list available before handover and flags stale or incomplete sources', () => {
  const html = render({ ...refs, issued: {}, campaigns: { ...refs.campaigns!, partial: true, stale: true, unmapped: 1 } })
  expect(html).toContain('No stock recorded as issued yet')
  expect(html).toContain('2 left in this list')
  expect(html).toContain('1 without a product match')
  expect(html).toContain('incomplete')
  expect(html).toContain('15 minutes old')
  expect(html).not.toMatch(/Planned only|Lamp/)
  expect(render({ ...refs, campaigns: null })).toContain('Ad links unavailable')
})
