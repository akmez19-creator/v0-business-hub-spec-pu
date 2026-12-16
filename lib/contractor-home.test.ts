import { beforeEach, describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ linked: true, emptyTeam: false, calls: [] as Array<{ table: string; filters: Record<string, unknown> }> }))
vi.mock('@/lib/business-date', () => ({ muToday: () => '2026-12-16', SYSTEM_LIVE_FROM: '2026-01-01' }))
vi.mock('@/lib/paid-deliveries', async () => {
  const original = await vi.importActual<any>('@/lib/paid-deliveries')
  return { ...original, readPaidDeliveries: vi.fn(async (_db: unknown, options: { riderIds: string[] }) => options.riderIds.length ? [
    { customer_name: 'A', contact_1: '1', rider_id: 'rider-one', delivery_date: '2026-12-16' },
    { customer_name: 'A', contact_1: '1', rider_id: 'rider-one', delivery_date: '2026-12-16' },
    { customer_name: 'A', contact_1: '1', rider_id: 'rider-two', delivery_date: '2026-12-16' },
  ] : []) }
})
import { readPaidDeliveries } from '@/lib/paid-deliveries'
import { loadContractorHome } from './contractor-home'
function db() {
  return { from(table: string) {
    const filters: Record<string, unknown> = {}
    state.calls.push({ table, filters })
    const resolve = () => {
      if (table === 'contractors') return { data: state.linked ? { id: 'selected-contractor', name: 'Contractor', profile_id: 'target-profile', nic_number: 'private-identity-number' } : null }
      if (table === 'riders') return { data: state.emptyTeam ? [] : [{ id: 'rider-one', name: 'Contractor', profile_id: 'target-profile', is_active: true }, { id: 'rider-two', name: 'Teammate', profile_id: 'another-profile', is_active: true }] }
      if (table === 'rider_payment_settings') return { data: [{ rider_id: 'rider-one', per_delivery_rate: 90 }, { rider_id: 'rider-two', per_delivery_rate: 110 }] }
      if (table === 'deliveries') return { data: [
        { customer_name: 'A', contact_1: '1', rider_id: 'rider-one', status: 'delivered', sales_type: 'sale' },
        { customer_name: 'A', contact_1: '1', rider_id: 'rider-one', status: 'delivered', sales_type: 'sale' },
        { customer_name: 'B', contact_1: '2', rider_id: 'rider-two', status: 'delivered', sales_type: 'free_item' },
      ] }
      if (table === 'payment_transactions') return { data: [{ amount: 50 }] }
      throw Error(table)
    }
    const q: any = { select: () => q, eq: (k: string, v: unknown) => { filters[k] = v; return q }, in: (k: string, v: unknown) => { filters[k] = v; return q }, gte: () => q, order: () => q, single: async () => resolve(), then: (fn: any) => Promise.resolve(resolve()).then(fn) }
    return q
  } } as unknown as Parameters<typeof loadContractorHome>[0]
}
beforeEach(() => { state.linked = true; state.emptyTeam = false; state.calls = []; vi.clearAllMocks() })
describe('shared contractor home', () => {
  it('scopes the team and money to the selected contractor and preserves per-rider rates and stop deduplication', async () => {
    const client = db()
    const home = await loadContractorHome(client, { id: 'target-profile', contractor_id: null })
    expect(state.calls.find(c => c.table === 'contractors')?.filters).toEqual({ profile_id: 'target-profile' })
    expect(state.calls.find(c => c.table === 'riders')?.filters).toEqual({ contractor_id: 'selected-contractor' })
    expect(state.calls.find(c => c.table === 'deliveries')?.filters.rider_id).toEqual(['rider-one', 'rider-two'])
    expect(state.calls.find(c => c.table === 'payment_transactions')?.filters).toEqual({ recipient_id: 'selected-contractor', recipient_type: 'contractor', transaction_type: 'payout' })
    expect(readPaidDeliveries).toHaveBeenCalledWith(client, { riderIds: ['rider-one', 'rider-two'], from: '2026-01-01' })
    expect(home?.content.stats).toMatchObject({ todayTotal: 2, todayDelivered: 2, todayEarnings: 90, lifetimeEarnings: 200, lifetimeDelivered: 2, totalPaidOut: 50, balanceOwed: 150, totalRiders: 2 })
    expect(home?.content.riderBreakdown.map(r => r.isContractorSelf)).toEqual([true, false])
    expect(home?.content.hasNic).toBe(true)
    expect(JSON.stringify(home)).not.toContain('private-identity-number')
  })
  it('does not expand an empty team into unfiltered deliveries', async () => {
    state.emptyTeam = true
    const home = await loadContractorHome(db(), { id: 'target-profile', contractor_id: null })
    expect(state.calls.some(c => c.table === 'deliveries')).toBe(false)
    expect(home?.content.stats.todayTotal).toBe(0)
    expect(home?.content.riderBreakdown).toEqual([])
  })
  it('does not fetch finances for an unlinked contractor', async () => {
    state.linked = false
    expect(await loadContractorHome(db(), { id: 'target-profile', contractor_id: null })).toBeNull()
    expect(state.calls.map(c => c.table)).toEqual(['contractors'])
  })
})
