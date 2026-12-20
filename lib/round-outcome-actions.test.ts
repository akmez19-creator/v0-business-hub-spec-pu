import { describe, expect, it, vi } from 'vitest'
import { recordRoundOutcome } from './round-outcome-actions'
import { reusablePastAddress } from './inbox/address-history'
import { readItemChange } from './stock/item-change'

const db = vi.hoisted(() => ({ from: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'staff' } } }) } }),
  createAdminClient: () => db,
}))
vi.mock('@/lib/business-date', () => ({ muToday: () => '2026-12-19' }))
vi.mock('@/lib/orders/quick-order', () => ({ firstDeliveryDate: () => '2026-12-21' }))
vi.mock('@/lib/allocation/resolve', () => ({ resolveRegionAllocation: () => ({ riderId: 'new', contractorId: 'new-team', routeCode: 'B2' }) }))
vi.mock('@/lib/daily-stock-refresh', () => ({ refreshDailyStockCounts: vi.fn() }))
vi.mock('@/lib/list-labels', () => ({ listNamesFor: vi.fn() }))
vi.mock('@/lib/stock/return-check', () => ({ sheetPrintedBefore: vi.fn() }))
vi.mock('@/lib/stock/item-change', () => import('./stock/item-change'))

const saturday = '2026-12-19', monday = '2026-12-21', tuesday = '2026-12-22'
const marker = 'Region changed Bassin -> Beau Bassin by Alex'
type Row = Record<string, unknown>

// One open order. Read projections are copied, as in Supabase, so forgetting
// a legacy field in the initial select breaks the final-delivery test.
function fixture(fields: Row = {}) {
  const order = {
    id: 'order', status: 'assigned', locality: 'Bassin', active_date: saturday, delivery_date: saturday,
    rider_id: 'old', contractor_id: 'team', amount: 800, products: 'Parcel', qty: 2, stock_out: true,
    notes: null, delivery_notes: null, rescheduled_to: null, reschedule_reason: null,
    address_pin_recheck: false, location_flagged: false, ...fields,
  } as Parameters<typeof reusablePastAddress>[0] & Row
  const attempts: Row[] = [], returns: Row[] = []
  const tables: Record<string, Row[]> = {
    profiles: [{ role: 'storekeeper', name: 'Alex' }], deliveries: [order], delivery_attempts: attempts,
    return_collections: returns, rider_days_off: [], cash_collection_sessions: [], extension_settings: [{}],
  }
  db.from.mockImplementation((table: string) => {
    let rows = table === 'localities' ? [] : tables[table]
    if (!rows) throw Error('Unexpected read: ' + table)
    let columns: string[] = []
    return {
      select(s: string) { columns = s.split(', '); return this },
      eq() { return this }, not() { return this }, limit() { return this },
      order() { rows = [...rows].reverse(); return this },
      ilike(_key: string, name: string) { rows = [{ name }]; return this },
      single() { return { data: rows.length ? Object.fromEntries(columns.map(k => [k, rows[0][k] ?? null])) : null } },
      maybeSingle() { return table === 'delivery_attempts' ? { data: null } : this.single() },
      get data() { return rows },
      insert(r: Row) { rows.push(r) }, upsert(r: Row) { rows.push(r) },
      update(patch: Row) {
        expect(table).toBe('deliveries')
        Object.assign(order, patch)
        order.active_date = order.rescheduled_to ?? order.delivery_date
        return this
      },
    }
  })
  return { order, attempts, returns }
}

const deliver = (note: string) => recordRoundOutcome('order', { kind: 'delivered', amount: 800, payment: 'cash', note })

