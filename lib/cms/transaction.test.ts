import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), connect: vi.fn(), phoneContext: vi.fn(), end: vi.fn(), query: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.auth } }) }))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: mocks.phoneContext }))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: mocks.connect }))
import { withCmsTransaction, auditCms, cmsErrorMessage } from './transaction'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ data: { user: { id: 'reviewer' } } })
  mocks.end.mockResolvedValue(undefined)
  mocks.connect.mockResolvedValue({ query: mocks.query, end: mocks.end })
  mocks.query.mockResolvedValue({ rows: [{ id: 'reviewer' }] })
})

describe('CMS transaction boundary', () => {
  it('cannot use an account support view to write through privileged SQL', async () => {
    mocks.phoneContext.mockResolvedValue({ mode: 'view' })
    await expect(withCmsTransaction(vi.fn())).rejects.toThrow(/own account/)
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('does not connect without a verified user', async () => {
    mocks.auth.mockResolvedValue({ data: { user: null } })
    await expect(withCmsTransaction(vi.fn())).rejects.toThrow(/Sign in/)
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('rejects a reviewer without the database role and releases the connection', async () => {
    mocks.query.mockResolvedValue({ rows: [] })
    const work = vi.fn()
    await expect(withCmsTransaction(work)).rejects.toThrow(/approved managers/)
    expect(work).not.toHaveBeenCalled()
    expect(mocks.query).toHaveBeenLastCalledWith('rollback')
    expect(mocks.end).toHaveBeenCalledOnce()
  })
  it('records the authenticated actor and the old and new values before committing', async () => {
    await withCmsTransaction((db, actor) => auditCms(db, actor, 'order', 'locality', 'A', 'B', 'Call'))
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('insert into public.delivery_change_log'),
      ['order', 'reviewer', 'locality', 'A', 'B', 'Call'])
    expect(mocks.query).toHaveBeenLastCalledWith('commit')
    expect(mocks.end).toHaveBeenCalledOnce()
  })
  it('rolls back the whole decision when another write wins', async () => {
    await expect(withCmsTransaction(async db => {
      await db.query('first write')
      throw Object.assign(new Error('conflict'), { code: '40001' })
    })).rejects.toThrow(/Another update/)
    expect(mocks.query).toHaveBeenLastCalledWith('rollback')
    expect(mocks.query).not.toHaveBeenCalledWith('commit')
    expect(mocks.end).toHaveBeenCalledOnce()
  })
  it('keeps internal database details out of action responses', () => {
    expect(cmsErrorMessage(new Error('private connection details'))).not.toContain('private')
  })
})
