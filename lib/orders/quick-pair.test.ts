import { describe, expect, it } from 'vitest'
import { MAX_QUICK_ORDER_QTY } from './quick-order'
import { pairUnitLabel, quotePair } from './quick-pair'

const fan = { id: 'fan', name: 'Portable Fan', price: '875.00', bundle_prices: { 2: 1500 } }
const tray = { id: 'tray', name: 'Ice Tray Mold', price: 0, bundle_prices: { 3: '475.00' } }
const funnel = { id: 'funnel', name: 'Funnel', price: 475, is_b1g1: true }
const pick = (productId: string, qty = 1) => ({ productId, qty })

describe('two products in Quick Order', () => {
  it('keeps paid set counts even when the count equals the pack size', () => {
    for (const qty of [1, 2, 3, 6, MAX_QUICK_ORDER_QTY]) {
      expect(quotePair([fan, tray], [pick('tray', qty), pick('fan', 2)])).toEqual({
        lines: [
          { productId: 'tray', offer: 'set:3', name: tray.name, qty, amount: 475 * qty },
          { productId: 'fan', offer: 'unit', name: fan.name, qty: 2, amount: 1500 },
        ],
        total: 475 * qty + 1500,
      })
    }
    expect(pairUnitLabel(tray)).toBe('Sets of 3')
    expect(pairUnitLabel(fan)).toBe('Units')
  })

  it('charges paid B1G1 packs once and leaves free items to the existing fulfilment rules', () => {
    expect(quotePair([fan, funnel], [pick('fan'), pick('funnel', 2)])).toEqual({
      lines: [
        { productId: 'fan', offer: 'unit', name: fan.name, qty: 1, amount: 875 },
        { productId: 'funnel', offer: 'b1g1', name: funnel.name, qty: 2, amount: 950 },
      ],
      total: 1825,
    })
    expect(pairUnitLabel(funnel)).toBe('B1G1 packs')
  })

  it('uses the cheapest valid combination of ordinary multi-buy tiers', () => {
    const tape = { id: 'tape', name: 'Tape', price: 475, bundle_prices: { 2: 775, 3: 1200 } }
    expect(quotePair([tape, fan], [pick('tape', 4), pick('fan')])).toMatchObject({
      lines: [{ amount: 1550 }, { amount: 875 }], total: 2425,
    })
  })

  it('uses catalogue fields only, rounds the combined total to cents and preserves the inputs', () => {
    const pen = Object.freeze({ id: 'pen', name: ' Pen ', price: '0.10' })
    const cup = Object.freeze({ id: 'cup', name: 'Cup', price: null, bundle_prices: { 200: '0.20' } })
    const forged = Object.freeze({ ...pick('pen'), name: 'Wrong', amount: 1000 })
    expect(quotePair([pen, cup], [forged, pick('cup')])).toEqual({
      lines: [
        { productId: 'pen', offer: 'unit', name: 'Pen', qty: 1, amount: 0.1 },
        { productId: 'cup', offer: 'set:200', name: 'Cup', qty: 1, amount: 0.2 },
      ],
      total: 0.3,
    })
    expect(pairUnitLabel(cup)).toBe('Sets of 200')
  })

  it('requires exactly two unique catalogue IDs and distinct normalized names', () => {
    for (const selected of [[], [pick('fan')], [pick('fan'), pick('tray'), pick('funnel')],
      [pick('fan'), pick('fan', 2)], [pick('fan'), pick('')], [pick('fan'), pick('unknown')]]) {
      expect(quotePair([fan, tray, funnel], selected)).toHaveProperty('error')
    }
    const pair = [pick('fan'), pick('tray')]
    expect(quotePair([fan, tray, { ...tray, price: 200 }], pair)).toHaveProperty('error')
    expect(quotePair([fan, { ...tray, name: ' PORTABLE-Fàn! ' }], pair)).toHaveProperty('error')
    expect(quotePair([fan, { ...tray, name: '---' }], pair)).toHaveProperty('error')
  })

  it.each([0, -1, 1.5, NaN, Infinity, MAX_QUICK_ORDER_QTY + 1, '2' as unknown as number])(
    'rejects the whole pair for invalid quantity %s', qty => {
      expect(quotePair([fan, tray], [pick('fan'), pick('tray', qty)])).toHaveProperty('error')
    })

  it('refuses unavailable items, variants, promotional prices and ambiguous or invalid packs', () => {
    const item = { id: 'item', name: 'Towel', price: 475 }
    const changes: Partial<Parameters<typeof quotePair>[0][number]>[] = [
      { sold_out: true }, { has_variants: true }, { product_variants: [{ id: 'red' }] },
      { variants: [{ id: 'red', product_id: item.id, attribute_name: 'Colour', attribute_value: 'Red' }] },
      { promo_price: '399.00' }, { price: 0, bundle_prices: { 3: 475, 6: 800 } },
      { is_b1g1: true, bundle_prices: { 2: 775 } }, { price: 0 }, { price: null },
      { price: '475?' }, { price: 0, bundle_prices: { 999999999: 475 } },
    ]
    for (const change of changes) {
      expect(quotePair([fan, { ...item, ...change }], [pick('fan'), pick('item')])).toHaveProperty('error')
    }
  })
})
