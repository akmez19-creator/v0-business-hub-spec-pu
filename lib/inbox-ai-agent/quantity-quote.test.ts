import { expect, it } from 'vitest'
import type { LinkedItem } from './held-review-store'
import { quantityQuote } from './quantity-quote'
import { decide } from './gate'

const mat: LinkedItem = { id: 'mat', name: 'Bath Mat', price: '475.00', sold_out: false,
  has_variants: false, is_b1g1: false, bundle_prices: null, ad_name: 'MBM - Bath Mat - 1' }
const pitch = 'Bath Mat is Rs 475, including free home delivery. Would you like to order one?'
const fan = { ...mat, id: 'fan', name: 'Portable Fan', price: 875, bundle_prices: { 2: 1500 }, ad_name: 'MBM - Portable Fan - 4' }
const set = { ...mat, price: 0, bundle_prices: { 3: 475 }, ad_name: 'DBM - Bath Mat - Set of 3 - 1' }
const bonus = { ...mat, is_b1g1: true, ad_name: 'MBM - Bath Mat - B1G1 - 1' }

it.each(['two please! How much will it cost?', 'I want to buy 2 units. how much it costs and what about delivery?',
  'How much for two?', 'price for 2 units please', 'Need two pieces'])('quotes the full price only for %s', text => {
  const quote = quantityQuote(mat, mat.name, text, pitch)
  expect(quote).toEqual({ qty: 2, amount: 950, reply: 'Bath Mat — Rs 950 for 2 units, including free home delivery.' })
  expect(quantityQuote(mat, null, text, null)).toEqual(quote)
  expect(decide({ business: 'MBM', channel: 'messenger', thread: { outsideWindow: false, adId: '1' },
    ordersEnabled: true, openOrders: 0, previousOutbound: pitch, today: '2026-12-28',
    assist: { success: true, reply: quote!.reply, readyToOrder: false } })).toEqual({ kind: 'send', reply: quote!.reply, order: null })
})

it('uses the exact two-unit price when available and never gives a three-unit discount to two', () => {
  expect(quantityQuote(fan, fan.name, 'How much for 2?', null)).toEqual({
    qty: 2, amount: 1500, reply: 'Portable Fan — Rs 1,500 for 2 units, including free home delivery.',
  })
  expect(quantityQuote({ ...fan, bundle_prices: { 3: 2200 } }, fan.name, 'I want two', null)?.amount).toBe(1750)
})

it('quotes two sets using all the pieces and a bonus offer only for two explicit pieces', () => {
  const setPitch = pitch.replace('Bath Mat', 'Bath Mat (Set of 3)')
  const freePitch = pitch.replace('475', '475 (Buy 1 Get 1 Free)')
  expect(quantityQuote(set, 'Bath Mat - Set of 3', 'Need 2 set', setPitch)).toEqual({
    qty: 6, amount: 950, reply: 'Bath Mat — Rs 950 for 2 sets of 3 (6 pieces total), including free home delivery.',
  })
  expect(quantityQuote(bonus, mat.name, 'How much for two pieces?', freePitch)).toEqual({
    qty: 1, amount: 475, reply: 'Bath Mat — Rs 475 for 2 pieces (Buy 1 Get 1 Free), including free home delivery.',
  })
  for (const item of [bonus, set]) {
    for (const text of ['How much for two?', '2 please', 'Need 2 units', 'I want two packs'])
      expect(quantityQuote(item, mat.name, text, null)).toBeNull()
  }
  expect(quantityQuote(mat, mat.name, 'Need 2 set', null)).toBeNull()
  expect(quantityQuote(bonus, mat.name, 'Need 2 sets', null)).toBeNull()
  expect(quantityQuote(set, mat.name, 'Need 2 pieces', null)).toBeNull()
  expect(quantityQuote(set, mat.name, 'Need 2 sets', pitch)).toBeNull()
  expect(quantityQuote(bonus, mat.name, 'Need 2 pieces', pitch)).toBeNull()
})

it.each(['', pitch.replace('Mat', 'Towel'), pitch.replace('475', '450'), pitch + ' Confirmed.',
  'Bath Mat Rs 475', 'Bath Mat — Rs 950 for 2 units, including free home delivery.'])(
  'requires the exact matching prior invitation: %s', previous => {
    expect(quantityQuote(mat, mat.name, 'How much for two?', previous)).toBeNull()
  })

it.each(['2', 'Two units', 'Cancel two', 'Make it 2', 'Need 2 instead', 'How much for 2 and one more?',
  'How much for two?\nNeed delivery', 'Need 2 tomorrow', 'I want 2 blue', 'Need 2. Wrong order.',
  'I want two jobs', 'Need 2 then call 55551234', 'How much for 2 fans?', 'Two or three?', '22 please',
  'Two please! How much will it cost? What time?', 'How much for two? https://example.com'])(
  'does not extract a price request from %s', text => {
    expect(quantityQuote(mat, mat.name, text, pitch)).toBeNull()
  })

it('rejects mismatched or malformed offers', () => {
  for (const delta of [{ ad_name: null }, { ad_name: 'Other' }, { has_variants: true }, { sold_out: true },
    { promo_price: '299' }, { price: '475?' }, { price: 0 }, { price: null }, { bundle_prices: { 2: 300 } },
    { bundle_prices: { 2: 800, 3: 1200 } }, { bundle_prices: { 2: [800] } }, { is_b1g1: true }])
    expect(quantityQuote({ ...mat, ...delta } as LinkedItem, mat.name, 'How much for two?', null)).toBeNull()
  expect(quantityQuote(mat, 'Other', 'How much for two?', null)).toBeNull()
  expect(quantityQuote(set, 'Bath Mat - Set of 4', 'Need 2 sets', null)).toBeNull()
  expect(quantityQuote({ ...set, bundle_prices: { 30: 500 }, ad_name: 'Bath Mat - Set of 30' }, null, 'Need 2 sets', null)).toBeNull()
})
