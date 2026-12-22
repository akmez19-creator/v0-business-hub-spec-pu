import { expect, it, vi } from 'vitest'
import { callItemPreview } from './call-order-change'

vi.mock('./call-add-product', () => ({ CallAddProduct: () => null }))

const tray = { id: 'tray', name: 'Ice Tray Mold', price: 0, bundle_prices: { 3: 475 } }

it('shows the paid set count and the matching amendment total', () => {
  expect(callItemPreview(tray, 1)).toMatchObject({ label: 'Sets of 3', amount: 475, offer: 'Set of 3' })
  expect(callItemPreview(tray, 2)).toMatchObject({ label: 'Sets of 3', amount: 950, offer: '2 x Set of 3' })
  expect(callItemPreview({ ...tray, bundle_prices: { 3: 475, 6: 775 } }, 2))
    .toMatchObject({ amount: 775, offer: 'Set of 6' })
})

it('distinguishes three paid offers from six pieces and preserves ordinary multi-buy pricing', () => {
  const towel = { id: 'towel', name: 'Hair Towel', price: 475, is_b1g1: true }
  expect(callItemPreview(towel, 3)).toMatchObject({
    label: 'Paid offers', amount: 1425, offer: 'B1G1 · 3 paid offers = 6 pieces (3 paid + 3 free)',
  })
  expect(callItemPreview({ id: 'fan', name: 'Fan', price: 875, bundle_prices: { 2: 1500 } }, 2))
    .toMatchObject({ label: 'Quantity', amount: 1500, offer: '2 for Rs1500' })
})

it('avoids offering an invalid quantity, an unsafe pack or a sold-out item', () => {
  for (const qty of [0, 1.5, 51, NaN]) expect(callItemPreview(tray, qty)).toMatchObject({ amount: null, offer: '' })
  expect(callItemPreview({ ...tray, bundle_prices: { 999999999: 475 } }, 2)).toMatchObject({ amount: null, offer: '' })
  expect(callItemPreview({ ...tray, sold_out: true }, 1)).toMatchObject({ amount: null, offer: '' })
})
