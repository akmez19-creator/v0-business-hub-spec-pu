import { describe, expect, it } from 'vitest'
import { adminModules, adminTvDestinations, canOpenSalesTv, findAdminDestination, getAdminNavigationDestinations, salesTv2 } from './admin-navigation-model'
import { getNavigationDestinations } from './navigation-model'

describe('admin workspace navigation', () => {
  it('shows Recruitment to Admin and Storekeeper without granting Lead Desk access', () => {
    const href = '/dashboard/storekeeper/recruitment'
    expect(findAdminDestination(href, '')).toMatchObject({ href, group: 'people', section: 'Team' })
    const storePages = getNavigationDestinations('storekeeper')
    expect(storePages.filter(page => page.href === href)).toHaveLength(1)
    expect(storePages.some(page => page.href === '/dashboard/inbox')).toBe(false)
    for (const role of ['manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office', 'contractor', 'rider', 'supplier'] as const) {
      expect(getNavigationDestinations(role).some(page => page.href === href)).toBe(false)
    }
  })

  it('keeps every permitted page exactly once and groups every tool', () => {
    const original = getNavigationDestinations('admin')
    const pages = getAdminNavigationDestinations()
    expect(new Set(pages.map(page => page.href)).size).toBe(pages.length)
    expect(pages.map(page => page.href).sort()).toEqual([...original, ...adminTvDestinations].map(page => page.href).sort())
    for (const page of pages.filter(page => page.href !== '/dashboard')) {
      expect(adminModules.filter(module => module.id === page.group)).toHaveLength(1)
    }
  })

  it('separates order work from marketing and AI, without changing other roles', () => {
    const before = getNavigationDestinations('manager')
    const pages = getAdminNavigationDestinations()
    expect(pages.find(page => page.href === '/dashboard/order-changes')?.group).toBe('customers')
    expect(pages.find(page => page.href === '/dashboard/ads')?.group).toBe('intelligence')
    expect(pages.find(page => page.href === '/dashboard/ai-agent')?.group).toBe('intelligence')
    expect(getNavigationDestinations('manager')).toEqual(before)
    expect(pages.find(page=>page.href==='/dashboard/mega-ai')?.group).toBe('intelligence')
    for (const role of ['manager','marketing_agent','storekeeper','rider','contractor','supplier'] as const)
      expect(getNavigationDestinations(role).some(page=>page.href==='/dashboard/mega-ai')).toBe(false)
    expect(before.find(page => page.href === '/dashboard/ads')?.group).toBe('customers')
  })

  it('places the new wall beside the original one and preserves Ads Manager access', () => {
    expect(adminTvDestinations.map(page => page.href)).toEqual([
      '/dashboard/deliveries/tv', '/dashboard/ads?view=tv', '/dashboard/ads/tv2',
    ])
    expect(salesTv2).toMatchObject({ label: 'Sales TV 2.0', group: 'intelligence' })
    expect(canOpenSalesTv('admin')).toBe(true)
    expect(canOpenSalesTv('manager')).toBe(true)
    for (const role of ['marketing_agent', 'marketing_back_office', 'marketing_front_office', 'contractor', 'rider', 'storekeeper', 'supplier'] as const) {
      expect(canOpenSalesTv(role)).toBe(false)
    }
  })

  it('recognises all TV views and their ordinary pages independently', () => {
    expect(findAdminDestination('/dashboard/ads/tv2', 'period=today')).toEqual(salesTv2)
    expect(findAdminDestination('/dashboard/ads', 'view=tv&period=today')?.label).toBe('Sales TV')
    expect(findAdminDestination('/dashboard/ads', 'period=today')?.label).toBe('Ads Manager')
    expect(findAdminDestination('/dashboard/deliveries/tv', '')?.label).toBe('Operations TV')
    expect(findAdminDestination('/dashboard/deliveries', '')?.label).toBe('Delivery overview')
    expect(findAdminDestination('/dashboard/deliveries/inventory', '')?.label).toBe('Stock on hand')
  })
})
