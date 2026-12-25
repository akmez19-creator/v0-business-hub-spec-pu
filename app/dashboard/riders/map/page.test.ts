import { beforeEach, expect, it, vi } from 'vitest'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { filterRiderRound, findRiderMapDate } from '@/lib/rider-round-roster'
import RiderMapPage from './page'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(), createAdminClient: vi.fn() }))
vi.mock('@/lib/business-date', () => ({ muToday: () => '2030-02-14' }))
vi.mock('@/lib/rider-round-roster', () => ({ findRiderMapDate: vi.fn(), filterRiderRound: vi.fn() }))
vi.mock('@/components/rider/mobile-layout', () => ({ RiderMobileLayout: () => null }))
vi.mock('@/app/dashboard/contractors/map/map-content', () => ({ MapPageContent: () => null }))

const date = '2030-02-15'
const stop = (id: string) => ({ id, rider_id: 'me', locality: 'Pailles', customer_name: id, rte: '3', status: 'assigned' })
const assigned = [stop('a'), stop('hidden'), stop('b')]
const visible = [assigned[0], assigned[2]]
const chain = () => ({
  select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
  order: vi.fn().mockReturnThis(), single: vi.fn(),
})

function fixture(contractor: string | null = 'mine') {
  const profile = chain(), rider = chain(), deliveries = chain()
  profile.single.mockResolvedValue({ data: { id: 'login', name: 'Driver' } })
  rider.single.mockResolvedValue({ data: { id: 'me', name: 'Driver', contractor_id: contractor } })
  deliveries.order.mockResolvedValue({ data: assigned, error: null })
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: 'login' } } }) },
    from: (table: string) => table === 'profiles' ? profile : table === 'riders' ? rider : deliveries,
  }
  vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>)
  vi.mocked(findRiderMapDate).mockResolvedValue(date)
  vi.mocked(filterRiderRound).mockResolvedValue(visible)
  const sheets = chain(), routes = chain()
  sheets.order.mockResolvedValue({ data: [{ rider_id: 'me', orders: [stop('b'), stop('hidden'), stop('a')] }] })
  routes.in.mockResolvedValue({ data: [] })
  const admin = { from: (table: string) => table === 'rider_sheet_issues' ? sheets : routes }
  vi.mocked(createAdminClient).mockReturnValue(admin as unknown as ReturnType<typeof createAdminClient>)
  return { db, deliveries, sheets, routes, rider }
}

beforeEach(() => vi.resetAllMocks())

it('uses only the signed-in rider’s visible orders and the selected round for printed positions', async () => {
  const { db, deliveries, sheets, routes, rider } = fixture()
  const page = await RiderMapPage()
  expect(rider.eq).toHaveBeenCalledWith('profile_id', 'login')
  expect(findRiderMapDate).toHaveBeenCalledWith(db, ['me'], '2030-02-14')
  expect(deliveries.select).toHaveBeenCalledWith(expect.stringContaining(', rte,'))
  expect(deliveries.eq).toHaveBeenCalledWith('rider_id', 'me')
  expect(deliveries.eq).toHaveBeenCalledWith('active_date', date)
  expect(filterRiderRound).toHaveBeenCalledWith(assigned, date)
  expect(sheets.eq).toHaveBeenCalledWith('contractor_id', 'mine')
  expect(sheets.eq).toHaveBeenCalledWith('kind', 'full')
  for (const q of [sheets, routes]) {
    expect(q.eq).toHaveBeenCalledWith('sheet_date', date)
    expect(q.in).toHaveBeenCalledWith('rider_id', ['me'])
  }
  expect(page.props.children.props.deliveries).toEqual(visible)
  expect(page.props.children.props.regionOrders).toEqual({
    me: { source: 'sheet', stops: ['pailles'], clients: [{ id: 'b', line: 1 }, { id: 'a', line: 3 }] },
  })
})

it('keeps the map usable without reading sheets if the rider has no contractor', async () => {
  fixture(null)
  const page = await RiderMapPage()
  expect(createAdminClient).not.toHaveBeenCalled()
  expect(page.props.children.props.deliveries).toEqual(visible)
  expect(page.props.children.props.regionOrders).toBeUndefined()
})

it('skips sheet access for an empty filtered round', async () => {
  fixture()
  vi.mocked(filterRiderRound).mockResolvedValue([])
  const page = await RiderMapPage()
  expect(createAdminClient).not.toHaveBeenCalled()
  expect(page.props.children.props.deliveries).toEqual([])
})
