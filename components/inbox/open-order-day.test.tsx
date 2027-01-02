import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { conflictsWithDropDay, openOrderDays } from '@/lib/inbox/open-order-day'
import { CustomerOrderHistory } from './customer-order-history'
import { primaryOpenOrder, prefillFromOpenOrder, type OpenOrder } from './use-customer-record'
import { EMPTY_ORDER } from './quick-order-panel'

let openOrders: OpenOrder[] = []
vi.mock('swr', () => ({ default: () => ({ data: { openOrders, found: false } }) }))
const original = '2026-12-28'
const next = '2027-01-04'
const row = { id: 'one', status: 'assigned', delivery_date: original, active_date: next, rescheduled_to: next, reschedule_requested_to: null, reschedule_validated_at: '2026-12-29T05:00:00Z' }
function history(approved: boolean, stamped = true) {
  const current = approved ? { ...row, reschedule_validated_at: stamped ? row.reschedule_validated_at : null } : { ...row, active_date: original, rescheduled_to: null, reschedule_requested_to: next }
  const dates = openOrderDays(['one'], [current])!.get('one')!
  openOrders = [{ ...dates, id: 'one', status: 'assigned', qty: 1, products: 'Example', amount: 475, createdAt: original,
    agent: null, customerName: null, contact2: null, locality: null, notes: null, business: 'MBM', parentDeliveryId: null }]
  return renderToStaticMarkup(<CustomerOrderHistory phone="50000000" waId={null} draft={EMPTY_ORDER} localityNotInList={false} />)
}
it('shows the approved day and keeps the original day distinct, including across years', () => {
  const html = history(true)
  expect(html).toContain('Rescheduled to 4 Jan 2027')
  expect(html).toContain('Original date · 28 Dec 2026')
  expect(html).not.toContain('awaiting approval')
  const target = primaryOpenOrder(openOrders, '2027-01-02', 'MBM')
  expect(prefillFromOpenOrder(target!, []).deliveryDate).toBe(next)
})
it('labels an unapproved request separately and does not offer it as a future open drop', () => {
  const html = history(false)
  expect(html).toContain('assigned · 28 Dec 2026')
  expect(html).toContain('Requested 4 Jan 2027 · awaiting approval')
  expect(html).not.toContain('Rescheduled to')
  expect(primaryOpenOrder(openOrders, '2027-01-02', 'MBM')).toBeNull()
})
it('rejects missing, inconsistent and closed snapshots', () => {
  expect(openOrderDays(['one'], [])).toBeNull()
  expect(openOrderDays(['one'], [{ ...row, active_date: original }])).toBeNull()
  expect(openOrderDays(['one'], [{ ...row, status: 'delivered' }])).toBeNull()
})

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db, createAdminClient: () => db }))
let dateRows: unknown[] = []
const db = {
  auth: { getUser: async () => ({ data: { user: { id: 'staff' } } }) },
  rpc: async (name: string) => ({ data: name === 'get_client_open_orders' ? [{ id: 'one', delivery_date: original, status: 'assigned' }] : [] }),
  from(table: string) {
    return {
      select(columns: string) {
        if (table === 'deliveries') expect(columns).toContain('active_date, rescheduled_to, reschedule_requested_to')
        return this
      },
      in(_field: string, ids: string[]) { expect(ids).toEqual(['one']); return { data: dateRows } },
      eq() { return this },
      maybeSingle() { return { data: null } },
    }
  },
}
it('enriches exactly the returned open orders and fails closed on a missing second read', async () => {
  const { GET } = await import('@/app/api/clients/rating/route')
  const { NextRequest } = await import('next/server')
  const read = () => GET(new NextRequest('https://example.invalid/api/clients/rating?phone=50000000'))
  dateRows = [row]
  expect(await (await read()).json()).toMatchObject({ openOrders: [{ deliveryDate: next, originalDeliveryDate: original, requestedDeliveryDate: null }] })
  dateRows = [{ ...row, active_date: original, rescheduled_to: null, reschedule_requested_to: next }]
  expect(await (await read()).json()).toMatchObject({ openOrders: [{ deliveryDate: original, originalDeliveryDate: original, requestedDeliveryDate: next }] })
  dateRows = []
  expect((await read()).status).toBe(503)
})

it('distinguishes a day entered by operations from an approved reschedule', () => {
  const html = history(true, false)
  expect(html).toContain('Planned for 4 Jan 2027')
  expect(html).toContain('Awaiting CMS validation')
  expect(html).toContain('Original date · 28 Dec 2026')
  expect(html).not.toContain('Rescheduled to')
  expect(primaryOpenOrder(openOrders, '2027-01-02', 'MBM')).toBeNull()
})

it('blocks a draft promising a different day even when the date field is correct', () => {
  const check = (text: string) => conflictsWithDropDay(text, next, original, [next, '2027-01-05'])
  expect(check('We will deliver on Tuesday 5 January.')).toBe(true)
  expect(check('Delivery on 28 December.')).toBe(true)
  expect(check('Delivery on Monday 4 January.')).toBe(false)
  expect(check('Delivery on Monday.')).toBe(false)
  expect(check('The rider will call before delivery.')).toBe(false)
})
