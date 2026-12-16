import { expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { GET } from './route'

const { rows, issues } = vi.hoisted(() => ({
  rows: [
    ['Airfryer Basket', 'Airfryer Paper - B1G1'],
    ['Airfryer Paper', 'Airfryer Paper - B1G1'],
    ['Hot Air Styler', 'Glass Oil Film Remover - B1G1'],
    ['Glass Oil Film Remover', 'Glass Oil Film Remover - B1G1'],
  ].map(([products, list_product], i) => ({
    products, list_product, id: String(i), rider_id: 'r', riders: { name: 'Test Rider' },
    locality: 'Pailles', customer_name: 'Order ' + i, status: 'assigned', qty: i + 1, amount: 100,
    order_confirmation_calls: { outcome: 'confirmed' },
  })),
  issues: vi.fn(),
}))

vi.mock('@/lib/stock-carryover-data', () => ({ loadRiderCarryover: async () => [] }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u' } } }) } }),
  createAdminClient: () => ({ from(table: string) {
    const query = {
      select: () => query, eq: () => query, in: () => query, not: () => query, order: () => query, limit: () => query,
      single: () => ({ data: { role: 'admin' } }), maybeSingle: () => ({ data: null }), insert: issues,
      range: () => ({ data: table === 'deliveries' ? rows : [] }), data: [],
    }
    return query
  } }),
}))

const labels = ['Airfryer Basket', 'Airfryer Paper - B1G1', 'Hot Air Styler', 'Glass Oil Film Remover - B1G1']
it('keeps distinct orders and stock totals in the real Excel export and print snapshot', async () => {
  const response = await GET(new Request('https://example.test/api/storekeeper/rider-sheet'))
  const book = XLSX.read(await response.arrayBuffer(), { type: 'array' })
  for (const sheet of ['All','Test Rider']) {
    const lines = XLSX.utils.sheet_to_json<Array<string|number>>(book.Sheets[sheet], { header: 1 })
    expect(lines.slice(1,5).map(r => r[5])).toEqual(labels)
    expect(lines.slice(-4).map(r => [r[5], r[4]])).toEqual(labels.map((l,i) => [l, i+1]).reverse())
  }
  expect(issues.mock.calls[0][0].orders.map((o: {printedLabel:string}) => o.printedLabel)).toEqual(labels)
})
it('prints each correct product on the order and in the PDF stock summary', async () => {
  const response = await GET(new Request('https://example.test/api/storekeeper/rider-sheet?format=pdf'))
  const pdf = Buffer.from(await response.arrayBuffer()).toString('latin1')
  expect(pdf).toMatch(/^%PDF/)
  for (const label of labels) expect(pdf.split('(' + label + ')').length - 1).toBe(2)
})