describe('round address evidence', () => {
  it('records a move with no typed reason, survives a later note and preserves the hand-back', async () => {
    const { order, attempts, returns } = fixture()
    await expect(recordRoundOutcome('order', { kind: 'postpone', date: monday, locality: 'Beau Bassin' })).resolves.toMatchObject({ success: true })
    expect(order).toMatchObject({ locality: 'Beau Bassin', rider_id: 'new', rte: 'B2', stock_out: false, delivery_notes: marker })
    expect(returns).toMatchObject([{ rider_id: 'old', qty: 2 }])
    expect(attempts).toMatchObject([{ attempt_date: saturday, rider_id: 'old', notes: order.reschedule_reason }])
    expect(order.reschedule_reason).toContain(marker)
    await deliver('Left at reception')
    expect(order.delivery_notes).toBe('Left at reception')
    expect(reusablePastAddress(order)).toBe(false)
  })

  it.each(['Bassin', 'Port Louis'])('protects a pending legacy move from %s before replacing delivery notes', async (from) => {
    const legacy = 'Region changed ' + from + ' -> Beau Bassin by Alex'
    const { order } = fixture({ locality: 'Beau Bassin', active_date: monday, rescheduled_to: monday, delivery_notes: legacy, reschedule_reason: 'Call after lunch' })
    await deliver('Delivered')
    expect(order.reschedule_reason).toBe('Call after lunch | ' + legacy)
    expect(order.delivery_notes).toBe('Delivered')
    expect(reusablePastAddress(order)).toBe(false)
  })

  it('keeps permanent intent across a date-only repeat without copying old item/stock instructions', async () => {
    const { order, attempts, returns } = fixture()
    await recordRoundOutcome('order', { kind: 'postpone', date: monday, locality: 'Beau Bassin', note: 'New home address', item: { qty: 1, amount: 800 } })
    expect(readItemChange(order.delivery_notes)?.was.qty).toBe(2)
    expect(returns).toHaveLength(1)
    await recordRoundOutcome('order', { kind: 'postpone', date: tuesday, note: 'Call first' })
    expect(order.reschedule_reason).toBe('Postponed by Alex after the round: Call first | New home address | ' + marker)
    expect(attempts[1].notes).toBe('Postponed by Alex after the round: Call first')
    await deliver('Thanks')
    expect(reusablePastAddress(order)).toBe(true)
  })

  it('keeps Map text once, carries the move over another postponement and resets on a different destination', async () => {
    const { order, attempts } = fixture()
    const note = 'Postponed to 21 Dec 2026 - Region change: Bassin → Beau Bassin'
    await recordRoundOutcome('order', { kind: 'postpone', date: monday, locality: 'Beau Bassin', note })
    expect(order.delivery_notes).toBe(note)
    expect(attempts[0].notes).toBe('Postponed by Alex after the round: ' + note)
    await recordRoundOutcome('order', { kind: 'postpone', date: tuesday, note: 'Permanent address' })
    expect(order.reschedule_reason).toContain('Region change: Bassin → Beau Bassin')
    await recordRoundOutcome('order', { kind: 'postpone', date: '2026-12-23', locality: 'Port Louis' })
    expect(order.reschedule_reason).toBe('Postponed by Alex after the round | Region changed Beau Bassin -> Port Louis by Alex')
    await deliver('Delivered')
    expect(reusablePastAddress(order)).toBe(false)
  })

  it('keeps a legacy one-off move through no-stock and date changes without affecting stock notes', async () => {
    const { order, attempts } = fixture({
      locality: 'Beau Bassin', delivery_notes: 'Monday only | ' + marker, reschedule_reason: null,
    })
    await recordRoundOutcome('order', { kind: 'no_stock', date: monday })
    expect(order.reschedule_reason).toBe('Not loaded on 2026-12-19 (no stock at store) | Monday only | ' + marker)
    expect(attempts[0].notes).toBe('Not loaded on 2026-12-19 (no stock at store)')
    expect(order.delivery_notes).toBe(attempts[0].notes)
    await recordRoundOutcome('order', { kind: 'postpone', date: tuesday, note: 'After lunch' })
    expect(order.reschedule_reason).toBe('Postponed by Alex after the round: After lunch | Monday only | ' + marker)
    expect(attempts[1].notes).toBe('Postponed by Alex after the round: After lunch')
    await deliver('Done')
    expect(reusablePastAddress(order)).toBe(false)
  })

  it('leaves an ordinary date-only or same-town change alone', async () => {
    const { order, attempts, returns } = fixture()
    await recordRoundOutcome('order', { kind: 'postpone', date: monday, locality: 'Bassin', note: 'Call first' })
    expect(order.reschedule_reason).toBe('Postponed by Alex after the round: Call first')
    expect(order.delivery_notes).toBe('Call first')
    expect(attempts[0].notes).toBe(order.reschedule_reason)
    expect(returns).toHaveLength(0)
    await deliver('Delivered')
    expect(reusablePastAddress(order)).toBe(true)
  })
})
