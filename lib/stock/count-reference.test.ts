import { describe, expect, it } from 'vitest'
import { advertisedProducts, countHistory, shelfTotal, splitLoad } from './count-reference'
import { liveOpeningRows } from './live-opening-rows'
import type { LiveOpeningRow } from './opening-stock'

const catalogue = [
  { id: 'fan', name: 'Desk Fan', product_variants: [{ attribute_value: 'Blue' }] },
  { id: 'tray', name: 'Ice Tray' },
  { id: 'paper', name: 'Airfryer Paper - Set of 200' },
]
const row: LiveOpeningRow = {
  product: 'Desk Fan', label: 'Fan', qty: 3, riderId: 'r1', rider: 'Rider', noStock: false,
}

describe('shelf count opening reference', () => {
  it('partitions the confirmed load without deducting van or issued units twice', () => {
    const { load } = splitLoad([
      { ...row, vanQty: 1, issued: true },
      { ...row, vanQty: 2, issued: false },
      { ...row, fromVan: true, issued: true },
    ], catalogue)
    expect(load.fan).toEqual({ planned: 9, carried: 6, issued: 2, stillToIssue: 1, priorIssue: 0, notLoaded: 0 })
    expect(load.fan.carried + load.fan.issued + load.fan.stillToIssue).toBe(load.fan.planned)
    expect(shelfTotal('11')).toBe(11)
  })

  it('bounds the van share and honours a recorded zero over an older carry flag', () => {
    const { load } = splitLoad([
      { ...row, vanQty: 8 }, { ...row, vanQty: -1, issued: true }, { ...row, fromVan: true, vanQty: 0 },
    ], catalogue)
    expect(load.fan).toMatchObject({ planned: 9, carried: 3, issued: 3, stillToIssue: 3 })
  })

  it('includes confirmed unassigned demand and separates shortages and issues without a current call', () => {
    const day = '2026-12-23'
    const order = {
      id: 'confirmed', rider_id: null, riders: null, status: 'pending', products: 'Desk Fan',
      delivery_date: day, list_product: null, qty: 2, van_qty: 0, replacement_from_van: false,
      no_stock: false, reschedule_at: null,
      order_confirmation_calls: { outcome: 'confirmed', called_at: '2026-12-22T10:00:00Z', result_reason: null },
    }
    const noCall = { ...order, id: 'waiting', order_confirmation_calls: null }
    const short = { ...noCall, id: 'short', no_stock: true, qty: 4 }
    const rows = liveOpeningRows([
      order, noCall, short, { ...noCall, id: 'prior', qty: 5, stock_out: true },
      { ...order, id: 'cancelled', order_confirmation_calls: { ...order.order_confirmation_calls, outcome: 'cancelled' } },
      { ...order, id: 'old', reschedule_at: '2026-12-22T11:00:00Z' },
    ], [short, { ...short, id: 'rolled', qty: 1 }], day)
    expect(splitLoad(rows, catalogue).load.fan).toEqual({
      planned: 2, carried: 0, issued: 0, stillToIssue: 2, priorIssue: 5, notLoaded: 5,
    })
  })

  it('keeps pack quantities even for branded set names, offer suffixes and multi-pack labels', () => {
    const { load, unresolved } = splitLoad([
      { ...row, product: 'Airfryer Paper - Set of 200', qty: 1 },
      { ...row, product: 'Ice Tray - Set of 3 x2', qty: 2 },
      { ...row, product: 'Desk Fan - B1G1 x2', qty: 2 },
    ], catalogue)
    expect(unresolved).toBe(0)
    expect([load.paper.planned, load.tray.planned, load.fan.planned]).toEqual([1, 2, 2])
  })

  it('matches an exact variant, separating conflicting links and combined order text for review', () => {
    const { load, unresolved } = splitLoad([
      { ...row, product: 'Desk Fan - Blue', productId: 'fan' },
      { ...row, product: 'Desk Fan - Blue', productId: 'tray' },
      { ...row, product: 'Desk Fan - Red', productId: 'fan' },
      { ...row, product: 'Ice Tray, Desk Fan', productId: 'tray' },
      { ...row, product: 'Unknown', listName: 'Ice Tray' },
    ], catalogue)
    expect(unresolved).toBe(4)
    expect(Object.keys(load)).toEqual(['fan'])
    expect(load.fan.planned).toBe(3)
  })

  it('requires a matching ID when a variant and a standalone product share the same name', () => {
    const blue = { ...row, product: 'Desk Fan - Blue' }
    const { load, unresolved } = splitLoad([
      blue, { ...blue, productId: 'fan', qty: 1 }, { ...blue, productId: 'blue', qty: 2 },
    ], [...catalogue, { id: 'blue', name: 'Desk Fan - Blue' }])
    expect(unresolved).toBe(1)
    expect([load.fan.planned, load.blue.planned]).toEqual([1, 2])
  })
})

it('lists each advertised product once and counts only distinct unlinked or unavailable active campaigns', () => {
  const active = ['a', 'b', 'missing', 'missing', 'null', 'retired'].map(id => ({ id, status: 'ACTIVE' }))
  const links = [
    { campaign_id: 'a', product_id: 'fan' }, { campaign_id: 'b', product_id: 'fan' },
    { campaign_id: 'paused', product_id: 'tray' }, { campaign_id: 'null', product_id: null },
    { campaign_id: 'retired', product_id: 'gone' },
  ]
  expect(advertisedProducts([...active, { id: 'paused', status: 'PAUSED' }, { id: 'unknown' }],
    links, new Set(['fan', 'tray']))).toEqual({ ids: ['fan'], unmapped: 3 })
})

it('retains the last three approvals per product, including counted zero and late approvals', () => {
  const session = (day: number, status = 'approved') => ({
    count_date: '2026-12-10', reviewed_at: '2026-12-' + day + 'T08:00:00Z', status,
  })
  const history = countHistory([
    ...[17, 14, 19, 16, 13].map(day => ({ product_id: 'fan', counted_qty: day, stock_counts: session(day) })),
    { product_id: 'fan', counted_qty: 8, stock_counts: session(21, 'submitted') },
    { product_id: 'fan', counted_qty: 7, stock_counts: [session(22, 'rejected')] },
    { product_id: 'fan', counted_qty: 6, stock_counts: [] },
    { product_id: 'tray', counted_qty: 0, stock_counts: [session(18)] },
  ])
  expect(history.fan.map(x => x.qty)).toEqual([19, 17, 16])
  expect(history.tray).toEqual([{ day: '2026-12-10', qty: 0, approved: session(18).reviewed_at }])
})

describe('shelf entries', () => {
  it('replaces a total by default and adds to a previous draft only when explicitly passed', () => {
    expect(shelfTotal(' 003 ')).toBe(3)
    expect(shelfTotal('0')).toBe(0)
    expect(shelfTotal('3', 8)).toBe(11)
    expect(shelfTotal('0', 8)).toBe(8)
    expect(shelfTotal('1', 999_999)).toBe(1_000_000)
    expect(shelfTotal('2', 999_999)).toBeNull()
  })

  it.each(['', '  ', '-1', '+1', '1.5', '1e3', '3 packs', '1000001', '9007199254740993'])(
    'rejects an invalid or oversized count %j', input => expect(shelfTotal(input)).toBeNull(),
  )
})
