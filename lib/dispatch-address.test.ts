import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { addressReviewReason, checkedDispatchRows, checkAddressShortcuts, loadAddressReviews, type AddressCandidate } from './dispatch-address'
import { canScheduleOpenOrder, type StaleOrder } from './stale-open-orders'

const day = '2027-01-11'
const order: AddressCandidate = { id: 'order-1', status: 'assigned', sales_type: 'sale', locality: 'Bassin', active_date: day, rider_id: 'rider' }
const action = { delivery_id: order.id, customer_text: 'Chateaux neuf bbassin', plan: { region: 'Bassin' }, review: null }
const verified = { detail: 'Opposite the village hall', locality: 'Bassin', verified_at: '2027-01-10T08:30:00Z' }

describe('address verification after an automatic booking', () => {
  it('flags real conflicting places but never treats a phone, an unrelated street or a short final answer as proof', () => {
    expect(addressReviewReason(order, action)).toMatch(/Confirmation calls/)
    expect(addressReviewReason({ ...order, locality: 'Beau Bassin' }, { ...action, plan: { region: 'Beau Bassin' }, customer_text: 'Bassin' })).toBeTruthy()
    expect(addressReviewReason({ ...order, locality: 'Bois Cheri Moka' }, { ...action, plan: { region: 'Bois Cheri Moka' }, customer_text: 'Bois Chéri' })).toBeTruthy()
    expect(addressReviewReason({ ...order, locality: 'Grand Bay' }, { ...action, plan: { region: 'Grand Bay' }, customer_text: 'Bois Chéri' })).toBeTruthy()
    expect(addressReviewReason({ ...order, locality: 'Grand Bay' }, { ...action, plan: { region: 'Grand Bay' }, customer_text: 'Bois Chéri Road, Grand Bay' })).toBeNull()
    expect(addressReviewReason({ ...order, locality: 'Pointe Aux Sables' }, { ...action, plan: { region: 'Pointe Aux Sables' }, customer_text: 'Pointe aux pimeny' })).toBeTruthy()
    for (const customer_text of ['yes', '57123456', 'Bassin Road Quatre Bornes', 'Bassin', null]) {
      expect(addressReviewReason(order, { ...action, customer_text })).toBeNull()
    }
    expect(addressReviewReason(order, { ...action, customer_text: 'yes', plan: { region: 'Bassin', notes: 'Red | Address: BBassin' } })).toBeTruthy()
  })
  it('requires a creation plan for this sale and exempts corrections, non-sales and goods already out', () => {
    for (const patch of [{ locality: 'Beau Bassin' }, { stock_out: true }, { sales_type: 'exchange' }, { sales_type: 'refund' }, { status: 'delivered' }, { status: 'picked_up' }]) {
      expect(addressReviewReason({ ...order, ...patch }, action)).toBeNull()
    }
    expect(addressReviewReason(order, { ...action, delivery_id: 'something-else' })).toBeNull()
    expect(addressReviewReason(order, { ...action, plan: null, review: { status: 'check', locality: 'Bassin' } })).toBeNull()
  })
  it('accepts a matching verified landmark even if the original booking conflicted', () => {
    expect(addressReviewReason({ ...order, delivery_verified_addresses: [verified] }, action)).toBeNull()
    expect(addressReviewReason({ ...order, delivery_verified_addresses: { ...verified, locality: 'Beau Bassin' } }, action)).toBeTruthy()
    expect(addressReviewReason({ ...order, delivery_verified_addresses: { ...verified, detail: ' ' } }, action)).toBeTruthy()
  })
  it('uses the conversation review when present and permits the normal confirmation path', () => {
    const check = { ...action, customer_text: 'Yes', review: { status: 'check', locality: 'Bassin' } }
    expect(addressReviewReason(order, check)).toBeTruthy()
    expect(addressReviewReason(order, { ...check, review: { status: 'unresolved', locality: null } })).toBeTruthy()
    expect(addressReviewReason(order, { ...check, plan: JSON.stringify(check.plan), review: JSON.stringify(check.review) })).toBeTruthy()
    expect(addressReviewReason({ ...order, delivery_verified_addresses: verified }, check)).toBeNull()
    expect(addressReviewReason(order, { ...action, review: { status: 'verified', locality: 'Bassin' } })).toBeNull()
    expect(addressReviewReason(order, { ...check, review: { status: 'check', locality: 'Grand Bassin' } })).toBeNull()
    const stale = { callStatus: 'to_call', addressReview: 'Check locality', onVan: false, day } as StaleOrder
    expect(canScheduleOpenOrder(stale, '2027-01-12', 'confirm')).toBe(false)
    expect(canScheduleOpenOrder(stale, '2027-01-12', 'request_call')).toBe(true)
    expect(canScheduleOpenOrder({ ...stale, addressReview: undefined }, '2027-01-12', 'confirm')).toBe(true)
  })
})

