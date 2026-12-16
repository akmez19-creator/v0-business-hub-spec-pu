import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ linked: true, fallback: false, failOrders: false, calls: [] as Array<{ table: string; fields: string; filters: Record<string, unknown> }> }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/business-date', () => ({ muToday: () => '2026-12-16' }))
vi.mock('@/lib/rider-round-roster', () => ({ filterRiderRound: vi.fn(async (rows: Array<{ status: string }>) => rows.filter(row => row.status !== 'cancelled')) }))
import { filterRiderRound } from '@/lib/rider-round-roster'
import { loadRiderOrders } from './rider-orders'

function database() {
  return { from(table: string) {
    const call = { table, fields: '', filters: {} as Record<string, unknown> }
    state.calls.push(call)
    const result = () => {
      if (table === 'riders') return { data: state.linked && (!state.fallback || call.filters.id) ? { id: 'rider-1', name: 'Rider', juice_policy: 'contractor' } : null, error: null }
      if (call.fields === '*' && call.filters.status === 'delivered') return { count: 63, error: null }
      if (call.fields === 'active_date') return { data: [{ active_date: '2026-12-15' }, { active_date: '2026-12-16' }, { active_date: '2026-12-16' }, { active_date: '2026-12-18' }], error: null }
      if (state.failOrders) return { data: null, error: { message: 'Database error' } }
      return { data: [
        { id: '1', customer_name: 'Jo', contact_1: '123', active_date: '2026-12-16', rider_id: 'rider-1', status: 'delivered' },
        { id: '2', customer_name: 'Jo', contact_1: '123', active_date: '2026-12-16', rider_id: 'rider-1', status: 'delivered' },
        { id: '3', customer_name: 'Kay', contact_1: '456', active_date: '2026-12-16', rider_id: 'rider-1', status: 'assigned' },
        { id: '4', customer_name: 'Sam', contact_1: '789', active_date: '2026-12-16', rider_id: 'rider-1', status: 'cancelled' },
      ], error: null }
    }
    const q: any = { select: (fields: string) => { call.fields = fields; return q }, eq: (key: string, value: unknown) => { call.filters[key] = value; return q }, neq: () => q, gte: () => q, order: () => q, single: async () => result(), then: (fn: any) => Promise.resolve(result()).then(fn) }
    return q
  } } as unknown as Parameters<typeof loadRiderOrders>[0]
}

beforeEach(() => { state.linked = true; state.fallback = false; state.failOrders = false; state.calls = []; vi.clearAllMocks() })
describe('selected rider orders', () => {
  it('only reads the authorized rider and preserves round filtering and unique customer counts', async () => {
    const result = await loadRiderOrders(database(), { id: 'target-profile', rider_id: null }, {})
    expect(state.calls[0].filters).toEqual({ profile_id: 'target-profile' })
    for (const call of state.calls.filter(call => call.table === 'deliveries')) expect(call.filters.rider_id).toBe('rider-1')
    expect(filterRiderRound).toHaveBeenCalledOnce()
    expect(result).toMatchObject({ level: 2, xpInCurrentLevel: 13, selectedDate: '2026-12-16', totalCount: 2, statusCounts: { delivered: 1, assigned: 1 }, riderJuicePolicies: { 'rider-1': 'contractor' } })
    expect(result?.deliveries).toHaveLength(3)
  })
  it('accepts a valid date and rejects an invalid calendar date', async () => {
    expect((await loadRiderOrders(database(), { id: 'target-profile', rider_id: null }, { date: '2026-12-18' }))?.selectedDate).toBe('2026-12-18')
    expect((await loadRiderOrders(database(), { id: 'target-profile', rider_id: null }, { date: '2026-02-30' }))?.selectedDate).toBe('2026-12-16')
  })
  it('uses only the profile-linked fallback, and does not read orders for an unlinked account', async () => {
    state.fallback = true
    expect(await loadRiderOrders(database(), { id: 'target-profile', rider_id: 'fallback-rider' }, {})).not.toBeNull()
    expect(state.calls.filter(c => c.table === 'riders').map(c => c.filters)).toEqual([{ profile_id: 'target-profile' }, { id: 'fallback-rider' }])
    state.calls = []; state.linked = false
    expect(await loadRiderOrders(database(), { id: 'target-profile', rider_id: null }, {})).toBeNull()
    expect(state.calls.map(c => c.table)).toEqual(['riders'])
  })
  it('reports a failed order read instead of rendering an empty round', async () => {
    state.failOrders = true
    await expect(loadRiderOrders(database(), { id: 'target-profile', rider_id: null }, {})).rejects.toThrow('Could not load your delivery round.')
  })
})
