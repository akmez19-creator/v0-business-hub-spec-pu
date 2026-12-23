import { beforeEach, expect, it, vi } from 'vitest'
import { updateOrderAsAgent } from '../agent-actions'
import { editedSaleName, parseOrderLines, saleProductText } from './order-lines'
import { agentSaleFields } from './product-identity'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/agent-activity', () => ({ recordAgentActivity: vi.fn() }))
vi.mock('@/lib/allocation/resolve', () => ({ reroutePatch: async () => null }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db, createAdminClient: () => db }))

const catalogue = [
  { id: 'fan', name: 'Portable Fan' },
  { id: 'glue', name: 'Caulking Glue' },
  { id: 'funnel', name: 'Funnel', is_b1g1: true },
  { id: 'film', name: 'Film' },
  { id: 'radio', name: 'Radio' },
  { id: 'model', name: 'Radio X2' },
  { id: 'pen', name: 'Pen x2' },
  { id: 'lamp', name: 'Lamp', product_variants: [{ attribute_value: 'Blue' }, { attribute_value: 'Blue x2' }] },
]
const initial = {
  id: 'order', status: 'pending', sales_type: 'sale', products: 'Portable Fan', list_product: 'Portable Fan',
  product_id: 'fan', qty: 1, amount: 875, rider_id: 'rider', stock_out: false,
}
let order = { ...initial }
const update = vi.fn()
const audit = vi.fn()
const db = {
  auth: { getUser: async () => ({ data: { user: { id: 'agent' } } }) },
  from(table: string) {
    const query = {
      data: [] as unknown[],
      select: () => query, eq: () => query, not: () => query, gte: () => query, limit: () => query,
      in: (_column: string, names: string[]) => {
        if (table === 'products') query.data = catalogue.filter(p => names.includes(p.name))
        return query
      },
      single: async () => ({ data: table === 'profiles' ? { role: 'marketing_agent' } : order }),
      update: (values: object) => { update(values); return query },
      insert: (log: object[]) => { audit(log); return query },
    }
    return query
  },
}
beforeEach(() => { order = { ...initial }; vi.clearAllMocks() })

it.each([
  ['Portable Fan', 'Portable Fan', 2, 1500, 'sale'],
  ['Caulking Glue', 'Caulking Glue', 3, 999, 'SALES'],
  ['Funnel', 'Funnel - B1G1', 2, 950, 'sale'],
] as const)('saves %s quantity once and retains the original packing name and rider fields', async (name, label, qty, amount, sales_type) => {
  Object.assign(order, { products: name, list_product: label, sales_type, product_id: catalogue.find(p => p.name === name)?.id })
  for (const products of [name, `${label} x${qty}`]) {
    const result = await updateOrderAsAgent(order.id, { products, qty, amount }, 'Customer confirmed')
    expect(result).toMatchObject({ ok: true, changed: 2 })
    expect(update).toHaveBeenLastCalledWith({ qty, amount, updated_at: expect.any(String) })
    expect(audit.mock.lastCall?.[0].map((r: { field: string }) => r.field)).toEqual(['qty', 'amount'])
  }
})

it('records the actual replacement once with a distinct B1G1 packing label', async () => {
  await updateOrderAsAgent(order.id, { products: 'Funnel - B1G1 x2', qty: 2, amount: 950 }, 'Changed product')
  expect(update).toHaveBeenCalledWith({
    products: 'Funnel', list_product: 'Funnel - B1G1', product_id: 'funnel',
    qty: 2, amount: 950, updated_at: expect.any(String),
  })
  expect(audit.mock.lastCall?.[0][0]).toMatchObject({ field: 'products', new_value: 'Funnel' })
})

it('keeps assigned orders locked for agents and leaves exchange text alone', async () => {
  order.status = 'assigned'
  expect(await updateOrderAsAgent(order.id, { qty: 3 }, 'Test')).toHaveProperty('error')
  expect(update).not.toHaveBeenCalled()
  Object.assign(order, { status: 'pending', sales_type: 'exchange' })
  await updateOrderAsAgent(order.id, { products: 'Caulking Glue x3', qty: 3 }, 'Exchange')
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ products: 'Caulking Glue x3' }))
})

it('distinguishes genuine names, combined baskets, unverified strings, mismatches, sets and offers', async () => {
  const fields = (text: string) => agentSaleFields(db as unknown as Parameters<typeof agentSaleFields>[0], text, 2, order)
  for (const name of ['Missing x2', 'Radio X2', 'Radio x2', 'Pen x2', 'Lamp - Blue x2', 'Film x3',
    'Film - B1G1 FREE x2', 'Film x2, Funnel', 'Film x2 + Funnel', 'Film x2; Funnel']) {
    expect((await fields(name)).products).toBe(name)
  }
  for (const name of ['Film - Set of 200', 'Film - 2 x Set of 10', 'Film - B1G1', 'Lamp - Blue - B1G1']) {
    expect((await fields(`${name} ×2`)).products).toBe(name)
  }
  expect((await fields('Portable Fan ×2')).products).toBe('Portable Fan')
  const unavailable = { from: () => { throw new Error('Offline') } } as unknown as Parameters<typeof agentSaleFields>[0]
  expect(await agentSaleFields(unavailable, 'Film x2', 2, order)).toEqual({
    products: 'Film x2', list_product: 'Film x2', product_id: null,
  })
})

it('keeps per-line quantities only in a mixed cart and recognises exact model names first', () => {
  const fan = { name: 'Portable Fan', quantity: 2 }
  const glue = { name: 'Caulking Glue', quantity: 3 }
  expect(saleProductText([fan])).toBe('Portable Fan')
  expect(saleProductText([glue])).toBe('Caulking Glue')
  expect(saleProductText([fan, glue])).toBe('Portable Fan x2, Caulking Glue x3')
  const products = catalogue.map(p => ({ ...p, price: 500 }))
  const parsed = parseOrderLines('Radio X2, Pen x2, Film - Set of 200 x2, Portable Fan x2', products)
  expect(parsed.map(line => [line.product?.id, line.qty])).toEqual([
    ['model', 1], ['pen', 1], ['film', 2], ['fan', 2],
  ])
})

it('keeps the selected model, set and withdrawn offer without transferring an old offer to a replacement', () => {
  const products = catalogue.map(p => ({ ...p, price: 500 }))
  const current = (productsText: string, qty: number, replacement?: typeof products[number]) => {
    const [line] = parseOrderLines(productsText, products)
    return editedSaleName(replacement ?? line.product!, line.variant, line, { products: productsText, qty })
  }
  expect(current('Portable Fan', 1)).toBe('Portable Fan')
  expect(current('Funnel', 2)).toBe('Funnel')
  expect(current('Funnel - B1G1 x2', 2)).toBe('Funnel - B1G1')
  expect(current('Film - Set of 200 x2', 2)).toBe('Film - Set of 200')
  expect(current('Radio X2', 2)).toBe('Radio X2')
  expect(current('Film x2', 3)).toBe('Film x2')
  expect(current('Film - B1G1', 2)).toBe('Film - B1G1')
  expect(current('Film - B1G1', 2, products[0])).toBe('Portable Fan')
  expect(current('Portable Fan', 2, products[2])).toBe('Funnel - B1G1')
})
