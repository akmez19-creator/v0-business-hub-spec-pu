import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EarlierOrderChecks } from '@/components/storekeeper/earlier-order-checks'
import { classifyEarlierOrders, earlierCheckCounts, latestRoundDate, loadEarlierOrders, loadClosingRound, type EarlierOrder } from './earlier-orders'

const shelf: EarlierOrder = {
  id: 'one', order_code: 'A1', active_date: '2026-12-26', contractor_id: 'area', sales_type: 'sale', rider_id: null,
  picked_up_at: null, stock_out: false, stock_out_at: null, replacement_from_van: false,
  van_confirmed_at: null, van_confirmed_by: null, reschedule_stock_mode: null, van_qty: 0,
}
const monday = '2026-12-28'
const tuesday = '2026-12-22'
const names = new Map([['area','Area van']])
const two = [shelf, { ...shelf, order_code: 'A2', id: 'two' }]
function database(input: { sheet?: unknown[]; attempts?: unknown[]; fail?: string; orders?: EarlierOrder[] }) {
  const calls: string[] = []
  const db = { from(table: string) {
    const data = table === 'deliveries' ? input.orders ?? two : table === 'delivery_attempts' ? input.attempts ?? [] : input.sheet ?? []
    const q = {
      select() { return q }, order() { return q }, not() { return q }, eq() { return q },
      gte() { return q }, lt(key: string, day: string) { calls.push(key + '<' + day); return q },
      in(key: string, values: string[]) { calls.push(key + '=' + values.join()); return q },
      limit() { return { data: [{ active_date: tuesday }], error: null } },
      range() { return input.fail === table ? { data: null, error: { message: 'failed' } } : { data, error: null } },
    }
    return q
  } }
  return { db: db as unknown as Parameters<typeof loadEarlierOrders>[0], calls }
}

describe('earlier rider results and opening stock', () => {
  it('keeps two contractor-only rows in scheduling without moving the last real round or excluding the van', async () => {
    const { db, calls } = database({})
    const { day, checks } = await loadClosingRound(db, 'area', monday, '2026-12-27', true)
    expect(day).toBe(tuesday)
    expect(earlierCheckCounts(checks)).toEqual({})
    expect(calls).toContain('active_date<2026-12-28')
    expect(calls).toContain('contractor_id=area')
    expect(calls).toContain('status=pending,assigned')
    expect(calls).toContain('status=delivered,cms,nwd')
    const html = renderToStaticMarkup(<EarlierOrderChecks checks={checks} names={names} today="2026-12-27" canOpen canDispatch />)
    expect(html).toContain('2 unassigned')
    for (const order of two) expect(html).toContain('open-orders?focus=' + order.id)
    expect(html).not.toContain('storekeeper/round/')
    const restricted = renderToStaticMarkup(<EarlierOrderChecks checks={checks} names={names} today="2026-12-27" canOpen={false} canDispatch={false} />)
    expect(restricted).not.toContain('href=')
    expect(restricted).not.toContain('A1')
  })

  it('preserves pending rider results after the stock comes back, even alongside a shelf order', () => {
    const checks = classifyEarlierOrders([shelf, { ...two[1], rider_id: 'rider', reschedule_stock_mode: 'received_back' }], new Set())
    expect(earlierCheckCounts(checks)).toEqual({ area: 1 })
    expect(checks[1].kind).toBe('result')
    expect(latestRoundDate(tuesday, checks, monday)).toBe(shelf.active_date)
    expect(latestRoundDate('2026-12-27', checks, monday)).toBe('2026-12-27')
    const html = renderToStaticMarkup(<EarlierOrderChecks checks={checks} names={names} today="2026-12-27" canOpen canDispatch />)
    expect(html).toContain('round/area?date=2026-12-26&amp;focus=two')
  })

  it.each([{ stock_out: true }, { stock_out_at: 'time' }, { picked_up_at: 'time' }, { replacement_from_van: true },
    { van_qty: 1 }, { reschedule_stock_mode: 'from_van' }, { van_confirmed_by: 'someone' }, { van_confirmed_at: 'time' }])('retains a warning for %o', evidence => {
    const checks = classifyEarlierOrders([{ ...shelf, ...evidence }], new Set())
    expect(checks[0].kind).toBe('stock')
    expect(earlierCheckCounts(checks)).toEqual({ area: 1 })
  })

  it('checks earlier sheet issues and attempts on the order day regardless of current rider', async () => {
    const { db } = database({
      sheet: [{ sheet_date: shelf.active_date, orders: [{ id: 'one' }] }, { sheet_date: shelf.active_date, orders: [] }],
      attempts: [{ attempt_date: shelf.active_date, delivery_id: 'two' }],
    })
    const checks = await loadEarlierOrders(db, monday, ['area'])
    expect(checks.map(r => r.kind)).toEqual(['stock','stock'])
    expect(earlierCheckCounts(checks)).toEqual({ area: 2 })
  })

  it('does not mistake another day or order for this round', async () => {
    const { db } = database({
      sheet: [{ sheet_date: tuesday, orders: [{ id: 'one' }] }, { sheet_date: shelf.active_date, orders: [{ id: 'other' }] }],
      attempts: [{ attempt_date: tuesday, delivery_id: 'two' }],
    })
    expect(earlierCheckCounts(await loadEarlierOrders(db, monday, ['area']))).toEqual({})
  })

  it.each(['rider_sheet_issues','delivery_attempts'])('never clears a warning when %s cannot be checked', async fail => {
    const { db } = database({ fail })
    expect(earlierCheckCounts(await loadEarlierOrders(db, monday, ['area']))).toEqual({ area: 2 })
  })
  it('does not return all clear after a failed delivery read', async () => {
    await expect(loadEarlierOrders(database({ fail: 'deliveries' }).db, monday, ['area'])).rejects.toThrow()
  })
})
