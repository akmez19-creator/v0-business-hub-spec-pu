// Offline. Run node_modules/.bin/vitest run --config scripts/vitest-order-amendment.config.mts
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/inbox/order-amendment/route'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'

// Keep the actual route, Next response, print checks and allocation resolver.
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db }))

const day = '2026-12-21'
const root = '10000000-0000-4000-8000-000000000001'
const child = '10000000-0000-4000-8000-000000000002'
const phone = '50000000'
const correction = { region: 'Beau Bassin' }
type Row = Record<string, unknown>
let tables: Record<string, Row[]>
let editor: string
let errorAt: string
let writes: string[]

const db = {
  auth: { getUser: async () => ({ data: { user: { id: editor, email: editor === 'ai' ? AI_AGENT_EMAIL : 'staff@example.invalid' } } }) },
  from(table: string) {
    if (!tables[table]) throw new Error('Unexpected table ' + table)
    const filters: ((row: Row) => boolean)[] = []
    let projection = ''
    let patch: Row | undefined
    let inserted: Row[] | undefined
    let linked = false
    function execute(single = false) {
      const lookup = table === 'profiles' ? projection === 'id' ? 'agent' : 'editor' : linked ? 'siblings' : table
      if (errorAt === lookup) return { data: null, error: { message: 'Simulated lookup failure' } }
      if (errorAt === 'stale' && patch) tables.deliveries[0].updated_at = '2026-12-21T05:00:00Z'
      const rows = tables[table].filter(row => filters.every(test => test(row)))
      if (patch) for (const row of rows) Object.assign(row, patch)
      if (inserted) tables[table].push(...inserted)
      const data = rows.map(row => Object.fromEntries(projection.split(',').map(s => [s.trim(), row[s.trim()]])))
      return { data: single ? data[0] ?? null : data, error: null }
    }
    const query = {
      select(columns: string) { projection = columns; return query },
      eq(key: string, value: unknown) { filters.push(row => row[key] === value); return query },
      neq(key: string, value: unknown) { filters.push(row => row[key] !== value); return query },
      in(key: string, values: unknown[]) { filters.push(row => values.includes(row[key])); return query },
      ilike(key: string, value: string) { filters.push(row => String(row[key]).toLowerCase() === value.toLowerCase()); return query },
      or(expression: string) {
        expect(expression).toBe('id.eq.' + root + ',parent_delivery_id.eq.' + root)
        linked = true
        filters.push(row => row.id === root || row.parent_delivery_id === root)
        return query
      },
      limit() { return query },
      order() { return query },
      update(fields: Row) { writes.push(table); patch = fields; return query },
      insert(rows: Row[]) { writes.push(table); inserted = rows; return query },
      single: async () => execute(true),
      maybeSingle: async () => execute(true),
      then: (resolve: (value: ReturnType<typeof execute>) => void) => resolve(execute()),
    }
    return query
  },
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(day + 'T04:00:00Z'))
  vi.stubGlobal('fetch', () => { throw new Error('No network in route checks') })
  editor = 'staff'
  errorAt = ''
  writes = []
  const order = {
    id: root, created_by: 'ai', status: 'assigned', contact_1: phone, delivery_date: day, active_date: day,
    locality: 'Bassin', notes: 'Ring the bell', parent_delivery_id: null, stock_out: false, amount: 475,
    rider_id: 'old-rider', contractor_id: 'old-contractor', rte: 'old-route', updated_at: '2026-12-20T15:00:00Z',
  }
  tables = {
    profiles: [
      { id: 'staff', role: 'marketing_agent', approved: true, email: 'staff@example.invalid' },
      { id: 'ai', role: 'marketing_agent', approved: true, email: AI_AGENT_EMAIL },
    ],
    deliveries: [order, { ...order, id: child, parent_delivery_id: root }, { ...order, id: 'closed', parent_delivery_id: root, status: 'delivered' }],
    order_confirmation_calls: [{ delivery_id: root, outcome: 'confirmed' }],
    extension_settings: [{ id: 1, holidays: [] }],
    delivery_change_log: [],
    rider_sheet_issues: [{ sheet_date: day, rider_id: 'old-rider', orders: [{ id: root }] }],
    localities: [{ id: 'bb', name: 'Beau Bassin', is_active: true, route_code: 'new-route', contractor_id: 'new-contractor' }],
    region_day_assignments: [],
    day_placements: [{ id: 'plan', place_date: day, status: 'validated' }],
    day_placement_entries: [{ day_placement_id: 'plan', locality: 'beau bassin', rider_id: 'new-rider' }],
  }
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

