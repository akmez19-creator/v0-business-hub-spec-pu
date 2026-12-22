import { beforeEach, describe, expect, it, vi } from 'vitest'
import { recordAlreadyCalled, recordConfirmationCall } from '../confirmation-call-actions'
import { scheduleOpenOrderBatch } from '../stale-open-orders-actions'
import { checkConfirmationShortcuts } from './confirmation-shortcut-review'
import type { SupabaseClient } from '@supabase/supabase-js'

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
const address = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => db,
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'staff' } } }) } }),
}))
vi.mock('@/lib/inbox-ai-agent/identity', () => ({ isAiAgent: async () => false }))
vi.mock('@/lib/dispatch-address', () => ({
  checkAddressShortcuts: address, ADDRESS_CHECK_REQUIRED: 'Check the address.', ADDRESS_CHECK_UNAVAILABLE: 'Unavailable',
}))

const day = '2099-01-02'
const booked = '2099-01-01T12:00:00Z'
const after = '2099-01-01T12:30:00Z'
const row = (n: number) => ({
  id: 'aaaaaaaa-1111-2222-3333-' + String(n).padStart(12, '0'),
  order_code: 'AK-' + (1000 + n), created_at: booked, status: 'assigned', sales_type: 'sale',
})
const shortcut = { deliveryId: row(1).id, day, updatedAt: booked, expectedCallAt: null }
const revision = (n: number) => ({ id: row(n).id, day, updated_at: booked, call_at: null, call_outcome: null })
const batch = { target: day, orders: [revision(1), revision(2), revision(3)], mode: 'confirm' as const }
const wa = { owner: '12345', customer: '23123', direction: 'in', body: 'Please cancel my order', created_at: after }
let role: string, tables: Record<string, Record<string, unknown>[] | Error>

beforeEach(() => {
  role = 'admin'
  address.mockReset().mockResolvedValue({ holds: new Map(), unavailable: false })
  db.rpc.mockReset().mockResolvedValue({ data: { ok: true, processed: 1, moved: 0, toCall: 0 } })
  tables = {
    deliveries: [row(1), row(2), row(3)],
    inbox_ai_agent_actions: [
      { delivery_id: row(1).id, thread_key: 'whatsapp:12345:23123', region: 'North' },
      { delivery_id: row(2).id, thread_key: 'messenger:12345:23123', region: 'North' },
    ],
    whatsapp_messages: [wa],
    messenger_messages: [{ ...wa, body: 'Please do not cancel' }],
  }
  db.from.mockReset().mockImplementation((table: string) => {
    const rows = tables[table]
    if (rows instanceof Error) throw rows
    return {
      data: rows, error: null,
      select() { return this }, eq() { return this }, gt() { return this },
      order() { return this }, or() { return this }, limit() { return this },
      in(key: string, ids: string[]) {
        this.data = rows.filter(r => ids.includes(String(r[key])))
        return this
      },
      single: async () => ({ data: { role, approved: true } }),
    }
  })
})

