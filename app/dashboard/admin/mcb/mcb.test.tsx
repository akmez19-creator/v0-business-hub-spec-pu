import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { findAdminDestination, getAdminNavigationDestinations } from '@/components/dashboard/admin-navigation-model'
import { getNavigationDestinations } from '@/components/dashboard/navigation-model'
import { canOpenMcb } from '@/lib/mcb-access'
import { mcbAmount } from './amount'
import McbPage from './page'

const { getUser, getProfile, preview, byId } = vi.hoisted(() => ({
  getUser: vi.fn(), getProfile: vi.fn(), preview: vi.fn(), byId: vi.fn(),
}))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: preview }))
vi.mock('next/navigation', () => ({ redirect: (to: string) => { throw Error('redirect ' + to) } }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser },
    from: (table: string) => {
      expect(table).toBe('profiles')
      return { select: (fields: string) => {
        expect(fields).toBe('role,approved')
        return { eq: byId }
      } }
    },
  }),
}))

describe('MCB access and navigation', () => {
  const path = '/dashboard/admin/mcb'
  const admin = { role: 'admin', approved: true } as const
  beforeEach(() => {
    vi.resetAllMocks()
    preview.mockResolvedValue(null)
    getUser.mockResolvedValue({ data: { user: { id: 'signed-in' } } })
    byId.mockReturnValue({ maybeSingle: getProfile })
    getProfile.mockResolvedValue({ data: admin })
  })

  it('shows the page only in the approved admin’s Finance workspace', async () => {
    const pages = getAdminNavigationDestinations(await canOpenMcb(admin))
    expect(pages.filter(p => p.href === path)).toHaveLength(1)
    expect(findAdminDestination(path, '', pages)).toMatchObject({ group: 'finance', label: 'MCB Internet Banking' })
    expect(pages.filter(p => p.href !== path)).toEqual(getAdminNavigationDestinations())
    expect(findAdminDestination(path, '')).toBeUndefined()
  })

  it('uses a fixed public homepage without any form submissions, account data or referrer', async () => {
    const html = renderToStaticMarkup(await McbPage())
    expect(byId).toHaveBeenCalledWith('id', 'signed-in')
    expect(html.match(/href="[^"]+"/g)).toEqual(['href="https://mcb.mu/"'])
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toMatch(/referrerpolicy="no-referrer"/i)
    expect(html).not.toMatch(/<form|type="password"|signed-in/)
  })

  it.each(['manager', 'storekeeper', 'rider', 'contractor', 'marketing_agent', 'marketing_back_office', 'marketing_front_office', 'supplier'] as const)('keeps %s out even via a direct link', async role => {
    const user = { role, approved: true }
    getProfile.mockResolvedValue({ data: user })
    expect(await canOpenMcb(user)).toBe(false)
    expect(getNavigationDestinations(role).some(p => p.href === path)).toBe(false)
    await expect(McbPage()).rejects.toThrow('redirect /dashboard')
  })

  it('excludes account previews including an approved administrator', async () => {
    preview.mockResolvedValue({ targetId: 'signed-in' })
    expect(await canOpenMcb(admin)).toBe(false)
    await expect(McbPage()).rejects.toThrow('redirect /dashboard')
  })

  it.each([{ data: null }, { data: admin, error: new Error() }, { data: { ...admin, approved: false } }])('denies a missing, failed or unapproved profile', async result => {
    getProfile.mockResolvedValue(result)
    await expect(McbPage()).rejects.toThrow('redirect /dashboard')
  })

  it('requires authentication before looking up the profile', async () => {
    getUser.mockResolvedValue({ data: { user: null } })
    await expect(McbPage()).rejects.toThrow('redirect /auth/login')
    expect(getProfile).not.toHaveBeenCalled()
  })
})

describe('MCB copy amount', () => {
  it.each([
    ['10000', '10000.00'], ['0.01', '0.01'], [' 1,250.50 ', '1250.50'],
    ['1 250,50', '1250.50'], ['001,9', '1.90'], ['9\u202f000', '9000.00'],
    ['99,999,999.99', '99999999.99'], ['0000008.1', '8.10'],
  ])('prepares %s as an exact decimal without rounding', (raw, result) => {
    expect(mcbAmount(raw)).toBe(result)
  })
  it.each(['', ' ', '0', '0.00', '-100', '+50', '1e4', '12.345', '1,12,34', '0,123', '13,45.67', '1.2.3', '0x10', '1234567890123', 'Rs 100', '100&x=1'])('rejects %j', raw => {
    expect(mcbAmount(raw)).toBeNull()
  })
})
