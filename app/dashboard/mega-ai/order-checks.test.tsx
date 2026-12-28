import { it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { matchesOrderFilter, OrderChecks } from './order-checks'
import { signals, type OrderAlert, type OrderReport } from '@/lib/mega-ai/order-contract'

const at = '2026-12-27T21:46:00Z'
const sample: OrderAlert = {
  id: '00000000-0000-4000-8000-000000000001', day: '2026-12-28', code: 'AK-100001',
  issued: true, confirmed: true, afterConfirmation: true, multi: true, link: 'linked',
  incomplete: false, signals: ['extra', 'quantity'], latest: at,
}
const unknown: OrderAlert = {
  ...sample, id: '00000000-0000-4000-8000-000000000002', day: null, code: null, latest: null,
  issued: false, confirmed: false, afterConfirmation: false, multi: false, link: 'ambiguous', signals: [],
}
const report: OrderReport = {
  at, open: 3, confirmed: 2, linked: 2, unlinked: 0, ambiguous: 1, incomplete: 0,
  flagged: 1, afterConfirmation: 1, issuedFlags: 1, overflow: false, alerts: [sample, unknown],
}
const render = (value: OrderReport | null, minutes = 0) => renderToStaticMarkup(
  <OrderChecks report={value} now={Date.parse(at) + minutes * 60_000}/>,
)

it('separates flags from missing evidence while keeping all affected orders visible once', () => {
  const html = render(report)
  expect(html).toContain('Review 2 orders')
  expect(html).toContain('Flagged · 1')
  expect(html).toContain('Missing evidence · 1')
  expect(html).toContain('Extra units · Quantity change')
  expect(html).toContain('Check which item the customer meant')
  expect(html).toContain('Check with the rider')
  expect(html).toContain('Chat match unclear')
  expect(html.match(/href=/g)).toHaveLength(2)
  expect(html).toContain('/dashboard/inbox/confirmations?day=2026-12-28&amp;focus=' + sample.id)
  expect(html).toContain('/dashboard/inbox/confirmations?focus=' + unknown.id)
  expect(html).toContain('never change orders or send messages')
  expect(html).not.toMatch(/Invalid Date|NaN|undefined|null|<form/)
})

it('filters a single order by each reason, after confirmation, issued stock and incomplete coverage', () => {
  for (const signal of signals) {
    const row = { ...sample, signals: [signal] }
    expect(matchesOrderFilter(row, signal)).toBe(true)
    expect(matchesOrderFilter(row, 'flagged')).toBe(true)
    expect(matchesOrderFilter(row, 'after')).toBe(true)
    expect(matchesOrderFilter(row, 'issued')).toBe(true)
    expect(matchesOrderFilter(row, 'gaps')).toBe(false)
    expect(matchesOrderFilter(unknown, signal)).toBe(false)
  }
  expect(matchesOrderFilter(unknown, 'after')).toBe(false)
  expect(matchesOrderFilter(unknown, 'flagged')).toBe(false)
  expect(matchesOrderFilter({ ...unknown, issued: true }, 'issued')).toBe(false)
  expect(matchesOrderFilter(unknown, 'gaps')).toBe(true)
  expect(matchesOrderFilter({ ...sample, link: 'unlinked' }, 'gaps')).toBe(true)
  expect(matchesOrderFilter({ ...sample, incomplete: true }, 'gaps')).toBe(true)
})

it('reports missing, stale and partial checks instead of implying all clear', () => {
  const pending = render(null)
  expect(pending).toContain('No report available')
  expect(pending).not.toContain('Flagged orders')
  expect(render(report)).toContain('Every 15 minutes')
  expect(render(report)).toContain('28 Dec, 01:46 Mauritius')
  expect(render(report, 29)).not.toContain('out of date')
  expect(render(report, 30)).toContain('out of date')
  expect(render({ ...report, at: 'invalid' })).toContain('out of date')
  expect(render({ ...report, overflow: true })).toContain('Only part of the order list')
  const complete = render({ ...report, open: 0, linked: 0, ambiguous: 0, confirmed: 0, flagged: 0, issuedFlags: 0, afterConfirmation: 0, alerts: [] })
  expect(complete).toContain('Open orders')
  expect(complete).not.toMatch(/<details|out of date|No report available/)
})

it('bounds the initial list and keeps original message and customer data out of the markup', () => {
  const alerts = Array.from({ length: 21 }, (_, i) => ({
    ...sample, id: String(i), customer: 'Customer Name', messages: ['private text'], contact: '50000000',
  }))
  const html = render({ ...report, alerts })
  expect(html).toContain('Showing 15 of 21')
  expect(html).toContain('Show more orders')
  expect(html.match(/href=/g)).toHaveLength(15)
  expect(html).not.toMatch(/Customer Name|private text|50000000/)
})
