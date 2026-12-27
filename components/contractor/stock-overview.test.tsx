import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { StockOverview } from './stock-overview'

const riders = [{ id: 'a', name: 'Alex' }, { id: 'b', name: 'Bea' }]
const base = { customer_name: 'Customer', products: 'Fan', status: 'assigned' }

it('counts unassigned stock once whether the rider field is missing or null', () => {
  const html = renderToStaticMarkup(<StockOverview initialGenerated riders={riders}
    deliveries={[{ ...base, id: 'one', rider_id: null, qty: 2 }, { ...base, id: 'two', qty: 1 }]}
    partnerDeliveries={[]} />)
  expect(html).toContain('UN:3')
  expect(html).toContain('(2 items, 2 riders)')
})

it('uses each partner delivery’s rider and keeps CMS and exchange returns separate', () => {
  const html = renderToStaticMarkup(<StockOverview initialGenerated riders={riders}
    deliveries={[
      { ...base, id: 'one', rider_id: 'a', status: 'cms', qty: 2 },
      { ...base, id: 'two', rider_id: 'a', status: 'delivered', sales_type: 'exchange', return_product: 'Old unit', qty: 1 },
    ]}
    partnerDeliveries={[{ id: 'partner', rider_id: 'b', product: 'Fan', qty: 4, status: 'assigned' }]} />)
  expect(html).toContain('AL:3')
  expect(html).toContain('BE:4')
  expect(html).toContain('CMS Returns')
  expect(html).toContain('Collected Returns')
  expect(html).toContain('Old unit')
  expect(html).toContain('EXCHG')
})
