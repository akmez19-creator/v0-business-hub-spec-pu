import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET } from './route'

const { getUser, profile, load, write } = vi.hoisted(() => ({
  getUser: vi.fn(), profile: vi.fn(), load: vi.fn(), write: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => {
  const query = { select: () => query, eq: () => query, single: profile, maybeSingle: profile }
  const db = {
    from(table: string) {
      if (table !== 'profiles') throw new Error('Unexpected database access')
      return query
    },
  }
  return {
    createClient: async () => ({ ...db, auth: { getUser } }),
    createAdminClient: () => db,
  }
})
vi.mock('@/lib/rider-pay-report', () => ({ loadRiderPayReport: load }))
vi.mock('@/lib/rider-pay-xlsx', () => ({ writeRiderPayWorkbook: write }))

const contractor = '8f0d2845-e668-4d87-87de-242ed54eb384'
const week = '2026-12-28'
const bytes = new Uint8Array([80, 75, 3, 4])
const download = (query = '') => GET(new Request('https://example.test/api/storekeeper/rider-pay/export' + query))
const signIn = (role: string, approved: boolean, email = 'staff@example.test') => {
  getUser.mockResolvedValue({ data: { user: { id: 'staff', email } }, error: null })
  profile.mockResolvedValue({ data: { role, approved }, error: null })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  // Monday in Mauritius, Sunday in UTC.
  vi.setSystemTime(new Date('2026-12-27T21:45:00Z'))
  signIn('storekeeper', true)
  load.mockResolvedValue({ sheets: [{ name: 'Summary' }], filename: 'rider-pay.xlsx' })
  write.mockReturnValue(bytes)
})

afterEach(() => { vi.useRealTimers() })

it('requires a session before reading any payroll data', async () => {
  getUser.mockResolvedValue({ data: { user: null }, error: null })
  expect((await download()).status).toBe(401)
  expect(profile).not.toHaveBeenCalled()
  expect(load).not.toHaveBeenCalled()
})

it.each([
  ['manager', true, 'manager@example.test'],
  ['rider', true, 'rider@example.test'],
  ['contractor', true, 'contractor@example.test'],
  ['storekeeper', false, 'staff@example.test'],
  ['admin', true, 'AI-Agent@akmez.system'],
  ['storekeeper', true, 'ai-agent@akmez.system'],
] as const)('refuses access to %s (%s, %s) before reading payroll', async (role, approved, email) => {
  signIn(role, approved, email)
  expect((await download()).status).toBe(403)
  expect(load).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it.each(['admin', 'storekeeper'])('serves a private Excel attachment to an approved %s', async role => {
  signIn(role, true)
  const response = await download()
  expect(response.status).toBe(200)
  expect(load).toHaveBeenCalledWith(expect.anything(), { contractor: null, week: null, today: '2026-12-28' })
  expect(response.headers.get('content-type')).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  expect(response.headers.get('content-disposition')).toMatch(/^attachment;.*filename="?rider-pay\.xlsx"?$/i)
  expect(response.headers.get('cache-control')).toContain('private')
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
})

it.each([
  [`?week=${week}&contractor=${contractor}`, contractor, week],
  [`?contractor=${contractor}`, contractor, null],
  [`?week=${week}`, null, week],
] as const)('passes only the requested payout scope for %s', async (query, id, monday) => {
  expect((await download(query)).status).toBe(200)
  expect(load).toHaveBeenCalledWith(expect.anything(), { contractor: id, week: monday, today: '2026-12-28' })
})

it.each([
  '?week=', '?week=invalid', '?week=2026-02-30', '?week=2026-12-29', `?week=${week}&week=${week}`,
  '?contractor=', '?contractor=not-an-id', `?contractorId=${contractor}`,
  `?contractor=${contractor}&contractor=${contractor}`,
])('does not broaden invalid filters to all payouts for %s', async query => {
  expect((await download(query)).status).toBe(400)
  expect(load).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('returns 404 when the requested payout scope is empty', async () => {
  load.mockResolvedValue(null)
  const response = await download(`?contractor=${contractor}`)
  expect(response.status).toBe(404)
  expect(write).not.toHaveBeenCalled()
})

it.each(['read', 'write'])('does not expose internal details on a %s failure', async step => {
  const failure = new Error('private payroll details')
  if (step === 'read') load.mockRejectedValue(failure)
  else write.mockImplementation(() => { throw failure })
  const response = await download()
  expect(response.status).toBe(500)
  expect(response.headers.get('content-disposition')).toBeNull()
  const body = await response.json()
  expect(body.error).toBeTruthy()
  expect(JSON.stringify(body)).not.toContain(failure.message)
})