function fixture(orders: AddressCandidate[], printed = false, failHistoryFor = '', failSheets = false) {
  const reads: string[] = []
  const db = {
    from(table: string) {
      reads.push(table)
      const filters = new Map<string, string[]>()
      return {
        select() { return this },
        in(key: string, ids: string[]) {
          filters.set(key, ids)
          if (table === 'deliveries') return Promise.resolve({ data: orders.filter((row) => ids.includes(row.id)), error: null })
          return this
        },
        order() { return this },
        async range() {
          if (table === 'rider_sheet_issues') {
            if (failSheets) throw new Error('sheet unavailable')
            return { data: printed ? [{ rider_id: 'rider', sheet_date: day, orders: [{ id: order.id }] }] : [], error: null }
          }
          const ids = filters.get('delivery_id')!
          if (ids.includes(failHistoryFor)) throw new Error('history unavailable')
          return { data: ids.includes(order.id) ? [{ ...action, plan: null }, action] : [], error: null }
        },
      }
    },
  } as unknown as SupabaseClient
  return { db, reads }
}

describe('batch guard', () => {
  it('checks the selected IDs in batches, ignores manual orders and checks original plans only', async () => {
    const list = [order, ...Array.from({ length: 249 }, (_, i) => ({ ...order, id: 'other-' + i }))]
    const { db, reads } = fixture(list)
    const result = await checkAddressShortcuts(db, list.map((r) => r.id))
    expect([...result.holds.keys()]).toEqual([order.id])
    expect(reads.filter((s) => s === 'inbox_ai_agent_actions')).toHaveLength(3)
    expect(reads.filter((s) => s === 'rider_sheet_issues')).toHaveLength(1)
    expect(await checkedDispatchRows(db, list, day)).toHaveLength(249)
  })
  it('preserves existing paper sheets and does not query history after verification', async () => {
    const { db, reads } = fixture([order], true)
    expect(await checkedDispatchRows(db, [order], day)).toEqual([order])
    expect(await checkedDispatchRows(db, [{ ...order, rider_id: 'other' }], day)).toEqual([])
    expect(await checkedDispatchRows(db, [{ ...order, active_date: '2027-01-12' }], '2027-01-12')).toEqual([])
    reads.length = 0
    expect((await loadAddressReviews(db, [{ ...order, delivery_verified_addresses: verified }])).holds.size).toBe(0)
    expect(reads).toEqual([])
  })
  it('warns about missing booking history without moving ordinary sales off the route', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { db } = fixture([order], false, order.id)
      const result = await checkAddressShortcuts(db, [order.id])
      expect(result.unavailable).toBe(true)
      expect(result.holds.size).toBe(0)
      expect(await checkedDispatchRows(db, [order], day)).toEqual([order])
      expect(warn).toHaveBeenCalledTimes(2)
      expect(JSON.stringify(warn.mock.calls)).not.toContain(order.id)
    } finally { warn.mockRestore() }
  })
  it('retains a known hold if a different history batch or a sheet query fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const list = [order, ...Array.from({ length: 121 }, (_, i) => ({ ...order, id: 'other-' + i }))]
      const { db } = fixture(list, false, 'other-120', true)
      const result = await loadAddressReviews(db, list)
      expect(result.unavailable).toBe(true)
      expect([...result.holds.keys()]).toEqual([order.id])
      expect(warn).toHaveBeenCalledOnce()
    } finally { warn.mockRestore() }
  })
})
