import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { priceReview, validPrice, type PriceDecision, type PriceOrder, type PriceRequest } from './price-policy'
import { decideCmsPrice } from './price'
import { withCmsTransaction } from './transaction'

const { actor, connect } = vi.hoisted(() => ({ actor: '22222222-2222-4222-a222-222222222222', connect: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: actor } } }) } }) }))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: async () => null }))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: connect }))

const sql = new PGlite()
const id = '00000000-0000-4000-a000-000000000001'
const mod = '00000000-0000-4000-a000-000000000002'
const other = '00000000-0000-4000-a000-000000000003'
const stamp = '2026-12-21T12:00:00.123+04:00'
const order: PriceOrder = {
  id, pending_modification_id: mod, qty: 2, amount: 65, products: '2x Kit', status: 'assigned',
  active_date: '2026-12-21', updated_at: stamp, rider_id: other, contractor_id: null,
}
const proposal: PriceRequest = {
  id: mod, target_delivery_id: id, reason: 'product_cms', status: 'pending', qty: 1, original_qty: 3,
  product_name: 'Kit', original_price: 100, new_price: 65, created_at: stamp, rider_id: other, contractor_id: null,
}
const preview = priceReview(proposal, order)
if ('blocked' in preview) throw new Error(preview.blocked)
const decision: PriceDecision = { deliveryId: id, modificationId: mod, action: 'approve', version: preview.version }
const save = (patch: Partial<PriceDecision> = {}) =>
  withCmsTransaction((db, user) => decideCmsPrice(db, user, { ...decision, ...patch }))

beforeAll(async () => {
  connect.mockResolvedValue({
    query: async (text: string, params?: unknown[]) => {
      const result = await sql.query(text, params)
      return { ...result, rowCount: result.affectedRows ?? result.rows.length }
    },
    end: async () => {},
  })
  await sql.exec(`
    create table profiles(id uuid, role text, approved boolean);
    insert into profiles values ('${actor}', 'admin',true);
    create table deliveries(id uuid primary key, pending_modification_id uuid, products text, qty int, amount numeric, status text,
      rider_id uuid, contractor_id uuid, active_date date, updated_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz,
      parent_delivery_id uuid, source_delivery_id uuid, no_stock bool, stock_verified bool, rider_paid bool, rider_paid_at timestamptz,
      cash_collected bool, juice_collected bool, cash_collected_at timestamptz, juice_collected_at timestamptz,
      contractor_cash_counted_at timestamptz, contractor_juice_counted_at timestamptz, juice_transferred_at timestamptz,
      payment_proof_url text, payment_ref_confirmed bool, payment_status text, payment_cash numeric, payment_juice numeric,
      payment_bank numeric, reschedule_stock_mode text, sales_type text, delivery_notes text);
    create table order_modifications(id uuid primary key,target_delivery_id uuid,source_delivery_id uuid,reason text,status text,
      qty int,original_qty int,original_price numeric,new_price numeric,product_name text,rider_id uuid,contractor_id uuid,
      created_at timestamptz,reviewed_at timestamptz,reviewed_by uuid);
    create table return_collections(delivery_id uuid,collection_date date);
    create table payment_adjustments(delivery_id uuid);
    create table cash_collection_sessions(contractor_id uuid,collection_date date);
    create table van_settlements(rider_id uuid,target_date date);
    create table riders(id uuid,profile_id uuid);
    create table contractors(id uuid,profile_id uuid);
    create table delivery_change_log(delivery_id uuid,changed_by uuid,field text,old_value text,new_value text,reason text);
    create function change_units() returns trigger language plpgsql as $$
    begin if new.amount=42 then new.qty:=5; new.delivery_notes:='converted'; end if; return new; end $$;
    create trigger pieces_to_sets before update of amount on deliveries for each row execute function change_units();
  `)
}, 30000)
afterAll(async () => { await sql.close() })

beforeEach(async () => {
  await sql.exec(`
    truncate deliveries, order_modifications, delivery_change_log, return_collections, van_settlements, payment_adjustments;
    insert into deliveries(id,pending_modification_id,products,qty,amount,status,active_date,updated_at,rider_id,sales_type)
      values ('${id}','${mod}','2x Kit',2,65,'assigned','2026-12-21','${stamp}','${other}','sale');
    insert into order_modifications(id,target_delivery_id,reason,status,qty,original_qty,original_price,new_price,product_name,rider_id,created_at)
      values ('${mod}','${id}','product_cms','pending',1,3,100,65,'Kit','${other}','${stamp}');
  `)
})

async function read() {
  return (await sql.query(`select d.qty,d.products,d.amount::float,d.pending_modification_id,m.status,m.reviewed_by,
    (select count(*)::int from delivery_change_log) as audits
    from deliveries d join order_modifications m on m.target_delivery_id=d.id where m.id=$1`, [mod])).rows[0]
}

describe('CMS price decisions against disposable PostgreSQL', () => {
  it.each([
    ['approve', undefined, 65, 'approved'],
    ['approve', 60.35, 60.35, 'approved'],
    ['reject', undefined, 66.67, 'rejected'],
  ] as const)('applies %s at %s once without restoring refused units', async (action, adjustedPrice, amount, status) => {
    await save({ action, adjustedPrice })
    await expect(save()).rejects.toThrow(/changed/)
    expect(await read()).toEqual({ qty: 2, products: '2x Kit', amount, pending_modification_id: null, status, reviewed_by: actor, audits: 1 })
  })

  it.each([
    "update deliveries set stock_verified=true", "update deliveries set status='delivered'",
    "update deliveries set contractor_juice_counted_at=now()", "update deliveries set rider_paid=true",
    "update deliveries set payment_cash=65", "update deliveries set products='2x Different'",
    "update deliveries set updated_at=now()", "update deliveries set qty=3",
    "update order_modifications set reason='other'", "update order_modifications set qty=3",
    "update order_modifications set new_price=80", "update order_modifications set status='approved'",
    `insert into deliveries(id,source_delivery_id,sales_type) values ('${other}','${id}','free_item')`,
    `insert into deliveries(id,parent_delivery_id) values ('${other}','${id}')`,
    `insert into return_collections values ('${id}','2026-12-21')`,
    `insert into van_settlements values ('${other}','2026-12-22')`,
  ])('blocks stale, settled or linked work after %s', async change => {
    await sql.exec(change)
    const before = await read()
    await expect(save({ adjustedPrice: 80 })).rejects.toThrow()
    expect(await read()).toEqual(before)
  })
  it('rolls back a price trigger that rewrites the goods', async () => {
    const before = await read()
    await expect(save({ adjustedPrice: 42 })).rejects.toThrow(/order details/)
    expect(await read()).toEqual(before)
  })
  it('rejects a mismatched order or request and unsafe price input', async () => {
    await expect(save({ deliveryId: other })).rejects.toThrow(/changed/)
    await expect(save({ modificationId: other })).rejects.toThrow(/changed/)
    for (const adjustedPrice of [-1, NaN, Infinity, 4.125]) {
      expect(validPrice(adjustedPrice)).toBe(false)
      await expect(save({ adjustedPrice })).rejects.toThrow(/amount/)
    }
    expect((await read())).toMatchObject({ audits: 0, status: 'pending', pending_modification_id: mod })
  })
})
