import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PATCH } from './route'

const db = vi.hoisted(() => ({
  getUser: vi.fn(), admin: vi.fn(), profile: vi.fn(), profileId: vi.fn(),
  select: vi.fn(), active: vi.fn(), match: vi.fn(), update: vi.fn(), ids: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: db.getUser } }),
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: db.admin }))

const one = { id: 'demo-one', name: 'Rider A' }
const duplicate = { id: 'demo-two', name: 'RIDER A' }
const tablet = { riderName: '  rider a ', target: 28, singleRider: true }

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request') }))
  db.getUser.mockResolvedValue({ data: { user: { id: 'demo-staff' } } })
  db.admin.mockReturnValue({
    from(table: string) {
      if (table === 'profiles') return { select: () => ({ eq: db.profileId }) }
      if (table === 'riders') return { select: db.select, update: db.update }
      throw new Error('Unexpected table')
    },
  })
  db.profileId.mockReturnValue({ single: db.profile })
  db.profile.mockResolvedValue({ data: { role: 'admin' } })
  db.select.mockReturnValue({ eq: db.active })
  db.active.mockReturnValue({ ilike: db.match, data: [one], count: 1, error: null })
  db.match.mockResolvedValue({ data: [one], error: null })
  db.update.mockReturnValue({ in: db.ids })
  db.ids.mockResolvedValue({ error: null })
})
afterEach(() => { vi.unstubAllGlobals() })

async function patch(body: object, status: number) {
  const response = await PATCH(new Request('https://offline.invalid/api/ads/rider-targets', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))
  expect(response.status).toBe(status)
  expect(fetch).not.toHaveBeenCalled()
  if (status !== 200) {
    expect(db.update).not.toHaveBeenCalled()
    expect(db.ids).not.toHaveBeenCalled()
  }
  return response.json()
}

describe('Sales TV 2.0 rider target guard', () => {
  it('rejects an unsigned request before opening the admin client', async () => {
    db.getUser.mockResolvedValue({ data: { user: null } })
    await patch(tablet, 401)
    expect(db.admin).not.toHaveBeenCalled()
  })

  it.each([null, 'rider', 'storekeeper', 'contractor'])('denies profile %s before looking up riders', async role => {
    db.profile.mockResolvedValue({ data: role ? { role } : null })
    await patch(tablet, 403)
    expect(db.profileId).toHaveBeenCalledExactlyOnceWith('id', 'demo-staff')
    expect(db.active).not.toHaveBeenCalled()
  })

  it('rejects a case-insensitive duplicate without changing either target', async () => {
    db.active.mockReturnValue({ data: [one, duplicate], count: 2 })
    expect(await patch(tablet, 409)).toMatchObject({ success: false, error: expect.stringContaining('Regions') })
  })

  it('rejects a duplicate that the original ilike filter would miss', async () => {
    db.active.mockReturnValue({ data: [one, { ...duplicate, name: '   Rider a  ' }], count: 2 })
    await patch(tablet, 409)
  })

  it.each([null, 2])('fails closed when only one active row was returned and the count is %s', async count => {
    db.active.mockReturnValue({ data: [one], count })
    await patch(tablet, 409)
  })

  it.each(['rider', 'rider %', 'rider _'])('rejects even one non-exact result for %s', async riderName => {
    expect(await patch({ ...tablet, riderName }, 404)).toMatchObject({ success: false })
  })

  it('does not write if there is no active match', async () => {
    db.active.mockReturnValue({ data: [], count: 0 })
    await patch(tablet, 404)
  })

  it.each([-1, 501, 'not a number'])('blocks invalid target %s before rider lookup', async target => {
    await patch({ ...tablet, target }, 400)
    expect(db.active).not.toHaveBeenCalled()
  })

  it.each(['admin', 'manager'])('updates only the unique active rider for an authorized %s', async role => {
    db.profile.mockResolvedValue({ data: { role } })
    db.active.mockReturnValue({ data: [{ ...one, name: '  Rider A  ' }, { ...duplicate, name: 'Rider AB' }], count: 2 })
    expect(await patch(tablet, 200)).toEqual({ success: true, target: 28 })
    expect(db.active).toHaveBeenCalledExactlyOnceWith('is_active', true)
    expect(db.select).toHaveBeenCalledExactlyOnceWith('id, name', { count: 'exact' })
    expect(db.match).not.toHaveBeenCalled()
    expect(db.update).toHaveBeenCalledExactlyOnceWith({ daily_target: 28 })
    expect(db.ids).toHaveBeenCalledExactlyOnceWith('id', [one.id])
  })

  it('keeps the original multi-match and rounding behavior when the classic caller omits singleRider', async () => {
    db.match.mockResolvedValue({ data: [one, duplicate] })
    expect(await patch({ riderName: 'Rider A', target: 24.6 }, 200)).toEqual({ success: true, target: 25 })
    expect(db.match).toHaveBeenCalledExactlyOnceWith('name', 'Rider A')
    expect(db.update).toHaveBeenCalledExactlyOnceWith({ daily_target: 25 })
    expect(db.ids).toHaveBeenCalledExactlyOnceWith('id', [one.id, duplicate.id])
  })
})
