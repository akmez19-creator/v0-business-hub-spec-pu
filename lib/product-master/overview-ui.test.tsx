import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ProductsTab } from '../../components/product-master/products-tab'

const products: object[] = []
vi.mock('swr', () => ({ default: () => ({ data: { success: true, products } }) }))
vi.mock('@/components/product-master/manage-posts', () => ({ ManagePosts: () => null }))
vi.mock('@/components/product-master/bulk-poster-dialog', () => ({ BulkPosterDialog: () => null }))

it.each([
  { quantity: 0, expected: 'Unknown', badge: 'To count' },
  { quantity: 0, last_counted_at: '2026-12-22T20:01:00Z', expected: '2026-12-23', badge: 'Recorded zero' },
  { quantity: 5, expected: '5', badge: 'Low stock' },
  { quantity: 6, expected: '6', badge: 'Recorded' },
  { quantity: 0, has_variants: true, expected: 'Variants', badge: 'Variants' },
  { quantity: 8, soldOut: true, expected: '8', badge: 'Sold out' },
])('shows $badge for a product without changing manual availability', ({ expected, badge, ...stock }) => {
  products[0] = { id: 'fan', name: 'Fan', is_active: true, clientsPerDay: 11, clientsPerWeek: 34, ...stock }
  const html = renderToStaticMarkup(<ProductsTab />)
  expect(html).toContain('Order rows include all statuses')
  expect(html).not.toMatch(/Cl\/day|Cl\/wk|Sort by clients/)
  const row = html.split('aria-expanded="false"').at(-1)!
  expect(row).toContain('>' + expected + '<')
  expect(row).toContain('>' + badge + '<')
  expect(row).toContain('>11<')
  expect(row).toContain('>34<')
  if (badge !== 'Sold out') expect(row).not.toContain('>Sold out<')
  if (badge !== 'Low stock') expect(row).not.toContain('>Low stock<')
})
