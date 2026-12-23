import { createClient } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { GET } from '../../app/api/product-master/overview/route'
import { overviewPeriod, purchaseSummary } from './overview'

vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'test' } } }) } }),
  createAdminClient: () => client,
}))

const transport = vi.fn<typeof fetch>()
const client = createClient('https://offline.invalid', 'test', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: transport },
})
const now = new Date('2026-12-22T20:03:00Z')
afterEach(() => { vi.useRealTimers(); transport.mockReset() })

it('starts today at midnight in Mauritius and keeps the rolling seven-day range', () => {
  expect(overviewPeriod(now)).toEqual({
    todayStart: Date.parse('2026-12-22T20:00:00Z'), since: '2026-12-15T20:03:00.000Z', until: now.toISOString(),
  })
})

it('keeps negotiations separate and only counts committed imports as incoming', () => {
  const rows = ['Ordered', ' Payment Done ', 'SHIPPED TO WAREHOUSE', 'Loaded and Shipped',
    'Partially Loaded and Shipped', 'Message Sent', 'Request Discount', 'Negotiate Shipping',
    'Received', ' received ', 'CANCELLED', 'cancelled', 'pending', 'unknown', null]
    .map((status, i) => ({ status, qty: i + 1 }))
  expect(purchaseSummary(rows)).toEqual({ pos: rows.slice(0, 5), openPOs: 5, openPOQty: 15, negotiatingPOs: 3 })
})

it('loads all five paged sources and counts each order row, keeping sold out independent of the quantity', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const product = { id: 'fan', name: 'Fan', quantity: 0, last_counted_at: now.toISOString(), has_variants: false, sold_out: false }
  const link = { product_id: 'fan' }
  const tables: Record<string, [object, object]> = {
    products: [{ id: 'other', name: 'Lamp' }, product],
    product_aliases: [{ product_id: 'other', alias_name: 'Light' }, { ...link, alias_name: 'Breeze' }],
    purchase_orders: [{ ...link, status: 'Received', qty: 99 }, { product_name: 'Breeze', status: 'Ordered', qty: 4 }],
    deliveries: [{ ...link, created_at: '2026-12-22T19:59:59Z' }, { products: 'Breeze', created_at: '2026-12-22T20:00:00Z' }],
    product_posts: [link, link],
  }
  const paged = new Set<string>()
  transport.mockImplementation(async input => {
    const url = new URL(String(input))
    const table = url.pathname.split('/').at(-1)!
    const params = url.searchParams
    if (table === 'ads_cache') return Response.json({ campaigns: [] })
    if (table === 'campaign_product_links') return Response.json([])
    expect(params.get('order')).toMatch(/\bid\.asc$/)
    if (table === 'deliveries') expect(params.getAll('created_at')).toEqual(['gte.2026-12-15T20:03:00.000Z','lte.2026-12-22T20:03:00.000Z'])
    const [first, last] = tables[table]
    if (params.get('offset') === '1000') {
      paged.add(table)
      return Response.json([last])
    }
    return Response.json(Array.from({ length: 1000 }, (_, i) => ({ ...first, id: String(i) })))
  })
  const response = await GET()
  expect(response.status).toBe(200)
  expect(paged).toEqual(new Set(Object.keys(tables)))
  const { products } = await response.json()
  expect(products).toHaveLength(1001)
  expect(products.at(-1)).toMatchObject({
    ...product, soldOut: false, clientsPerDay: 1, clientsPerWeek: 1001, postsCount: 1001,
    aliases: ['Breeze'], openPOs: 1, openPOQty: 4,
  })
})
