import { PGlite } from '@electric-sql/pglite'
import type { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/extension/route'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'
import { customerReplyUrl } from '@/lib/customer-brand'
import { OUR_BUSINESS_LINES } from './quick-order'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: () => connect() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db }))
vi.mock('@/lib/allocation/resolve', () => ({ resolveRegionAllocation: async () => state.route }))
vi.mock('@/lib/whatsapp/draft-context', () => ({ loadWhatsAppDraftContext: vi.fn() }))
vi.mock('@/lib/whatsapp/number-scope', () => ({ WhatsAppScopeError: class extends Error {} }))

const tray = { id: '11111111-1111-4111-8111-111111111111', name: 'Ice Tray Mold', price: 0, bundle_prices: { 3: 475 } }
const funnel = { id: '22222222-2222-4222-8222-222222222222', name: 'Funnel', price: 475, is_b1g1: true }
const first = { productId: tray.id, name: tray.name, offer: 'set:3', qty: 3, amount: 1425 }
const second = { productId: funnel.id, name: funnel.name, offer: 'b1g1', qty: 2, amount: 950 }
const request = {
  quickPairId: '33333333-3333-4333-8333-333333333333',
  customerName: 'Test Customer', contact1: '+230 5000 0000', contact2: '', region: 'Ebene',
  products: 'Ice Tray Mold + Funnel', qty: 5, productLines: [first, second], amount: 2375,
  salesType: 'sale', deliveryDate: '2099-01-05', pageCode: 'MBM', notes: 'Test',
  adId: 'example', adProductId: tray.id,
}
const post = (changes: object = {}) => POST({
  headers: new Headers(),
  json: async () => ({ ...request, ...changes }),
} as NextRequest)

type Row = Record<string, unknown>
const fresh = () => ({
  profile: { role: 'marketing_agent', approved: true, email: 'staff@example.invalid' },
  user: { id: 'agent', email: 'staff@example.invalid' },
  route: { localityId: 'locality', localityName: 'Ebene', contractorId: 'contractor', riderId: 'rider', routeCode: 'R' },
  settings: { page_mappings: [{ code: 'MBM' }], holidays: [{ start: '2099-01-06', end: '2099-01-06' }] },
  catalogue: [funnel, tray] as Row[], existing: [] as Row[], history: [] as Row[], writes: [] as Row[][],
  fail: '', receiptChange: {} as Row, pg: null as PGlite | null,
  calls: [] as string[], locks: [] as string[], held: new Set<string>(), closed: 0,
  waitForCheck: null as (() => Promise<void>) | null,
})
let state: ReturnType<typeof fresh>

async function connect() {
  if (state.fail === 'connect') throw new Error('offline')
  const owned = new Set<string>()
  return {
    async query(sql: string, args: unknown[] = []) {
      state.calls.push(sql)
      if (state.pg) return state.pg.query(sql, args)
      if (sql.includes('pg_try_advisory_xact_lock')) {
        const key = String(args[0])
        state.locks.push(key)
        if (state.fail === 'lock') throw new Error('lock unavailable')
        if (state.held.has(key)) return { rows: [{ acquired: false }] }
        owned.add(key)
        state.held.add(key)
        return { rows: [{ acquired: true }] }
      }
      if (sql.includes('from public.deliveries')) {
        expect(args[0]).toBe(request.deliveryDate)
        expect(args[1]).toEqual(['pending', 'assigned'])
        if (state.fail === 'duplicates') throw new Error('unavailable')
        if (state.waitForCheck) await state.waitForCheck()
        return { rows: state.existing.filter(row => [row.contact_1, row.contact_2].some(phone =>
          (args[2] as string[]).includes(String(phone ?? '').replace(/\D/g, '')))) }
      }
      if (sql.includes('insert into public.deliveries')) {
        const rows = JSON.parse(String(args[0])) as Row[]
        state.writes.push(rows)
        if (state.fail === 'collision') throw Object.assign(new Error('collision'), { code: '23505' })
        return { rows: state.fail === 'partial' ? rows.slice(0, 1) : [{ ...rows[1], ...state.receiptChange }, rows[0]] }
      }
      if (sql === 'commit' && state.fail === 'commit') throw new Error('uncertain commit')
      return { rows: [] }
    },
    async end() { for (const key of owned) state.held.delete(key); state.closed++ },
  }
}

