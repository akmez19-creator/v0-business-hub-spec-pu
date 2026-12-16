import { expect, test } from 'vitest'
import { dayLabels, listNamesFor } from './list-labels'
import { matchesProductLabel, productLabel } from './product-label'
import { checkOpeningProducts } from './stock/opening-product-check'
import { liveOpeningRows } from './stock/live-opening-rows'

const names = [
  ['Airfryer Basket', 'Airfryer Paper - B1G1'],
  ['Hot Air Styler', 'Glass Oil Film Remover - B1G1'],
  ['Airfryer Paper', 'Airfryer Basket'],
  ['Glass Oil Film Remover', 'Hot Air Styler'],
]
test('an unrelated label cannot spread to other orders or future bookings', async () => {
  const rows = names.map(([products, list_product]) => ({ products, list_product }))
  const valid = { products: 'Airfryer Paper', list_product: 'Airfryer Paper - B1G1' }
  const history = [...rows, ...rows, valid]
  const db = { from: (table: string) => {
    const q = { data: table === 'deliveries' ? history : [], select: () => q, in: () => q, not: () => q, gte: () => q, limit: () => q, eq: () => q }
    return q
  } }
  const label = dayLabels(history)
  for (const r of rows) {
    expect(productLabel(r)).toBe(r.products)
    expect(label(r.products)).toBe(r.products === valid.products ? valid.list_product : r.products)
  }
  expect(await listNamesFor(db, rows.map(r => r.products))).toEqual(new Map([[valid.products, valid.list_product]]))
})

test('preserves models, explicit pack sizes and genuine offers', () => {
  for (const extra of [' - B1G1 FREE',' - Set of 4 - B1G1',' - 2 x Set of 10 & 5',' - Pack of 3']) {
    expect(matchesProductLabel('Lamp', 'Lamp' + extra)).toBe(true)
  }
  for (const [product,label] of [['Lamp - Pink', 'Lamp - Blue'], ['Lamp - Set of 4','Lamp - Set of 5'], ['Lamp','Lamp holder'], ['Lamp', 'Lamp - B1G1, Pen'], ['Lamp - B1G1', 'Lamp']]) {
    expect(matchesProductLabel(product,label)).toBe(false)
  }
})

test('opening checks separate wrong list labels from stale IDs and leave counts and van units intact', () => {
  const row = { reschedule_at:null, order_confirmation_calls:null, delivery_date:'2026-12-17', rescheduled_to:null, id:'1', products:'Hot Air Styler', product_id:'styler', list_product:'Glass Oil Film Remover - B1G1', qty:3, rider_id:'r', riders:{ name:'Rider' }, status:'assigned', no_stock:false, van_qty:1, replacement_from_van:false }
  const rows = liveOpeningRows([row, { ...row, id:'2', qty:1, product_id:'film', list_product:null }, { ...row, id:'3', qty:2, product_id:null, list_product:null }], [{...row, id:'4', no_stock:true}])
  expect(rows.map(r => r.label)).toEqual(Array(4).fill('Hot Air Styler'))
  expect(rows.map(r => r.vanQty)).toEqual([1,1,1,1])
  expect(checkOpeningProducts(rows, [{id:'styler',name:'Hot Air Styler'}, {id:'film',name:'Glass Oil Film Remover'}])).toMatchObject({
    checked:3, missing:2, conflicts:1, warnings:[{qty:3, ignored:row.list_product, linked:''}, {qty:1, linked:'Glass Oil Film Remover'}],
  })
})
