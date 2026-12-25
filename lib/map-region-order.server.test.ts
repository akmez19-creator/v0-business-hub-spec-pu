import type { SupabaseClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import { loadMapRegionOrders } from './map-region-order.server'

vi.mock('server-only', () => ({}))

const day = '2030-02-15'
const owner = 'contractor-a'
const row = (id: string, rider_id: string | null, locality: string | null, rte: string | null, status = 'assigned', customer_name = 'Test') =>
  ({ id, rider_id, locality, rte, status, customer_name })
const issue = (rider_id: string, issue_no: number, orders: unknown) =>
  ({ rider_id, issue_no, orders, sheet_date: day, contractor_id: owner, kind: 'full' })
const route = (rider_id: string, stops: string[]) => ({ rider_id, stops, sheet_date: day })
type Table = 'rider_sheet_issues' | 'rider_route_orders'
type Fixture = Record<string, unknown>

// Keep the real loadRouteOrders query and the full-sheet query in the test.
// Apply their filters before projecting columns, as the database would.
function database(sheets: Fixture[], routes: Fixture[], failure: Partial<Record<Table, 'error' | 'reject'>> = {}) {
  const queries: { table: Table, fields: string[], riders: string[] }[] = []
  const db = { from(table: Table) {
    const query = { table, fields: [] as string[], riders: [] as string[] }
    queries.push(query)
    let data = [...(table === 'rider_sheet_issues' ? sheets : routes)]
    return {
      select(fields: string) { query.fields = fields.split(',').map(k => k.trim()); return this },
      eq(key: string, value: string) { data = data.filter(r => r[key] === value); return this },
      in(key: string, values: string[]) {
        if (key === 'rider_id') query.riders = [...values].sort()
        data = data.filter(r => values.includes(r[key] as string))
        return this
      },
      order(key: string, { ascending }: { ascending: boolean }) {
        data.sort((a, b) => (Number(a[key]) - Number(b[key])) * (ascending ? 1 : -1))
        return this
      },
      then(resolve: (result: unknown) => void, reject: (reason: Error) => void) {
        if (failure[table] === 'reject') return reject(new Error('Offline'))
        if (failure[table] === 'error') return resolve({ data: null, error: { message: 'Unavailable' } })
        resolve({ data: data.map(r => Object.fromEntries(query.fields.map(key => [key, r[key]]))), error: null })
      },
    }
  } } as unknown as SupabaseClient
  return { db, queries }
}

it('scopes each latest full print to the contractor, round date and visible riders, exposing only positions and visible IDs', async () => {
  const a = row('a', 'one', 'Pailles', '10', 'delivered')
  const b = row('b', 'one', 'Port Louis', '2')
  const c = row('c', 'two', 'Rose Hill', '2')
  const d = row('d', 'two', 'Curepipe', '10', 'nwd')
  const { db, queries } = database([
    issue('one', 1, [b, a]), issue('two', 2, [c, d]),
    issue('one', 4, [{ id: 'a', locality: ' PAILLES ', address: 'Private address', customer: 'Private name' }, a, b]),
    issue('two', 3, [d, c]),
    { ...issue('one', 5, [b, a]), kind: 'changes' },
    { ...issue('one', 6, [b, a]), contractor_id: 'contractor-b' },
    { ...issue('one', 7, [b, a]), sheet_date: '2030-02-16' },
    issue('other', 1, [a]),
  ], [route('one', ['port louis', 'pailles']), route('other', ['private stop'])])
  const rows = [b, d, a, c, row('e', null, 'Unassigned', '1'), row('f', 'cms-only', 'Other', '3', 'cms'),
    row('g', 'cancelled-only', 'More', '4', 'cancelled')]
  expect(await loadMapRegionOrders(db, day, owner, rows)).toEqual({
    one: { source: 'sheet', stops: ['pailles', 'port louis'], clients: [{ id:'a', line:1 }, { id:'b', line:3 }] },
    two: { source: 'sheet', stops: ['curepipe', 'rose hill'], clients: [{ id:'d', line:1 }, { id:'c', line:2 }] },
  })
  expect(queries).toEqual(expect.arrayContaining([
    { table: 'rider_sheet_issues', fields: ['rider_id', 'orders'], riders: ['one', 'two'] },
    { table: 'rider_route_orders', fields: ['rider_id', 'stops'], riders: ['one', 'two'] },
  ]))
})

it('ignores an old version when the latest full sheet has no matching order at its original locality', async () => {
  const a = row('a', 'one', 'Pailles', '10')
  const b = row('b', 'one', 'Port Louis', '2')
  const moved = row('moved', 'two', 'Pailles', '10')
  const cms = row('cms', 'one', 'Closed', '1', 'cms')
  const cancelled = row('cancelled', 'one', 'Gone', '1', 'cancelled')
  const { db } = database([
    issue('one', 1, [a, b]),
    issue('one', 2, [null, { id: 'a', locality: 'Port Louis' }, { id: 'removed', locality: 'Pailles' }, moved, cms, cancelled]),
    issue('two', 3, 'invalid snapshot'),
  ], [route('one', ['port louis', 'pailles', 'removed'])])
  expect(await loadMapRegionOrders(db, day, owner, [a, b, moved, cms, cancelled])).toEqual({
    one: { source: 'route', stops: ['port louis', 'pailles'], clients: [{ id:'b' }, { id:'a' }] },
    two: { source: 'route', stops: ['pailles'], clients: [{ id:'moved' }] },
  })
})

it('keeps a printed sequence and inserts a new stop beside its route neighbour even if route lookup fails', async () => {
  const a = row('a', 'one', 'Pailles', '10')
  const b = row('b', 'one', 'Port Louis', '2')
  const later = row('c', 'one', 'Les Salines', '2.1')
  const { db } = database([issue('one', 1, [a, b])], [], { rider_route_orders: 'reject' })
  expect(await loadMapRegionOrders(db, day, owner, [a, later, b])).toEqual({
    one: { source: 'sheet', stops: ['pailles', 'port louis', 'les salines'], clients: [{ id:'a', line:1 }, { id:'b', line:2 }, { id:'c' }] },
  })
})

it('falls back to the correct day’s saved route if the print lookup is unavailable', async () => {
  const { db } = database([], [route('one', ['pailles', 'port louis']),
    { ...route('one', ['port louis', 'pailles']), sheet_date: '2030-02-14' }], { rider_sheet_issues: 'error' })
  const rows = [row('1', 'one', 'Port Louis', '2'), row('2', 'one', 'Pailles', '10')]
  expect(await loadMapRegionOrders(db, day, owner, rows)).toEqual({
    one: { source: 'route', stops: ['pailles', 'port louis'], clients: [{ id:'2' }, { id:'1' }] },
  })
})

it('falls back to natural stop codes, then customer name and ID, without mutating the map roster', async () => {
  const { db } = database([], [], { rider_sheet_issues: 'reject', rider_route_orders: 'error' })
  const rows = [row('3', 'one', 'Last', '10'), row('5', 'one', 'Third', '2', 'assigned', 'Bob'),
    row('2', 'one', 'Second', '2', 'assigned', 'Amy'), row('1', 'one', 'First', '2', 'assigned', 'Amy'),
    row('6', 'one', ' ', '1'), row('7', 'one', null, '1')]
  const initial = structuredClone(rows)
  expect(await loadMapRegionOrders(db, day, owner, rows)).toEqual({
    one: { source: 'route', stops: ['first', 'second', 'third', 'last'], clients: ['1','2','5','3'].map(id => ({ id })) },
  })
  expect(rows).toEqual(initial)
})

it('skips all lookups without visible assigned riders', async () => {
  const { db, queries } = database([], [])
  expect(await loadMapRegionOrders(db, day, owner, [row('1', null, 'Pailles', '1')])).toEqual({})
  expect(queries).toEqual([])
})

it('preserves absolute paper numbers after removals and appends new clients in route order within a stop', async () => {
  const client = (id: string, name: string, rte = '3') => row(id, 'one', 'Pailles', rte, 'assigned', name)
  const printed = [client('z', 'Zed'), client('gone', 'Gone'), client('b', 'Bob')]
  const { db } = database([issue('one', 1, printed)], [])
  const rows = [client('n', 'New'), client('a', 'Amy'), client('c', 'Carol', '2'), printed[2], printed[0]]
  const { one } = await loadMapRegionOrders(db, day, owner, rows)
  expect(one.clients).toEqual([{id:'z',line:1},{id:'b',line:3},{id:'c'},{id:'a'},{id:'n'}])
})

it('matches unprinted rider-sheet grouping by the last seven phone digits without exposing phone numbers', async () => {
  const { db } = database([], [])
  const rows = ['Anne', 'Bob', 'Claire'].map((name, i) => ({
    ...row(String(i), 'one', 'Pailles', '2', 'assigned', name),
    contact_1: ['+230 5500 1234', '50009999', '55001234'][i],
  }))
  const { one } = await loadMapRegionOrders(db, day, owner, rows.reverse())
  expect(one.clients).toEqual([{id:'0'},{id:'2'},{id:'1'}])
})
