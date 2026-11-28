import { describe, expect, it } from 'vitest'
import { findCurrentDestination, getNavigationDestinations, navigationGroups } from '../../components/dashboard/navigation-model'
import type { UserRole } from '../../lib/types'

const path = '/dashboard/ad-intelligence'

describe('shared desktop and mobile navigation', () => {
  it.each(['admin', 'manager'] as const)('gives %s one distinct top-level intelligence destination', role => {
    const destinations = getNavigationDestinations(role)
    expect(destinations.filter(item => item.href === path)).toMatchObject([
      { href: path, group: 'intelligence', label: 'Mauritius Ad Intelligence' },
    ])
    expect(navigationGroups.find(group => group.id === 'intelligence')?.label).toBe('Ad Intelligence')
    expect(findCurrentDestination(destinations, path)?.href).toBe(path)
  })

  it.each(['marketing_agent', 'marketing_back_office', 'marketing_front_office', 'contractor', 'rider', 'storekeeper'] satisfies UserRole[])(
    'does not expose the destination to %s', role => {
      expect(getNavigationDestinations(role).some(item => item.href === path)).toBe(false)
    },
  )

  it.each(['admin', 'manager'] as const)('preserves %s operational and owned-ad navigation', role => {
    const destinations = getNavigationDestinations(role)
    expect(findCurrentDestination(destinations, '/dashboard/ads')?.group).toBe('customers')
    expect(destinations.some(item => item.href === '/dashboard/duplicate-orders')).toBe(true)
    expect(destinations.some(item => item.href === '/dashboard/inbox')).toBe(true)
  })
})
