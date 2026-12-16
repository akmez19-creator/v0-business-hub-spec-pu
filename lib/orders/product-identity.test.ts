import { expect, test } from 'vitest'
import { exactProductId, productFieldsFor, productFieldsForRows } from './product-identity'

const catalogue = [
  { id: 'basket', name: 'Air Fryer Basket' },
  { id: 'paper', name: 'Airfryer Paper' },
  { id: 'styler', name: 'Hot Air Styler', product_variants: [{ attribute_value: 'Pink' }] },
  { id: 'film', name: 'Glass Oil Film Remover' },
]

test('only an ID matching the ordered text can be linked', () => {
  expect(exactProductId('Airfryer Paper', catalogue, 'basket')).toBe('paper')
  expect(exactProductId('Air Fryer Basket - Set of 3', catalogue)).toBe('basket')
  expect(exactProductId('Hot Air Styler - Pink - B1G1 x2', catalogue, 'film')).toBe('styler')
  expect(exactProductId('Hot Air Styler - Grey', catalogue, 'styler')).toBeNull()
  expect(exactProductId('Air Fryer', catalogue)).toBeNull()
})

test('an exact SKU takes priority over a stripped name and duplicates need a verified selection', () => {
  const products = [...catalogue, { id: 'set', name: 'Air Fryer Basket - Set of 3' }, { id: 'other', name: 'Airfryer Paper' }]
  expect(exactProductId('Air Fryer Basket - Set of 3', products, 'basket')).toBe('set')
  expect(exactProductId('Airfryer Paper', products)).toBeNull()
  expect(exactProductId('Airfryer Paper', products, 'other')).toBe('other')
})

test('changes clear stale IDs and preserve unrecognised and combined text', async () => {
  const db = { from: (table: string) => {
    const query = {
      select: () => query, not: () => query, gte: () => query, limit: () => query, eq: () => query,
      in: (_: string, names: string[]) => ({ ...query, data: table === 'products' ? catalogue.filter(p => names.includes(p.name)) : [] }),
      data: [],
    }
    return query
  } } as unknown as Parameters<typeof productFieldsFor>[0]
  const combined = 'Airfryer Paper, Hot Air Styler'
  const basket = [{ products: combined }, { products: 'Unknown item' }, { products: 'Hot Air Styler - Pink - B1G1 x2' }]
  expect(await productFieldsForRows(db, basket)).toEqual([
    { product_id: null, list_product: combined },
    { product_id: null, list_product: 'Unknown item' },
    { product_id: 'styler', list_product: 'Hot Air Styler - Pink - B1G1 x2' },
  ])
  expect(await productFieldsFor(db, null)).toEqual({ product_id: null, list_product: null })
})

test('a failed lookup keeps the booked name and cannot leave a previous ID', async () => {
  const db = { from: () => { throw new Error('Unavailable') } } as unknown as Parameters<typeof productFieldsFor>[0]
  expect(await productFieldsFor(db, 'Hot Air Styler')).toEqual({ product_id: null, list_product: 'Hot Air Styler' })
})
