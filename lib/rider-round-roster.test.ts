import { beforeEach, expect, it, vi } from 'vitest'
import { createAdminClient } from './supabase/server'
import { filterRiderRound } from './rider-round-roster'

vi.mock('server-only', () => ({}))
vi.mock('./supabase/server', () => ({ createAdminClient: vi.fn() }))

const date = '2026-11-23'
const scoped = (id: string, rider_id: string | null = 'rider-a', status = 'assigned') => ({ id, rider_id, status })
const booking = (id: string, rider_id = 'rider-a', outcome = 'confirmed') => ({
  ...scoped(id, rider_id), reschedule_at: null,
  order_confirmation_calls: { outcome, called_at: '2026-11-22T09:00:00Z', result_reason: 'already_called' },
})

beforeEach(() => vi.clearAllMocks())

it('returns only the original rider’s eligible stops and does not pass call records to the view', async () => {
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue({ data: [booking('ready'), booking('reassigned', 'rider-b'), booking('cancelled-call', 'rider-a', 'cancelled')], error: null }),
  }
  vi.mocked(createAdminClient).mockReturnValue({ from: vi.fn().mockReturnValue(query) } as unknown as ReturnType<typeof createAdminClient>)
  const ready = scoped('ready')
  const done = scoped('done', 'rider-a', 'delivered')
  const rows = [ready, done, scoped('reassigned'), scoped('cancelled-call'), scoped('unassigned', null), scoped('void', 'rider-a', 'cancelled')]

  await expect(filterRiderRound(rows, date)).resolves.toEqual([ready, done])
  expect(query.eq).toHaveBeenCalledWith('active_date', date)
  expect(query.in).toHaveBeenCalledWith('id', ['ready', 'reassigned', 'cancelled-call'])
})

it('keeps older rounds readable without looking up call records', async () => {
  const order = scoped('historical')
  await expect(filterRiderRound([order], '2026-11-21')).resolves.toEqual([order])
  expect(createAdminClient).not.toHaveBeenCalled()
})
