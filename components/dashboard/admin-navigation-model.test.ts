import { describe, expect, it } from 'vitest'
import { adminModules, adminTvDestinations, findAdminDestination, getAdminNavigationDestinations } from './admin-navigation-model'
import { getNavigationDestinations } from './navigation-model'

describe('admin workspace navigation', () => {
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
    expect(before.find(page => page.href === '/dashboard/ads')?.group).toBe('customers')
  })

  it('recognises both TV views and their ordinary pages independently', () => {
    expect(findAdminDestination('/dashboard/ads', 'view=tv&period=today')?.label).toBe('Sales TV')
    expect(findAdminDestination('/dashboard/ads', 'period=today')?.label).toBe('Ads Manager')
    expect(findAdminDestination('/dashboard/deliveries/tv', '')?.label).toBe('Operations TV')
    expect(findAdminDestination('/dashboard/deliveries', '')?.label).toBe('Delivery overview')
    expect(findAdminDestination('/dashboard/deliveries/inventory', '')?.label).toBe('Stock on hand')
  })
})
