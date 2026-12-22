import { PGlite } from '@electric-sql/pglite'
import { expect, it, vi } from 'vitest'
import type { Client } from 'pg'
import { correctionContext, recordReview, saveCorrection, closeCorrection } from './corrections'
import { scheduleCms } from './schedule'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({}))
vi.mock('@/lib/admin-account-panel/server', () => ({}))
vi.mock('@/lib/messenger/pg', () => ({}))

it('keeps a completed round intact through locality, correction, linked retry and review', async () => {
  const pg = new PGlite()
  const actor = '11111111-1111-4111-a111-111111111111'
  const order = '22222222-2222-4222-a222-222222222222'
  const addon = '33333333-3333-4333-a333-333333333333'
  const gift = '44444444-4444-4444-a444-444444444444'
  const db = { query: async (q: string, args?: unknown[]) => {
    const result = await pg.query(q, args)
    return { ...result, rowCount: result.affectedRows ?? result.rows.length }
  } } as unknown as Client
  try {
    await pg.exec(`
      create table deliveries(id uuid primary key, order_code text, products text, product_id uuid, qty int default 1,
        amount numeric, status text default 'cms', sales_type text, locality text default 'A',
        parent_delivery_id uuid, source_delivery_id uuid, pending_modification_id uuid,
        rider_id uuid default '${actor}', contractor_id uuid default '${actor}', delivery_date date default '2026-12-20',
        active_date date generated always as (coalesce(rescheduled_to,delivery_date)) stored,
        updated_at timestamptz default now(), status_updated_at timestamptz default now(), delivery_notes text default 'No answer',
        stock_out bool default true, stock_verified bool default true, stock_out_at timestamptz, address_pin_recheck bool,
        delivered_at timestamptz, cancelled_at timestamptz, payment_status text, rider_paid bool, cash_collected bool,
        juice_collected bool, payment_cash numeric, payment_bank numeric, payment_juice numeric, contractor_cash_counted_at timestamptz,
        juice_transferred_at timestamptz, rescheduled_to date, reschedule_requested_to date, reschedule_reason text,
        reschedule_validated_at timestamptz, reschedule_declined_at timestamptz, reschedule_at timestamptz,
        reschedule_by uuid, reschedule_validated_by uuid);
      insert into deliveries(id,products,amount,sales_type,parent_delivery_id,source_delivery_id) values
        ('${order}','Set of 200',475,'sale',null,null), ('${addon}','Kit',575,'sale','${order}',null),
        ('${gift}','Free kit',0,'free_item',null,'${addon}');
      create table riders (id uuid, name text);
      create table localities (name text, is_active bool);
      insert into localities values ('B',true);
      create table rider_days_off (rider_id uuid, off_date date);
      create table rider_sheet_issues (rider_id uuid, sheet_date date, orders jsonb);
      create table delivery_change_log (id uuid default gen_random_uuid(), delivery_id uuid, changed_by uuid, field text, old_value text, new_value text, reason text);
      create table delivery_attempts (delivery_id uuid, attempt_no int, attempt_date date, status text, rider_id uuid, notes text);
      create table extension_settings (id int, holidays jsonb);
      create table cms_log (delivery_id uuid, event text, old_status text, new_status text, reason_text text, is_postponed bool, postponed_to date,
        rider_id uuid, contractor_id uuid, delivery_date date, amount numeric, changed_by uuid, note text);
    `)
    const physical = async () => (await pg.query('select id,products,amount,qty,status,stock_out,stock_verified,rider_id,contractor_id,delivery_date from deliveries order by id')).rows
    const original = await physical()
    const first = (await correctionContext(db, order)).preview
    expect(first.lines).toHaveLength(3)
    await saveCorrection(db, actor, { id: order, version: first.version, change: {kind:'locality', locality:'B'}, reason:'Customer called' })
    expect((await pg.query("select id from deliveries where locality='B'")).rows).toHaveLength(3)
    const change = { id: order, version:first.version, change:{kind:'result' as const}, reason:'Check van count' }
    await expect(saveCorrection(db, actor, change)).rejects.toThrow(/changed/)
    change.version = (await correctionContext(db, order)).preview.version
    await saveCorrection(db, actor, change)
    await expect(saveCorrection(db, actor, change)).rejects.toThrow(/already/)
    const request = (await db.query("select id from delivery_change_log where field='cms_correction'")).rows[0]
    await closeCorrection(db, actor, request.id, 'Count matches')
    const revision = async () => (await db.query('select updated_at::text,status_updated_at::text,reschedule_validated_at::text,rescheduled_to::text,reschedule_requested_to::text from deliveries where id=$1', [order])).rows[0]
    const before = await revision()
    const retry = { kind:'apply' as const, date:'2099-01-05', reason:'Customer called', proposal:null }
    await scheduleCms(db, actor, order, before, retry)
    await expect(scheduleCms(db, actor, order, before, retry)).rejects.toThrow(/changed/)
    expect((await pg.query("select id from deliveries where active_date='2099-01-05'")).rows).toHaveLength(3)
    expect((await pg.query("select * from delivery_attempts where status='cms' and attempt_date='2026-12-20'")).rows).toHaveLength(3)
    const latest = await revision()
    await recordReview(db, actor, {id: order, notes: 'No answer', revision: latest.updated_at, failedAt: latest.status_updated_at}, true)
    expect(await physical()).toEqual(original)
  } finally {
    await pg.close()
  }
}, 20000)
