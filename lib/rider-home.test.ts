import { beforeEach, describe, expect, it, vi } from 'vitest'
const data = vi.hoisted(() => ({ daily: false, linked: true, fallback: false, calls: [] as Array<{ table: string; filters: Record<string, unknown> }> }))
vi.mock('@/lib/business-date', () => ({ muToday: () => '2026-12-16', SYSTEM_LIVE_FROM: '2026-01-01' }))
vi.mock('@/lib/rider-day-pay', () => ({ loadDayPay: vi.fn(async () => (from?: string, to?: string) => ({ days: to ? 1 : from === '2026-12-14' ? 2 : from ? 3 : 4, amount: to ? 500 : from === '2026-12-14' ? 1000 : from ? 1500 : 2000 })) }))
vi.mock('@/lib/paid-deliveries', () => ({
  muMonths: () => ({ weekStart: '2026-12-14', thisMonthStart: '2026-12-01' }),
  readPaidDeliveries: vi.fn(async () => [
    { customer_name: 'A', contact_1: '1', delivery_date: '2026-12-16' },
    { customer_name: 'A', contact_1: '1', delivery_date: '2026-12-16' },
    { customer_name: 'B', contact_1: '2', delivery_date: '2026-12-02' },
    { customer_name: 'C', contact_1: '3', delivery_date: '2026-11-16' },
  ]),
}))
import { readPaidDeliveries } from '@/lib/paid-deliveries'
import { loadDayPay } from '@/lib/rider-day-pay'
import { loadRiderHome } from './rider-home'
function db() {
  return { from(table: string) {
    const filters: Record<string, unknown> = {}
    data.calls.push({ table, filters })
    const resolve = () => {
      if (table === 'riders') return { data: data.linked && (!data.fallback || filters.id) ? { id: 'selected-rider' } : null }
      if (table === 'rider_payment_settings') return { data: [{ payment_type: data.daily ? 'daily' : 'per_delivery', per_delivery_rate: 90, daily_rate: 500 }] }
      if (table === 'deliveries') return { data: [
        { customer_name: 'A', contact_1: '1', status: 'delivered', sales_type: 'sale' },
        { customer_name: 'A', contact_1: '1', status: 'delivered', sales_type: 'sale' },
        { customer_name: 'B', contact_1: '2', status: 'delivered', sales_type: 'free_item' },
        { customer_name: 'C', contact_1: '3', status: 'assigned', sales_type: 'sale' },
      ] }
      if (table === 'payment_transactions') return { data: [{ amount: 50, created_at: '', description: 'Test' }] }
      if (table === 'rider_stock') return { data: [{ opening_stock: 10, closing_stock: 7, internal_note: 'do not serialize' }] }
      throw Error(table)
    }
    const q: any = { select: () => q, eq: (k: string, v: unknown) => { filters[k] = v; return q }, order: () => q, limit: () => q, single: async () => resolve(), then: (f: any) => Promise.resolve(resolve()).then(f) }
    return q
  } } as unknown as Parameters<typeof loadRiderHome>[0]
}
beforeEach(() => { data.daily = false; data.linked = true; data.fallback = false; data.calls = []; vi.clearAllMocks() })
describe('shared rider home calculation', () => {
  it('scopes reads to the selected profile and resolved rider, deduplicates clients and excludes free gifts from pay', async () => {
    const client = db()
    const home = await loadRiderHome(client, { id: 'selected-profile', rider_id: null })
    expect(data.calls[0].filters).toEqual({ profile_id: 'selected-profile' })
    for (const c of data.calls.filter(c => ['deliveries', 'rider_stock', 'rider_payment_settings'].includes(c.table))) expect(c.filters.rider_id).toBe('selected-rider')
    expect(data.calls.find(c => c.table === 'payment_transactions')?.filters).toEqual({ recipient_id: 'selected-rider', recipient_type: 'rider', transaction_type: 'payout' })
    expect(readPaidDeliveries).toHaveBeenCalledWith(client, { riderIds: ['selected-rider'], from: '2026-01-01' })
    expect(home?.stats).toMatchObject({ todayTotal: 3, todayDelivered: 2, todayLeft: 1, todayEarnings: 90, weekDelivered: 1, monthDelivered: 2, lifetimeDelivered: 3, lifetimeEarnings: 270, totalPaidOut: 50, balanceOwed: 220, payMode: 'per_delivery' })
    expect(home?.stock).toEqual({ opening_stock: 10, closing_stock: 7 })
  })
  it('uses existing daily-pay calculations for daily-paid riders', async () => {
    data.daily = true
    const home = await loadRiderHome(db(), { id: 'selected-profile', rider_id: null })
    expect(loadDayPay).toHaveBeenCalledWith('selected-rider', 500)
    expect(home?.stats).toMatchObject({ todayEarnings: 500, weekEarnings: 1000, monthEarnings: 1500, lifetimeEarnings: 2000, balanceOwed: 1950, payMode: 'daily' })
  })
  it('preserves the explicit rider-id fallback, without using the admin identity', async () => {
    data.fallback = true
    expect(await loadRiderHome(db(), { id: 'selected-profile', rider_id: 'linked-rider' })).not.toBeNull()
    expect(data.calls.filter(c => c.table === 'riders').map(c => c.filters)).toEqual([{ profile_id: 'selected-profile' }, { id: 'linked-rider' }])
  })
  it('does not read deliveries or finances for an unlinked account', async () => {
    data.linked = false
    expect(await loadRiderHome(db(), { id: 'selected-profile', rider_id: null })).toBeNull()
    expect(data.calls.map(c => c.table)).toEqual(['riders'])
    expect(readPaidDeliveries).not.toHaveBeenCalled()
  })
})
