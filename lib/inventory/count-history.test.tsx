import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { approvalHistory, exportBalance } from './count-history'
import { shelfStatus } from './shelf-status'
import { ApprovedCounts } from '../../components/deliveries/inventory-history'

vi.mock('@/app/dashboard/deliveries/inventory/actions', () => ({ inventoryPurchases: vi.fn() }))

const session = { status: 'approved', reviewed_at: '2026-12-22T20:05:00Z', count_date: '2026-12-22' }
const row = { id: 'new', product_id: 'fan', counted_qty: 0, system_qty: 7, is_baseline: false, stock_counts: session }
it('shows a verified zero without inferring availability or using the old shelf total', () => {
  const history = approvalHistory([
    row, { ...row, id: 'first', counted_qty: 7, is_baseline: true,
      stock_counts: [{...session, reviewed_at: '2026-08-21T14:00:00Z', count_date: '2026-08-21'}] },
    { ...row, id: 'submitted', counted_qty: 60, stock_counts: { ...session, status: 'submitted' } },
    { ...row, id: 'draft', counted_qty: 80, stock_counts: { ...session, status: 'draft' } },
    { ...row, id: 'other', product_id: 'other', counted_qty: 6 },
  ])
  expect(history.fan.map(line => [line.id,line.quantity,line.previous])).toEqual([['new',0,7],['first',7,null]])
  const html = renderToStaticMarkup(<ApprovedCounts rows={history.fan}/>)
  expect(html).toContain('23 Dec 2026')
  expect(html).toContain('22 Dec 2026')
  expect(html).toContain('>-7<')
  expect(html).toContain('>0<')
  expect(html).toContain('>First<')
  const p = {quantity: 0, last_counted_at: session.reviewed_at}
  expect(exportBalance(p, history.fan[0])).toMatchObject({'In Store':0,'Stock Counted':'Yes','Count date':'2026-12-22','Approval date':'2026-12-23'})
  expect(shelfStatus(p).kind).toBe('zero')
})

it('keeps every approved count in descending order without adding them, even across a manual change', () => {
  const rows = Array.from({length:5}, (_,i) => ({...row,id:String(i),counted_qty:290+i,
    stock_counts:{...session,reviewed_at:'2026-08-2'+i+'T14:00:00Z'}}))
  const history = approvalHistory(rows)
  expect(history.fan.map(h => h.quantity)).toEqual([294,293,292,291,290])
  const changed = {quantity: 100,last_counted_at:rows[4].stock_counts.reviewed_at}
  expect(exportBalance(changed, history.fan[0])).toMatchObject({'In Store':100, 'Last approved quantity':294})
})

it('keeps an uncounted balance blank and a positive legacy figure unverified', () => {
  for (const quantity of [null,0,undefined]) {
    expect(exportBalance({quantity},undefined)).toMatchObject({'In Store':'','Stock Counted':'No'})
  }
  expect(exportBalance({quantity:5},undefined)).toMatchObject({'In Store':5,'Stock Counted':'No'})
  expect(shelfStatus({quantity:0,has_variants:true}).kind).toBe('variants')
  expect(shelfStatus({quantity:5}).kind).toBe('low')
  expect(shelfStatus({quantity:6}).kind).toBe('recorded')
})
