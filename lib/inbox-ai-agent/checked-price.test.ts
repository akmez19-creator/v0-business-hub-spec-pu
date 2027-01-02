import { expect, it } from 'vitest'
import { checkedPrice } from './checked-price'
import type { LinkedItem } from './held-review-store'
import { directPriceRequest } from './held-clarification'

const item = {id:'test',name:'Funnel',price:'475.00',sold_out:false,bundle_prices:null,has_variants:false,is_b1g1:false}
const bogo = {...item,is_b1g1:true,ad_name:'MBM - Funnel - B1G1 - 1'}
const set = {...item,name:'Ice Tray Mold',price:0,bundle_prices:{3:475},ad_name:'DBM - Ice Tray Mold - Set of 3 - 2'}

it('keeps paid units, physical pieces and the bundle price distinct', () => {
  expect(checkedPrice(item)).toEqual({qty:1,amount:475,reply:'Funnel — Rs 475.'})
  expect(checkedPrice(bogo,'Funnel')).toEqual({qty:1,amount:475,reply:'Funnel (Buy 1 Get 1 Free) — Rs 475.'})
  expect(checkedPrice(set,'Ice Tray Mold - Set of 3')).toEqual({qty:3,amount:475,reply:'Ice Tray Mold (Set of 3) — Rs 475.'})
  expect(checkedPrice(set,'Ice Tray Mold - Set of 4')).toBeNull()
  expect(checkedPrice(bogo,'Soap - B1G1')).toBeNull()
})

const unverified: LinkedItem[] = [{...set,ad_name:'DBM - Ice Tray Mold - Set of 4'}, {...set,bundle_prices:{3:475,6:800}},
  {...bogo,is_b1g1:false}, {...bogo,ad_name:null}, {...bogo,has_variants:true}, {...bogo,promo_price:'425'},
  {...bogo,price:0},{...bogo,sold_out:true},{...bogo,bundle_prices:{2:800}},{...bogo,ad_name:'Funnel - B1G1 - Rs 395'},
  {...item,price:'not set'},{...item,ad_name:'Funnel - Set of 2'}]

it.each(unverified)('holds unverified offers · %#', product => {
  expect(checkedPrice(product)).toBeNull()
})

it('checks the complete request including the other messages', () => {
  const question='Can you check the price of a product?'
  expect(directPriceRequest([question])).toBe(true)
  for (const extra of ['Cancel', '2', 'and another item', 'I want to work as a rider', 'wrong place'])
    expect(directPriceRequest([question,extra])).toBe(false)
})
