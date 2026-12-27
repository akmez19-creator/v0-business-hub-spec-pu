import { Boxes, Landmark, LayoutDashboard, Megaphone, Settings2, ShoppingBag, Truck, Tv, Users, Wallet } from 'lucide-react'
import type { UserRole } from '@/lib/types'
import { navItems } from './navigation-config'
import { findCurrentDestination, getNavigationDestinations, type NavigationDestination, type NavigationGroup } from './navigation-model'

/** Shared by the admin home, navigator and page switcher. Permissions still come from navigation-config. */
export const adminModules = [
  { id: 'customers', label: 'Sales & customers', description: 'Conversations, customers and order follow-up.', icon: ShoppingBag, color: 'blue', action: 'Open sales tools' },
  { id: 'intelligence', label: 'Marketing & AI', description: 'Campaigns, advertising insights and AI conversations.', icon: Megaphone, color: 'teal', action: 'Open marketing tools' },
  { id: 'operations', label: 'Delivery operations', description: 'Plan the rounds, manage riders and review exceptions.', icon: Truck, color: 'green', action: 'Manage deliveries' },
  { id: 'supply', label: 'Stock & purchasing', description: 'Products, suppliers, imports and stock movements.', icon: Boxes, color: 'orange', action: 'Explore stock & purchases' },
  { id: 'finance', label: 'Finance', description: 'Collections, payments, payroll and deductions.', icon: Wallet, color: 'purple', action: 'Open finance tools' },
  { id: 'people', label: 'Team', description: 'People, access and the working day.', icon: Users, color: 'pink', action: 'Manage your team' },
  { id: 'system', label: 'Settings & tools', description: 'Business settings, system guides and utilities.', icon: Settings2, color: 'slate', action: 'Open settings & tools' },
] satisfies { id: NavigationGroup; label: string; description: string; icon: typeof Boxes; color: string; action: string }[]

export const adminNavigationGroups = [
  { id: 'home' as const, label: 'Overview', description: 'Choose a business module.', icon: LayoutDashboard },
  ...adminModules,
]

export const salesTv2: NavigationDestination = {
  href: '/dashboard/ads/tv2', label: 'Sales TV 2.0', icon: Tv, section: 'Live displays', group: 'intelligence',
  purpose: 'Manage campaigns, review sales, track riders and open Vision on a tablet.',
}

// Keep shortcuts aligned with Ads Manager, including when previewing a role.
const adsPage = navItems.find(page => page.href === '/dashboard/ads')
export function canOpenSalesTv(role: UserRole) {
  return adsPage?.roles.includes(role) ?? false
}

export const adminTvDestinations: NavigationDestination[] = [
  { href: '/dashboard/deliveries/tv', label: 'Operations TV', icon: Truck, section: 'Live displays', group: 'operations', purpose: 'Live delivery rounds, confirmations, rider progress and dues.' },
  { href: '/dashboard/ads?view=tv', label: 'Sales TV', icon: Tv, section: 'Live displays', group: 'intelligence', purpose: 'Campaign performance, clients, spend and advertising actions.' },
  salesTv2,
]

const groupOverrides: Record<string, NavigationGroup> = {
  '/dashboard/activity': 'customers',
  '/dashboard/order-changes': 'customers',
  '/dashboard/duplicate-orders': 'customers',
  '/dashboard/ads': 'intelligence',
  '/dashboard/mega-ai': 'intelligence',
}
const labelOverrides: Record<string, string> = {
  '/dashboard/deliveries': 'Delivery overview',
  '/dashboard/deliveries/inventory': 'Stock on hand',
}

const mcbBanking: NavigationDestination = {
  href: '/dashboard/admin/mcb', label: 'MCB Internet Banking', icon: Landmark, section: 'Finance', group: 'finance',
  purpose: 'Open mcb.mu to check a balance or copy an amount for a card repayment or top-up.',
}

export function getAdminNavigationDestinations(showMcb = false, showAiManagement = false): NavigationDestination[] {
  return [
    ...getNavigationDestinations('admin', showAiManagement).map(page => {
      const group = groupOverrides[page.href] ?? page.group
      return { ...page, group, label: labelOverrides[page.href] ?? page.label, section: adminNavigationGroups.find(module => module.id === group)?.label ?? page.section }
    }),
    ...(showMcb ? [mcbBanking] : []),
    ...adminTvDestinations,
  ]
}

export function findAdminDestination(pathname: string, query: string, destinations = getAdminNavigationDestinations()) {
  if (pathname === '/dashboard/ads' && new URLSearchParams(query).get('view') === 'tv') {
    return destinations.find(page => page.href === '/dashboard/ads?view=tv')
  }
  return findCurrentDestination(destinations, pathname)
}

// Two old bookmarks can point to the same workspace. Migrate only to pages
// available in this session, including when a previous admin signs back in.
export function adminShortcutHrefs(saved: unknown[], pages: NavigationDestination[]): string[] {
  const allowed = new Set(pages.map(page => page.href))
  const pins = new Set<string>()
  for (const old of saved) {
    if (typeof old !== 'string') continue
    const href = old === '/dashboard/ai-agent' || old === '/dashboard/reply-audit' ? '/dashboard/mega-ai' : old
    if (href !== '/dashboard' && allowed.has(href)) pins.add(href)
    if (pins.size === 8) break
  }
  return [...pins]
}