// No remote calls. Exercise the route, including its own catalogue identity,
// list label, paid-set calculation and invoice generation.
const db = {
  auth: { getUser: async () => ({ data: { user: state.user } }) },
  from(table: string) {
    return {
      columns: '', data: [] as Row[], error: null as { code: string } | null,
      select(columns: string) {
        this.columns = columns
        if (table === 'products') {
          this.data = state.catalogue
          if ((columns.includes('sold_out') && state.fail === 'catalogue') ||
              (columns.includes('attribute_value') && state.fail === 'identity')) this.error = { code: 'unavailable' }
        }
        if (table === 'deliveries' && columns === 'products, list_product') this.data = state.history
        return this
      },
      single: async () => table === 'profiles' ? { data: state.profile } :
        { data: state.settings, error: state.fail === 'settings' ? { code: 'unavailable' } : null },
      eq(key: string, value: unknown) {
        if (key === 'active_date') expect(value).toBe(request.deliveryDate)
        if (table === 'products') expect([key, value]).toEqual(['is_active', true])
        return this
      },
      in(key: string, values: unknown[]) {
        if (key === 'status') expect(values).toEqual(['pending', 'assigned'])
        if (table === 'products' && key === 'id') {
          expect(this.columns).toContain('sold_out, promo_price, product_variants(id)')
          this.data = this.data.filter(row => values.includes(row.id))
        }
        return this
      },
      not() { return this }, gte() { return this }, limit() { return this }, order() { return this },
      insert() { throw new Error('Unexpected unguarded write') },
    }
  },
}