describe('confirmation shortcuts', () => {
  it('keeps conflicting promises and set prices out of shortcut confirmations', async () => {
    tables.deliveries = [{ ...row(1), qty: 2 }, { ...row(2), qty: 2, amount: 475, products: 'Ice Tray Mold',
      product_id: 'tray', list_product: 'Ice Tray Mold - Set of 3' }, row(3)]
    tables.products = [{ id: 'tray', name: 'Ice Tray Mold', price: 0, bundle_prices: { 3: 475 } }]
    tables.whatsapp_messages = [{ ...wa, direction: 'out', body: 'We will change your order to 1 lamp.' }]
    expect(await scheduleOpenOrderBatch(batch)).toMatchObject({ ok: false, blockedIds: [row(1).id, row(2).id] })
    expect(db.rpc).not.toHaveBeenCalled()
  })
  it('stops a mixed batch before writing, then accepts the clean selection with its original revisions', async () => {
    role = 'storekeeper'
    const result = await scheduleOpenOrderBatch(batch)
    expect(result).toEqual({ ok: false, blockedIds: [row(1).id], error: expect.stringContaining('AK-1001') })
    expect(JSON.stringify(result)).not.toMatch(/AK-1002|Please cancel|23123/)
    expect(db.rpc).not.toHaveBeenCalled()
    const rest = batch.orders.slice(1)
    expect(await scheduleOpenOrderBatch({ ...batch, orders: rest })).toMatchObject({ ok: true })
    expect(db.rpc).toHaveBeenCalledWith('schedule_storekeeper_call_batch', expect.objectContaining({ p_orders: rest, p_already_called: true }))
  })

  it('lists known conflicts and only the unavailable channel, leaving unlinked orders usable', async () => {
    tables.messenger_messages = new Error('offline')
    const result = await scheduleOpenOrderBatch(batch)
    expect(result).toMatchObject({ ok: false, blockedIds: [row(1).id, row(2).id], error: expect.stringMatching(/AK-1001.*Could not check.*AK-1002/) })
    expect(db.rpc).not.toHaveBeenCalled()
    expect(await scheduleOpenOrderBatch({ ...batch, orders: [revision(3)] })).toMatchObject({ ok: true })
  })

  it('does not save if the refreshed orders cannot be read, and allows a clean retry', async () => {
    tables.deliveries = new Error('order read failed')
    const failure = await scheduleOpenOrderBatch(batch)
    expect(failure).toEqual({
      ok: false, blockedIds: batch.orders.map(o => o.id), error: expect.stringMatching(/Could not check.*3 orders.*Nothing was saved/),
    })
    expect((await recordAlreadyCalled(shortcut)).error).toMatch(/Could not check.*1 order/)
    expect(db.rpc).not.toHaveBeenCalled()
    tables.deliveries = [row(1)]
    tables.whatsapp_messages = []
    expect(await recordAlreadyCalled(shortcut)).toEqual({ success: true })
  })

  it('rejects the Lead Desk shortcut, while a real call can still save the verified address', async () => {
    role = 'marketing_agent'
    expect((await recordAlreadyCalled(shortcut)).error).toMatch(/AK-1001.*full confirmation call/)
    expect(db.rpc).not.toHaveBeenCalled()
    const result = await recordConfirmationCall({
      deliveryId: shortcut.deliveryId, outcome: 'confirmed', revision: { day, updatedAt: booked, riderId: null },
      location: { locality: 'Pailles', detail: 'Behind the factory', checked: true, routingConfirmed: false },
    })
    expect(result).toEqual({ success: true })
    expect(db.rpc).toHaveBeenCalledWith('save_verified_delivery_address', expect.objectContaining({ p_id: shortcut.deliveryId }))
  })

  it('checks even a later bulk confirmation and ignores pre-booking messages on a clean retry', async () => {
    const earlier = { ...revision(1), call_outcome: 'confirmed', call_at: '2099-01-01T13:30:00Z' }
    expect(await scheduleOpenOrderBatch({ ...batch, orders: [earlier], target: '2099-01-03' })).toMatchObject({ ok: false, blockedIds: [earlier.id] })
    tables.whatsapp_messages = [{ ...wa, created_at: '2099-01-01T11:30:00Z' }]
    expect(await recordAlreadyCalled(shortcut)).toMatchObject({ success: true })
    expect(db.rpc).toHaveBeenCalledWith('record_already_called_for_round', expect.objectContaining({ p_expected_at: booked }))
  })

  it('preserves role and address checks before reading chats and leaves request-call mode unchanged', async () => {
    role = 'rider'
    expect(await scheduleOpenOrderBatch(batch)).toMatchObject({ ok: false })
    expect((await recordAlreadyCalled(shortcut)).error).toBeTruthy()
    expect(address).not.toHaveBeenCalled()
    role = 'admin'
    address.mockResolvedValue({ holds: new Map([[row(1).id, 'Address check']]), unavailable: false })
    expect(await scheduleOpenOrderBatch(batch)).toMatchObject({ ok: false, error: expect.stringMatching(/address check/) })
    expect((await recordAlreadyCalled(shortcut)).error).toBe('Address check')
    expect(db.rpc).not.toHaveBeenCalled()
    await scheduleOpenOrderBatch({ ...batch, mode: 'request_call', target: '2099-01-03' })
    expect(db.rpc).toHaveBeenCalledWith('schedule_storekeeper_call_batch', expect.objectContaining({ p_already_called: false, p_orders: batch.orders }))
    expect(db.from.mock.calls.every(([table]) => table === 'profiles')).toBe(true)
  })

  it('keeps all blocked IDs but limits visible codes and skips completed orders', async () => {
    const rows = Array.from({ length: 125 }, (_, i) => row(i + 1))
    rows.at(-1)!.status = 'delivered'
    tables.deliveries = rows
    tables.inbox_ai_agent_actions = rows.map(r => ({ delivery_id: r.id, thread_key: 'whatsapp:12345:23123', region: 'North' }))
    const result = await checkConfirmationShortcuts(db as unknown as SupabaseClient, rows.map(o => o.id), 'batch')
    expect(result?.blockedIds).toEqual(rows.slice(0, -1).map(o => o.id))
    expect(result?.error.match(/AK-\d+/g)).toHaveLength(12)
  })
})
