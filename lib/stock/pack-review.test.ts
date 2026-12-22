import { describe, expect, it } from 'vitest'
import type { QuickOrderProduct } from '../orders/quick-order'
import { packReview } from './pack-review'

const product = Object.freeze({
  id: 'tray', name: 'Ice Tray Mold', price: 0, bundle_prices: Object.freeze({ 3: '475.00' }),
  is_b1g1: false, has_variants: false,
})
const order = Object.freeze({
  products: product.name, product_id: product.id, list_product: 'Ice Tray Mold - Set of 3',
  sales_type: 'sale', qty: 2, amount: '475.00',
})

describe('pre-dispatch set price review', () => {
  it('explains the precise one-set vs two-set discrepancy without changing the order', () => {
    expect(packReview(order, product)).toBe('The saved total of Rs 475 matches 1 set of 3 (3 pieces). The order lists 2 sets of 3 (6 pieces), normally Rs 950. Confirm the agreed quantity and price before packing.')
    expect(packReview({ ...order, qty: 1 }, product)).toBeNull()
    expect(packReview({ ...order, amount: 950 }, product)).toBeNull()
    expect(order.qty).toBe(2)
  })

  it('uses exact cents, whole sets and the matching product ID even for a 200-piece pack', () => {
    const pack = { ...product, price: '0.00', bundle_prices: { 200: '10.10' }, sold_out: true }
    const row = { ...order, amount: 30.3, list_product: 'Ice Tray Mold - Set Of 200' }
    expect(packReview(row, [{ ...pack, id: 'other' }, pack])).toContain('Rs 30.30 matches 3 sets of 200 (600 pieces)')
    expect(packReview({ ...row, amount: 30.31 }, pack)).toBeNull()
    expect(packReview({ ...row, amount: 20.2 }, pack)).toBeNull()
    expect(packReview({ ...row, qty: 200 }, pack)).toBeNull()
  })

  it('does not infer a missing catalogue link or trust a stale label, different model or mixed order', () => {
    expect(packReview(order)).toBeNull()
    expect(packReview(order, [])).toBeNull()
    for (const changes of [
      { product_id: null }, { product_id: 'wrong' }, { list_product: null }, { products: null },
      { list_product: 'Other - Set of 3' }, { list_product: 'Ice Tray Mold - Set of 4' },
      { products: 'Ice Tray Mold V2', list_product: 'Ice Tray Mold V2 - Set of 3' },
      { products: 'Ice Tray Mold, Other' }, { products: 'Ice Tray Mold - B1G1' },
      { list_product: 'Ice Tray Mold - 2 x Set of 3' },
    ]) expect(packReview({ ...order, ...changes }, product)).toBeNull()
  })

  it('does not flag non-sales, free gifts, discounted prices or ambiguous pricing', () => {
    for (const sales_type of ['refund', 'trade_in', 'exchange', 'free_item', 'drop_off', null]) {
      expect(packReview({ ...order, sales_type }, product)).toBeNull()
    }
    expect(packReview({ ...order, discounted: true }, product)).toBeNull()
    const pricingChanges: (Partial<QuickOrderProduct> & { promo_price?: number })[] = [
      { price: 475 }, { is_b1g1: true }, { promo_price: 300 }, { has_variants: true },
      { bundle_prices: { 3: 475, 6: 875 } }, { bundle_prices: null }, { bundle_prices: { 3: '475!' } },
    ]
    for (const changes of pricingChanges) expect(packReview(order, { ...product, ...changes })).toBeNull()
  })

  it('ignores arbitrary totals, nonpositive orders, fractions, unsafe quantities and oversized tiers', () => {
    for (const amount of [null, 0, 99, 475.001, '475oops', '1e2', '475.01', Infinity, NaN, 475 * 51]) {
      expect(packReview({ ...order, amount }, product)).toBeNull()
    }
    for (const qty of [null, 0, -1, 1.5, 51, Infinity, NaN]) {
      expect(packReview({ ...order, qty }, product)).toBeNull()
    }
    expect(packReview({ ...order, list_product: 'Ice Tray Mold - Set of 99999999' },
      { ...product, bundle_prices: { 99999999: 475 } })).toBeNull()
  })
})