describe('manual two-product sales', () => {
  beforeEach(() => {
    state = fresh()
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network access') }))
  })
  afterEach(() => {
    expect(fetch).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('inserts one linked pair with two exact products, two private links and a common route', async () => {
    const result = await post()
    expect(result.status).toBe(200)
    expect(state.writes).toHaveLength(1)
    const [root, child] = state.writes[0]
    expect(state.writes[0]).toHaveLength(2)
    expect(root).toMatchObject({ id: request.quickPairId, parent_delivery_id: null, ad_id: 'example',
      product_id: tray.id, products: tray.name, list_product: 'Ice Tray Mold - Set of 3', qty: 3, amount: 1425 })
    expect(child).toMatchObject({ parent_delivery_id: root.id, ad_id: null, product_id: funnel.id,
      products: funnel.name, list_product: 'Funnel - B1G1', qty: 2, amount: 950 })
    for (const row of [root, child]) expect(row).toMatchObject({
      status: 'pending', created_by: 'agent', sales_type: 'sale', medium: 'MBM', delivery_date: request.deliveryDate,
      locality: 'Ebene', contractor_id: 'contractor', rider_id: 'rider', rte: 'R', source_delivery_id: null,
    })
    expect(root.reply_token).not.toBe(child.reply_token)
    expect(root.id).not.toBe(child.id)
    expect(await result.json()).toMatchObject({
      success: true, entryCount: 2, orderId: root.id, orderIds: [root.id, child.id], deliveryDateLifted: null,
      proformaLinks: [root, child].map(row => ({ id: row.id, products: row.products, url: customerReplyUrl(String(row.reply_token)) })),
    })
  })

  it('drops unrelated advertising credit and never credits the child', async () => {
    expect((await post({ adProductId: funnel.id })).status).toBe(200)
    expect(state.writes[0].map(row => row.ad_id)).toEqual([null, null])
  })

  it('uses today’s paid packs even when list history prefers an older offer', async () => {
    state.history = [
      { products: tray.name, list_product: 'Ice Tray Mold - Set of 2' },
      { products: funnel.name, list_product: 'Funnel - Set of 3' },
    ]
    expect((await post()).status).toBe(200)
    expect(state.writes[0]).toMatchObject([
      { list_product: 'Ice Tray Mold - Set of 3', qty: 3 },
      { list_product: 'Funnel - B1G1', qty: 2 },
    ])
  })

  it('refuses a catalogue name that conflicts with its own pack size', async () => {
    const name = 'Ice Tray Mold - Set of 4'
    state.catalogue[1] = { ...tray, name }
    expect((await post({ productLines: [{ ...first, name }, second] })).status).toBe(409)
    expect(state.writes).toEqual([])
  })

  it.each([
    { quickPairId: null }, { quickPairId: 'bad' }, { productLines: [first] },
    { productLines: [first, second, first] }, { productLines: [first, null] },
    { productLines: [first, { ...second, qty: '2' }] }, { productLines: [first, { ...second, qty: 0 }] },
    { productLines: [first, { ...second, offer: undefined }] }, { productLines: [first, { ...second, offer: 'set:0' }] },
    { salesType: 'exchange' }, { salesType: 'trade_in' }, { salesType: 'refund' }, { salesType: 'drop_off' },
    { whatsappOrderContext: {} }, { parentDeliveryId: request.quickPairId }, { sourceDeliveryId: request.quickPairId },
    { allowSameDay: true }, { addressReview: {} }, { customerName: ' ' }, { pageCode: '' }, { region: '' },
    { contact1: '1234' }, { contact1: OUR_BUSINESS_LINES[0] }, { contact2: '123' },
    { deliveryDate: '' }, { deliveryDate: '2099-02-30' },
  ])('rejects invalid input or a different order flow without saving a partial pair (%#)', async changes => {
    expect((await post(changes)).status).toBe(400)
    expect(state.writes).toEqual([])
  })

  it.each(['role', 'unapproved', 'agent', 'profile'])('requires an approved human (%s)', async reason => {
    if (reason === 'role') state.profile.role = 'rider'
    if (reason === 'unapproved') state.profile.approved = false
    if (reason === 'agent') state.user.email = AI_AGENT_EMAIL
    if (reason === 'profile') state.profile.email = AI_AGENT_EMAIL
    expect((await post()).status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it.each([
    { pageCode: 'Extension' }, { deliveryDate: '2000-01-01' }, { deliveryDate: '2099-01-04' },
    { deliveryDate: '2099-01-06' }, { region: 'Unknown' }, { amount: 2374 },
    { productLines: [first, first] }, { productLines: [first, { ...second, name: 'Old name' }] },
    { productLines: [{ ...first, offer: 'set:2' }, second] }, { productLines: [first, { ...second, offer: 'unit' }] },
    { productLines: [first, { ...second, productId: request.quickPairId }] },
    { productLines: [{ ...first, amount: 475 }, { ...second, amount: 1900 }] },
  ])('rejects stale settings or a changed quote (%#)', async changes => {
    expect((await post(changes)).status).toBe(409)
    expect(state.writes).toEqual([])
  })

  it.each([{ sold_out: true }, { promo_price: 300 }, { product_variants: [{ id: 'other' }] }, { price: 450 }])(
    'checks the second item against the current catalogue (%#)', async changes => {
      state.catalogue[0] = { ...funnel, ...changes }
      expect((await post()).status).toBe(409)
      expect(state.writes).toEqual([])
    })

  it.each([['settings', 503], ['catalogue', 503], ['identity', 409], ['duplicates', 503], ['connect', 503], ['lock', 503]] as const)(
    'stops before insert on an unavailable %s check', async (failure, status) => {
      state.fail = failure
      expect((await post()).status).toBe(status)
      expect(state.writes).toEqual([])
    })

  it.each([{ products: 'FUNNÉL!' }, { product_id: funnel.id, products: 'Older name' },
    { products: 'Fan, Funnel - B1G1 x2' }, { products: 'Ice Tray Mold - Set of 3' }])(
    'blocks the whole pair when a product already exists on the selected day (%#)', async existing => {
      state.existing = [{ contact_1: '51111111', ...existing }, { contact_2: '50000000', ...existing }]
      expect((await post()).status).toBe(409)
      expect(state.writes).toEqual([])
    })

  it('matches a landline with and without the country code', async () => {
    state.existing = [{ contact_1: '4555555', product_id: tray.id }]
    expect((await post({ contact1: '+230 455 5555' })).status).toBe(409)
    expect(state.writes).toEqual([])
  })

  it('leaves a new same-business drop to the existing add-on flow', async () => {
    state.existing = [{ contact_1: '50000000', products: 'Torch', medium: 'mbm' }]
    expect((await post()).status).toBe(409)
    expect(state.writes).toEqual([])
    state.existing[0].medium = 'DBM'
    expect((await post()).status).toBe(200)
    expect(state.writes[0][0].parent_delivery_id).toBeNull()
  })

  it.each([['collision', 409], ['partial', 503], ['commit', 503]] as const)(
    'never retries a write or reports success after %s', async (failure, status) => {
      state.fail = failure
      const result = await post()
      expect(result.status).toBe(status)
      expect(await result.json()).toMatchObject({ success: false })
      expect(state.writes).toHaveLength(1)
    })

  it.each([{ created_by: 'another' }, { contact_1: '51111111' }, { delivery_date: '2099-01-06' },
    { notes: 'changed' }, { rider_id: 'other' }, { contractor_id: 'other' }, { sales_type: 'exchange' },
    { customer_name: 'Other' }, { qty: 1 }, { amount: 475 }, { parent_delivery_id: null }, { product_id: tray.id }])(
    'withholds links and avoids retrying when a saved field differs (%#)', async changed => {
      state.receiptChange = changed
      const result = await post()
      expect(result.status).toBe(503)
      expect(await result.json()).not.toHaveProperty('proformaLinks')
      expect(state.calls.at(-1)).toBe('rollback')
      expect(state.writes).toHaveLength(1)
    })

  it('locks both normalised numbers in order and releases them without retrying a competing staff save', async () => {
    let reached!: () => void, release!: () => void
    const checking = new Promise<void>(resolve => { reached = resolve })
    const proceed = new Promise<void>(resolve => { release = resolve })
    state.waitForCheck = async () => { reached(); await proceed }
    const pending = post({ contact2: '+230 411 1111' })
    await checking
    state.user = { id: 'another-agent', email: 'second@example.invalid' }
    state.waitForCheck = null
    const competing = await post({ quickPairId: tray.id, contact1: '51111111', contact2: '50000000' })
    release()
    expect((await pending).status).toBe(200)
    expect(competing.status).toBe(409)
    expect(state.locks).toEqual(['quick-pair:2099-01-05:4111111', 'quick-pair:2099-01-05:50000000', 'quick-pair:2099-01-05:50000000'])
    expect(state.writes).toHaveLength(1)
    expect(state.calls.filter(sql => sql === 'commit')).toHaveLength(1)
    expect(state.calls.filter(sql => sql === 'rollback')).toHaveLength(1)
    expect(state.closed).toBe(2)
    expect(state.held.size).toBe(0)
  })

  it('inserts both rows with defaults in local Postgres and rolls back a conflicting return value', async () => {
    const pg = new PGlite()
    state.pg = pg
    state.user.id = tray.id
    state.route.riderId = tray.id
    state.route.contractorId = funnel.id
    try {
      await pg.exec(`create table public.deliveries(
        id uuid primary key, customer_name text, contact_1 text, contact_2 text, locality text,
        rte text, contractor_id uuid, rider_id uuid, assigned_at timestamptz, sales_type text,
        notes text, return_product text, source_delivery_id uuid, ad_id text,
        parent_delivery_id uuid references public.deliveries(id), status text, entry_date date,
        delivery_date date, created_by uuid, medium text, products text, qty int, amount numeric(10,2),
        reply_token uuid, reply_token_created_at timestamptz, product_id uuid, list_product text,
        active_date date generated always as (delivery_date) stored, cancelled_at timestamptz,
        order_code text default 'generated');`)
      const result = await post()
      expect(result.status).toBe(200)
      const saved = (await pg.query('select * from public.deliveries order by parent_delivery_id nulls first')).rows
      expect(saved).toMatchObject([
        { id: request.quickPairId, parent_delivery_id: null, order_code: 'generated', qty: 3, product_id: tray.id },
        { parent_delivery_id: request.quickPairId, order_code: 'generated', qty: 2, product_id: funnel.id },
      ])
      expect((await post({ quickPairId: funnel.id, contact1: '51111111', contact2: '50000000' })).status).toBe(409)
      await pg.exec(`create function change_notes() returns trigger language plpgsql as $$
          begin new.notes := 'changed'; return new; end; $$;
        create trigger change_one before insert on public.deliveries for each row
          when (new.parent_delivery_id is not null) execute function change_notes();`)
      expect((await post({ quickPairId: funnel.id, contact1: '51111111' })).status).toBe(503)
      expect(state.calls.at(-1)).toBe('rollback')
      expect((await pg.query('select id from public.deliveries')).rows).toHaveLength(2)
    } finally { await pg.close() }
  }, 15000)
})
