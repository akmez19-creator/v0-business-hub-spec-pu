import { expect, test } from 'vitest'
import { upcomingProducts } from './upcoming-products'

test('covers unconfirmed work and later reattempts without counting closed orders or doubling quantities', () => {
  const base = {active_date:'2026-12-18', delivery_date:'2026-12-18', status:'pending', products:'Air Fryer Basket - Set Of 3', product_id:null, list_product:'Airfryer Paper - B1G1', qty:2, rescheduled_to:null}
  const days = upcomingProducts([
    base, {...base, status:'cancelled'}, {...base, status:'delivered'}, {...base, status:'cms'},
    {...base, status:'assigned', product_id:'paper', list_product:null},
    {...base, active_date:'2027-01-12', status:'cms', rescheduled_to:'2027-01-12', products:'Automatic Sweeping Robot x2', product_id:'robot', list_product:null},
  ], [{id:'basket',name:base.products}, {id:'paper',name:'Airfryer Paper'}, {id:'robot',name:'Automatic Sweeping Robot'}])
  expect(days.get('2026-12-18')).toMatchObject({orders:2,units:4,matchedByName:2,review:2,ignored:2})
  expect(days.get('2027-01-12')).toMatchObject({orders:1,units:2,linked:2,review:0})
})
