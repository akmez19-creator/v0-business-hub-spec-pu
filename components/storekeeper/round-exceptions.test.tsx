import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { reviewRound, type ReviewOrder } from '@/lib/stock/round-review'
import { ExceptionList, InPlanReview } from './round-exceptions'

const day = '2026-12-23'
const base: ReviewOrder = {
  id: 'a', created_at: '2026-12-22T10:00:00Z', customer_name: 'Test customer', order_code: 'TEST-1',
  products: 'Lamp', qty: 1, rider_id: null, riders: null, status: 'pending', sales_type: 'sale',
  manual_unassigned_on: day, reschedule_at: null, locality: 'Rose Hill', contact_1: '50000001',
  order_confirmation_calls: null,
}
const other = { ...base, id: 'b', order_code: 'TEST-2', order_confirmation_calls: {
  called_at: '2026-12-22T12:00:00Z', outcome: 'wrong_number', result_reason: 'different_person',
} }
const holds = new Map([['a', 'Verify address']])
const review = reviewRound([base, other], day, holds)

it('shows a confirmed order in stock even if there are no excluded orders', () => {
  const assigned = { ...base, status: 'assigned', rider_id: 'r', riders: { name: 'Test rider' }, list_product: 'Old product',
    order_confirmation_calls: { called_at: '2026-12-22T15:00:00Z', outcome: 'confirmed', result_reason: 'already_called' } }
  expect(reviewRound([assigned], day, new Map()).excluded).toHaveLength(0)
  const html = renderToStaticMarkup(<InPlanReview date={day} canReview={false} orders={[assigned, other]}
    flags={new Map([['a', 'cancellation'], ['b', 'cancellation']])} questions={new Map([['a', 'Verify pack size']])} />)
  expect(html).toContain('1 already in Opening stock')
  expect(html).toContain('Possible cancellation in chat')
  expect(html).toContain('Check the exact order with Dispatch')
  expect(html).toContain('Verify pack size')
  expect(html).toContain('Lamp')
  expect(html).not.toContain('Old product')
  expect(html).toContain('Test rider')
  expect(html).toContain('/dashboard/storekeeper/open-orders?focus=a')
  expect(html).not.toMatch(/50000001|TEST-2|dashboard\/inbox/)
})

it('shows overlapping reasons within one row per order and links storekeepers only to their own workflow', () => {
  const html = renderToStaticMarkup(<ExceptionList review={review} date={day} holds={holds} canReview={false}
    flags={new Map([['a', 'cancellation'], ['b', 'number']])} />)
  expect(html.match(/<li /g)).toHaveLength(2)
  expect(html).toContain('2 outside assignment')
  expect(html).toContain('Possible cancellation in chat · No call logged · Address check')
  expect(html).toContain('Wrong person reached · New number in chat')
  expect(html).toContain('/dashboard/storekeeper/open-orders?focus=a')
  expect(html).not.toContain('/dashboard/inbox')
  expect(html).not.toContain('50000001')
})

it('links reviewers to the correct day and order and keeps the original reasons without chat access', () => {
  const html = renderToStaticMarkup(<ExceptionList review={review} date={day} holds={holds} canReview />)
  expect(html).toContain('/dashboard/inbox/confirmations?day=2026-12-23&amp;focus=b')
  expect(html).toContain('Wrong person reached')
  expect(html).not.toContain('New number in chat')
  expect(html).not.toContain('50000001')
})