async function amend(fields: Row = correction) {
  return POST(new Request('https://example.invalid/api/inbox/order-amendment', {
    method: 'POST', body: JSON.stringify({ id: root, contact1: phone, ...fields }),
  }))
}
async function expectBlocked(status: number, fields?: Row) {
  const response = await amend(fields)
  expect(response.status).toBe(status)
  expect((await response.json()).success).toBe(false)
  expect(writes).toEqual([])
  expect(tables.deliveries.every(row => row.locality === 'Bassin')).toBe(true)
}

it.each(['call_location', 'chat'])('staff %s re-routes unprinted orders and open add-ons', async source => {
  tables.rider_sheet_issues = []
  const response = await amend({ source, ...correction })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ success: true, movedAddOns: 1, amount: 475 })
  for (const row of tables.deliveries.slice(0, 2)) {
    expect(row).toMatchObject({ locality: 'Beau Bassin', rider_id: 'new-rider', contractor_id: 'new-contractor', rte: 'new-route' })
  }
  expect(tables.deliveries[2].locality).toBe('Bassin')
  expect(tables.delivery_change_log).toContainEqual(expect.objectContaining({
    field: 'locality', old_value: 'Bassin', new_value: 'Beau Bassin', changed_by: 'staff',
  }))
})
it.each(['call_location', 'chat'])('staff %s keeps the original rider and leaves a warning after printing', async source => {
  expect((await amend({ source, ...correction })).status).toBe(200)
  for (const row of tables.deliveries.slice(0, 2)) {
    expect(row).toMatchObject({ locality: 'Beau Bassin', rider_id: 'old-rider', contractor_id: 'old-contractor', rte: 'old-route' })
  }
  expect(tables.deliveries[0].notes).toMatch(/Ring the bell .*ADDRESS CHANGED .*was Bassin, now Beau Bassin .*printed sheet/)
})
it('blocks AI from changing a printed root through its unprinted add-on or directly', async () => {
  editor = 'ai'
  await expectBlocked(409, { id: child, ...correction })
  await expectBlocked(409)
  await expectBlocked(409, { deliveryDate: '2026-12-22' })
  await expectBlocked(403, { source: 'call_location', ...correction })
})
it('allows an AI chat correction while no item in the drop has been printed or loaded', async () => {
  editor = 'ai'
  tables.rider_sheet_issues = []
  expect((await amend()).status).toBe(200)
  expect(tables.deliveries[0]).toMatchObject({ locality: 'Beau Bassin', rider_id: 'new-rider' })
})
it('keeps the assigned rider on staff corrections when only an add-on is loaded', async () => {
  tables.rider_sheet_issues = []
  tables.deliveries[1].stock_out = true
  expect((await amend({ source: 'call_location', ...correction })).status).toBe(200)
  expect(tables.deliveries[0]).toMatchObject({ locality: 'Beau Bassin', rider_id: 'old-rider' })
  expect(tables.deliveries[0].notes).toContain('on his van')
})
it('requires dispatch when linked items are committed on different rounds', async () => {
  tables.deliveries[1].rider_id = 'another-rider'
  await expectBlocked(409)
})
it('blocks AI from moving a drop when only the add-on is in the van', async () => {
  editor = 'ai'
  tables.rider_sheet_issues = []
  tables.deliveries[1].stock_out = true
  await expectBlocked(409)
})
it.each(['agent', 'editor', 'rider_sheet_issues', 'siblings'])('stops before writes on a failed %s lookup', async failure => {
  editor = 'ai'
  errorAt = failure
  await expectBlocked(503)
})
it('requires an identifiable AI account even for an otherwise approved editor', async () => {
  tables.profiles.pop()
  await expectBlocked(503, { source: 'call_location', ...correction })
})
it('rejects an absent, unknown or unapproved editor', async () => {
  editor = ''
  await expectBlocked(401)
  editor = 'no-such-profile'
  await expectBlocked(403)
  editor = 'staff'
  tables.profiles[0].approved = false
  await expectBlocked(403)
})
it('refuses incomplete print evidence on a linked rider', async () => {
  tables.rider_sheet_issues[0].orders = null
  await expectBlocked(503)
  tables.rider_sheet_issues = []
  tables.deliveries[1].active_date = null
  await expectBlocked(503)
})
it('keeps routine note changes independent of the sheet and AI lookup', async () => {
  tables.profiles.pop()
  errorAt = 'rider_sheet_issues'
  expect((await amend({ notes: 'New rider instruction' })).status).toBe(200)
  expect(tables.deliveries[0]).toMatchObject({ locality: 'Bassin', notes: 'New rider instruction' })
})
it('still rejects stale staff call edits before moving linked orders', async () => {
  errorAt = 'stale'
  expect((await amend({ source: 'call_location', ...correction })).status).toBe(409)
  expect(tables.deliveries.every(row => row.locality === 'Bassin')).toBe(true)
  expect(tables.delivery_change_log).toEqual([])
})

