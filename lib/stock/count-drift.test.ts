import { beforeEach, expect, test, vi } from 'vitest'
import { countWarning } from './count-drift'
import { approveCount } from '../stock-count-actions'

const earlier = '2026-12-22T19:30:00Z'
const counted = '2026-12-22T23:45:00+04:00'
const later = '2026-12-23T00:10:00+04:00'
const product = { name: 'Cooler', quantity: 5, last_counted_at: earlier }
const line = { id: 'item', product_id: 'cool', products: product, created_at: counted, system_qty: 5, counted_qty: 3 }
const out = {
  id: 'issue', product_id: 'cool', products: 'Cooler', qty: 2, status: 'assigned', sales_type: 'sale',
  return_product: null, stock_out: true, stock_out_at: later, van_qty: 1, replacement_from_van: false,
  stock_verified: false, stock_verified_at: null, van_confirmed_by: null, reschedule_stock_mode: null,
}
const returned = { id: 'ret', product_name: 'IN: Cooler - B1G1', qty: 1, verified_at: later, condition: null }

test('variance alone, earlier issues and stock already on the van never imply shelf movement', () => {
  expect(countWarning('s', [line], [
    { ...out, stock_out_at: earlier }, { ...out, stock_out: false }, { ...out, van_qty: 2 },
    { ...out, replacement_from_van: true }, { ...out, sales_type: 'refund' },
  ], [{ ...returned, condition: 'kept_on_van' }, { ...returned, condition: 'sold_from_van' }], [])).toBeNull()
})

test('warn on changed books and a later approved count even if the later quantity is the same', () => {
  const newer = { ...line, products: { ...product, last_counted_at: later } }
  const changed = { ...line, products: { ...product, quantity: 1 } }
  expect(countWarning('s', [newer], [], [], [])?.items[0].reasons).toEqual(['A newer count was approved'])
  expect(countWarning('s', [changed], [], [], [])?.items[0].reasons).toEqual(['Book quantity changed from 5 to 1'])
})

test('per-line cutoff, partial van issue, exact legacy names and verified returns across midnight', () => {
  const second = { ...line, id: 'b', product_id: 'box', created_at: later, products: { ...product, name: 'Box' } }
  const result = countWarning('s', [line, second], [
    { ...out, product_id: null, products: 'Cooler - B1G1' },
    { ...out, product_id: 'box', products: 'Box', stock_out_at: counted },
  ], [returned], [{ id: 'm', product_id: 'cool', created_at: later, quantity: 1, movement_type: 'received' }])
  expect(result?.items).toEqual([{ id: 'item', name: 'Cooler', counted: 3, reasons: [
    'Stock issued', 'Return verified', 'Stock movement recorded', '3 activity records',
  ] }])
  expect(countWarning('s', [line], [], [{ ...returned, product_name: 'Cooler XL' }], [])).toBeNull()
})

test('completed exchanges warn for the incoming item, missed exchanges for the outgoing item', () => {
  const exchange = { ...out, stock_out_at: earlier, sales_type: 'exchange', status: 'delivered',
    stock_verified: true, stock_verified_at: later, return_product: 'IN: Old fan x2' }
  const fan = { ...line, id: 'fan', product_id: 'fan', products: { ...product, name: 'Old fan' } }
  const check = (d: Parameters<typeof countWarning>[2][number]) => countWarning('s', [line, fan], [d], [], [])?.items.map(i => i.name)
  expect(check(exchange)).toEqual(['Old fan'])
  expect(check({ ...exchange, status: 'cms' })).toEqual(['Cooler'])
  expect(check({ ...exchange, status: 'pending', reschedule_stock_mode: 'received_back', stock_verified: false })).toEqual(['Cooler'])
  expect(check({ ...exchange, status: 'cms', van_confirmed_by: 'rider' })).toBeUndefined()
  expect(check({ ...exchange, status: 'assigned', sales_type: 'sale' })).toEqual(['Cooler'])
  expect(check({ ...exchange, status: 'cms', sales_type: 'refund' })).toBeUndefined()
})

test('acknowledgements cover each event, session and submitted quantity', () => {
  const token = countWarning('s', [line], [out], [], [])!.token
  expect(countWarning('s', [line], [{ ...out, id: 'other' }], [], [])!.token).not.toBe(token)
  expect(countWarning('s', [{ ...line, counted_qty: 4 }], [out], [], [])!.token).not.toBe(token)
  expect(countWarning('other', [line], [out], [], [])!.token).not.toBe(token)
})

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => db,
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user' } } }) } }),
}))

let role = 'admin'
let rows: Record<string, unknown[]>
beforeEach(() => {
  role = 'admin'
  rows = { stock_count_items: [line], deliveries: [], return_collections: [], stock_movements: [] }
  db.rpc.mockReset().mockResolvedValue({ data: { ok: true, productsUpdated: 1 } })
  db.from.mockReset().mockImplementation((table: string) => ({
    select() { return this }, eq() { return this }, gt() { return this }, not() { return this },
    or() { return this }, order() { return this },
    single: async () => ({ data: { role, id: 'user' } }),
    range: async (from: number, to: number) => rows[table]
      ? { data: rows[table].slice(from, to + 1) }
      : { error: { message: 'read failed' } },
  }))
})

test('non-admin, empty or incomplete reads never call the approval RPC', async () => {
  role = 'storekeeper'
  expect(await approveCount('s')).toMatchObject({ ok: false })
  expect(db.from).toHaveBeenCalledTimes(1)
  role = 'admin'
  delete rows.return_collections
  expect(await approveCount('s')).toMatchObject({ ok: false })
  rows.stock_count_items = []
  expect(await approveCount('s')).toMatchObject({ ok: false })
  expect(db.rpc).not.toHaveBeenCalled()
})

test('a clean session uses the existing atomic approval with the original notes unchanged', async () => {
  expect(await approveCount('s', 'ok')).toMatchObject({ ok: true })
  expect(db.rpc).toHaveBeenCalledWith('approve_stock_count', { p_count_id: 's', p_reviewer: 'user', p_review_notes: 'ok' })
})

test('recheck reads every page, blocks a stale acknowledgement and accepts only the latest warning', async () => {
  rows.deliveries = [...Array(1000).fill({ ...out, stock_out_at: earlier }), out]
  const first = await approveCount('s')
  if (first.ok || !first.warning) throw new Error('Missing issue warning')
  rows.return_collections = [returned]
  const next = await approveCount('s', undefined, first.warning.token)
  if (next.ok || !next.warning) throw new Error('Missing updated warning')
  expect(next.warning.items[0].reasons).toContain('Return verified')
  expect(db.rpc).not.toHaveBeenCalled()
  expect(await approveCount('s', undefined, next.warning.token)).toMatchObject({ ok: true })
  expect(db.rpc).toHaveBeenCalledTimes(1)
})

test('if a warning disappears do not apply the old acknowledgement', async () => {
  expect(await approveCount('s', undefined, 'previous')).toMatchObject({ ok: false })
  expect(db.rpc).not.toHaveBeenCalled()
})
