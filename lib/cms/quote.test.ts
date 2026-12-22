import { describe, expect, it } from 'vitest'
import { MAX_QUICK_ORDER_QTY, type QuickOrderProduct } from '../orders/quick-order'
import { cmsQuote } from './quote'

const item: QuickOrderProduct = { id: 'tape', name: 'Aluminium Tape', price: '475.00' }

describe('CMS correction price preview', () => {
  it('uses the best combination of bundle prices and rounds to cents', () => {
    const tiers = { ...item, bundle_prices: { 2: '775', 3: 1200 } }
    expect(cmsQuote(tiers, 4)).toEqual({ label: item.name, amount: 1550, offer: '2 for Rs775' })
    expect(cmsQuote({ ...item, price: '1.10' }, 3)).toMatchObject({ amount: 3.3 })
  })

  it('prices sellable sets using the actual pack tiers', () => {
    const packs = { ...item, price: 0, bundle_prices: { 5: 475, 10: 775 } }
    expect(cmsQuote(packs, 1)).toMatchObject({ amount: 475, offer: 'Set of 5' })
    expect(cmsQuote(packs, 2)).toMatchObject({ amount: 775, offer: 'Set of 10' })
    expect(cmsQuote(packs, 3)).toMatchObject({ amount: 1250, offer: 'Set of 10 & 5' })
  })

  it('keeps a 200-piece pack at one sellable unit and leaves the source unchanged', () => {
    const pack = Object.freeze({ ...item, name: '200 pcs', price: null, bundle_prices: { 200: 475 } })
    expect(cmsQuote(pack, 1)).toEqual({ label: '200 pcs', amount: 475, offer: 'Set of 200' })
    expect(cmsQuote({ ...item, name: '200 pcs' }, 1)).toMatchObject({ amount: 475 })
    expect(cmsQuote(pack, 200)).toHaveProperty('error')
  })

  it('charges only paid units and calls out the linked gift and variant checks', () => {
    const promo = { ...item, name: 'Clips', is_b1g1: true, has_variants: true, price: 0, bundle_prices: { 100: 475 } }
    expect(cmsQuote(promo, 1)).toMatchObject({
      label: 'Clips', amount: 475, offer: expect.stringMatching(/Set of 100.*B1G1.*linked free gift.*variant/i),
    })
    expect(cmsQuote({ ...item, is_b1g1: true }, 2)).toMatchObject({ amount: 950 })
  })

  it('flags variant choices without guessing an override', () => {
    const variants = [{ id: 'blue', product_id: item.id, attribute_name: 'Colour', attribute_value: 'Blue', price_override: 625 }]
    expect(cmsQuote({ ...item, variants }, 1)).toMatchObject({ amount: 475, offer: expect.stringMatching(/variant/i) })
  })

  it.each([0, -1, 1.5, NaN, Infinity, MAX_QUICK_ORDER_QTY + 1, Number.MAX_SAFE_INTEGER])('rejects quantity %s', qty => {
    expect(cmsQuote(item, qty)).toHaveProperty('error')
  })

  it('rejects unavailable items, missing prices and unsafe pack sizes', () => {
    expect(cmsQuote(undefined, 1)).toHaveProperty('error')
    expect(cmsQuote({ ...item, sold_out: true }, 1)).toHaveProperty('error')
    for (const price of [0, null, -1, '12garbage', Infinity, NaN]) {
      expect(cmsQuote({ ...item, price }, 1)).toHaveProperty('error')
    }
    expect(cmsQuote({ ...item, price: 0, bundle_prices: { 999999999: 1 } }, 1)).toHaveProperty('error')
  })
})