const itemId = '20000000-0000-4000-8000-000000000001'
function prepareItem(product: Row = {}) {
  tables.rider_sheet_issues = []
  const item = { id: itemId, name: 'Ice Tray Mold', is_active: true, price: 0, bundle_prices: { 3: 475 }, ...product }
  tables.products = [item]
  Object.assign(tables.deliveries[0], {
    products: item.name, product_id: itemId, qty: 1, amount: 475, sales_type: 'sale',
    payment_status: 'unpaid', payment_cash: 0, payment_juice: 0, payment_bank: 0,
  })
}
const callQty = (qty: number, expectedAmount: number) => ({ source: 'call', productId: itemId, qty, expectedAmount })

it('prices two whole sets of three and stores two packing units, then restores one set at Rs 475', async () => {
  prepareItem()
  const result = await amend(callQty(2, 950))
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({ success: true, amount: 950 })
  expect(tables.deliveries[0]).toMatchObject({ qty: 2, amount: 950, rider_id: 'old-rider', stock_out: false, payment_cash: 0 })
  expect(tables.delivery_change_log).toEqual(expect.arrayContaining([
    expect.objectContaining({ field: 'qty', old_value: '1', new_value: '2' }),
    expect.objectContaining({ field: 'amount', old_value: '475', new_value: '950' }),
  ]))
  expect((await amend(callQty(1, 475))).status).toBe(200)
  expect(tables.deliveries[0]).toMatchObject({ qty: 1, amount: 475 })
  expect(tables.deliveries[1].qty).toBeUndefined()
})
it('rejects the old piece-based quote for two paid sets without changing the booking', async () => {
  prepareItem()
  const result = await amend(callQty(2, 475))
  expect(result.status).toBe(409)
  expect((await result.json()).error).toMatch(/sets.*Rs 950/i)
  expect(writes).toEqual([])
})
it.each([2, 3, 6])('asks staff to resolve a chat count of %i before writing it as paid sets', async qty => {
  prepareItem()
  editor = 'ai'
  const result = await amend({ qty, notes: 'New instruction' })
  expect(result.status).toBe(409)
  expect((await result.json()).error).toMatch(/complete sets.*Confirmation calls/)
  expect(writes).toEqual([])
})
it('keeps a single set from chat and a 200-piece set as one stock unit', async () => {
  prepareItem({ bundle_prices: { 200: 475 } })
  Object.assign(tables.deliveries[0], { qty: 2, amount: 950 })
  expect((await amend({ qty: 1 })).status).toBe(200)
  expect(tables.deliveries[0]).toMatchObject({ qty: 1, amount: 475 })
})
it.each(['ai', 'staff'])('keeps an ambiguous B1G1 chat count from %s out of paid quantities', async who => {
  prepareItem({ name: 'Hair Towel', price: 475, bundle_prices: {}, is_b1g1: true })
  Object.assign(tables.deliveries[0], { qty: 2, amount: 950 })
  editor = who
  const result = await amend({ qty: 6, notes: 'Six pieces' })
  expect(result.status).toBe(409)
  expect((await result.json()).error).toMatch(/paid offers/)
  expect(writes).toEqual([])
  expect(tables.deliveries[0]).toMatchObject({ qty: 2, amount: 950 })
})
it('counts six B1G1 towels as three paid offers with their matching quote', async () => {
  prepareItem({ name: 'Hair Towel', price: 475, bundle_prices: {}, is_b1g1: true })
  await expectBlocked(409, callQty(6, 1425))
  expect((await amend(callQty(3, 1425))).status).toBe(200)
  expect(tables.deliveries[0]).toMatchObject({ qty: 3, amount: 1425 })
})
it('preserves standard promotional tiers for calls and chat', async () => {
  prepareItem({ name: 'Camping Lamp', price: 875, bundle_prices: { 2: 1500 } })
  expect((await amend(callQty(2, 1500))).status).toBe(200)
  expect(tables.deliveries[0]).toMatchObject({ qty: 2, amount: 1500 })
  expect((await amend({ qty: 1 })).status).toBe(200)
  expect(tables.deliveries[0]).toMatchObject({ qty: 1, amount: 875 })
})
it('keeps paid, loaded, printed and payment-proof orders unchanged in both entry paths', async () => {
  prepareItem()
  tables.deliveries[0].qty = 2
  const initial = { ...tables.deliveries[0] }
  for (const lock of [
    { payment_status: 'paid' }, { payment_method: 'already_paid' }, { payment_cash: 200 },
    { payment_juice: '475.00' }, { payment_bank: 1 }, { payment_proof_url: 'present' },
    { payment_ref_confirmed: true }, { stock_out: true }, { picked_up_at: '2026-12-21T06:00:00Z' },
  ]) {
    tables.deliveries[0] = { ...initial, ...lock }
    await expectBlocked(409, callQty(1, 475))
    await expectBlocked(409, { qty: 1 })
  }
  tables.deliveries[0] = initial
  tables.rider_sheet_issues = [{ sheet_date: day, rider_id: 'old-rider', orders: [{ id: root }] }]
  await expectBlocked(409, callQty(1, 475))
  await expectBlocked(409, { qty: 1, deliveryDate: '2026-12-22' })
})
it('preserves the non-sale, linked gift and stale order safeguards', async () => {
  prepareItem()
  for (const sales_type of ['refund', 'exchange', 'trade_in', 'free_item']) {
    tables.deliveries[0].sales_type = sales_type
    await expectBlocked(409, callQty(2, 950))
  }
  tables.deliveries[0].sales_type = 'sale'
  tables.deliveries.push({ id: 'gift', source_delivery_id: root, sales_type: 'free_item', status: 'pending', locality: 'Bassin' })
  await expectBlocked(409, callQty(2, 950))
  tables.deliveries.pop()
  errorAt = 'stale'
  expect((await amend(callQty(2, 950))).status).toBe(409)
  expect(tables.deliveries[0]).toMatchObject({ qty: 1, amount: 475 })
  expect(tables.delivery_change_log).toHaveLength(0)
})

it('treats the approved day as unchanged and never rewrites dispatch from a stale draft', async () => {
  Object.assign(tables.deliveries[0], { delivery_date: '2026-12-28', rescheduled_to: '2027-01-04', active_date: '2027-01-04', reschedule_validated_at: '2026-12-29T05:00:00Z' })
  expect(await (await amend({ deliveryDate: '2027-01-04' })).json()).toMatchObject({ success: true, changed: [] })
  expect(writes).toEqual([])
  await expectBlocked(409, { deliveryDate: '2026-12-28' })
})

it.each([0, 1])('does not approve a rider proposal through a chat on a linked drop (index %s)', async index => {
  Object.assign(tables.deliveries[index], { delivery_date: '2026-12-28', active_date: '2026-12-28', reschedule_requested_to: '2027-01-04' })
  await expectBlocked(409, { deliveryDate: '2027-01-04' })
})
