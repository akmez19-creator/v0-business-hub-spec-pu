import type { UserRole } from '@/lib/types'
import { navItems } from './navigation-config'
import { LayoutDashboard, MessageSquare, Truck, Boxes, Wallet, Users, Orbit, Radar } from 'lucide-react'

export const navigationGroups = [
  { id: 'home', label: 'Overview', icon: LayoutDashboard, description: 'Your day at a glance: entries, changes and how the AI compares to the team' },
  { id: 'customers', label: 'Sales', icon: MessageSquare, description: 'Leads, the AI agent that answers them, your clients and the ads that bring them' },
  { id: 'intelligence', label: 'Ad Intelligence', icon: Radar, description: 'Mauritius advertising discovery & observed signals' },
  { id: 'operations', label: 'Operations', icon: Truck, description: 'Delivery, coverage & exceptions' },
  { id: 'supply', label: 'Supply', icon: Boxes, description: 'Products, stock & purchasing' },
  { id: 'finance', label: 'Finance', icon: Wallet, description: 'Collections, payments & payroll' },
  { id: 'people', label: 'People', icon: Users, description: 'Your team & working day' },
  { id: 'system', label: 'System', icon: Orbit, description: 'Blueprint, settings & tools' },
] as const
export type NavigationGroup = typeof navigationGroups[number]['id']

/**
 * One line per page: what you do there. Shown on the menu cards so a new
 * agent can pick the right page without opening three of them.
 */
const pagePurpose: Record<string, string> = {
  '/dashboard': 'Today in numbers: entries, cash, deliveries and who is on.',
  '/dashboard/activity': 'Who typed which order, hour by hour.',
  '/dashboard/order-changes': 'Every edit made to an order after it was booked.',
  '/dashboard/duplicate-orders': 'Same phone, same product twice: merge or cancel.',
  '/dashboard/reply-audit': 'Side by side: what the AI replied vs what the team would have.',
  '/dashboard/mega-ai': 'Review recurring holds, staff corrections and the next decisions for Sales and Recruitment.',
  '/dashboard/ai-agent': 'Switch the AI agent live, watch or off; see what it sent, held or flagged.',
  '/dashboard/inbox': 'Every Messenger, comment and WhatsApp lead. The AI answers, you confirm what it holds, you call who went silent.',
  '/dashboard/clients': 'Every customer, their orders, phones and localities.',
  '/dashboard/ads': 'Facebook campaigns, budgets, purchase twins and the TV wall.',
  '/dashboard/ad-intelligence': 'What other Mauritian pages advertise and how it performs.',
  '/dashboard/product-master': 'Names, prices, photos, options and facts the AI quotes from.',
  '/dashboard/deliveries': 'The delivery day: booked, out, done, failed.',
  '/dashboard/deliveries/cancellations': 'Why orders were cancelled, what is still assigned, and what the AI recommends checking.',
  '/dashboard/deliveries/all': 'Search, filter and edit any delivery ever booked.',
  '/dashboard/deliveries/riders': 'Riders, their routes and today\u2019s load.',
  '/dashboard/deliveries/contractors': 'Partner teams who deliver for you.',
  '/dashboard/deliveries/collections': 'Cash and transfers collected per rider per day.',
  '/dashboard/deliveries/payments': 'Payment proofs, splits and what is still unpaid.',
  '/dashboard/deliveries/payroll': 'Rider and staff pay for the period.',
  '/dashboard/admin/deductions': 'Shortfalls, penalties and advances taken off pay.',
  '/dashboard/deliveries/inventory': 'Stock on hand per product, zone and van.',
  '/dashboard/deliveries/stock': 'Movements in and out of the store.',
  '/dashboard/deliveries/stock-counts': 'Physical counts against the system, with photos.',
  '/dashboard/purchasing': 'Containers and 1688 imports on their way.',
  '/dashboard/purchasing/suppliers': 'Foreign suppliers and their briefs.',
  '/dashboard/purchasing/reorders': 'What to reorder before it runs out.',
  '/dashboard/purchasing/local': 'Local purchases with VAT and reconciliation.',
  '/dashboard/purchasing/supplier-listings': 'Products suppliers list for you, and their portal logins.',
  '/dashboard/riders': 'Your deliveries, cash and earnings today.',
  '/dashboard/riders/deliveries': 'Your run, stop by stop.',
  '/dashboard/riders/map': 'Your stops on the map.',
  '/dashboard/riders/collections': 'Cash you hold and hand in.',
  '/dashboard/riders/stock': 'Products in your van.',
  '/dashboard/riders/earnings': 'What you earned per day.',
  '/dashboard/contractors': 'Your team\u2019s deliveries, cash and earnings.',
  '/dashboard/contractors/riders': 'Your riders and their routes.',
  '/dashboard/contractors/deliveries': 'Deliveries assigned to your team.',
  '/dashboard/contractors/map': 'Your team\u2019s stops on the map.',
  '/dashboard/contractors/collections': 'Cash your team collected.',
  '/dashboard/contractors/stock': 'Stock held by your team.',
  '/dashboard/contractors/earnings': 'Your team\u2019s earnings per day.',
  '/dashboard/contractors/accounting': 'Statements and settlements.',
  '/dashboard/contractors/wallet': 'Your balance with Made by Moris.',
  '/dashboard/storekeeper': 'The store today: in, out, cash.',
  '/dashboard/storekeeper/cash-collection': 'Cash riders hand in at the store.',
  '/dashboard/storekeeper/stock-in': 'Receive stock into the store.',
  '/dashboard/storekeeper/stock-out': 'Load riders and vans.',
  '/dashboard/storekeeper/history': 'Every store movement, by day.',
  '/dashboard/marketing-back-office': 'Back office day: orders typed, sales, stock.',
  '/dashboard/marketing-back-office/orders': 'Type an order for a customer.',
  '/dashboard/marketing-back-office/clients': 'Look a customer up before you book.',
  '/dashboard/marketing-back-office/sales': 'Sales per product and per agent.',
  '/dashboard/marketing-back-office/deliveries': 'Where the orders you typed are now.',
  '/dashboard/marketing-back-office/stock': 'What is in stock before you promise it.',
  '/dashboard/marketing-front-office': 'Front office day: leads, orders, follow-ups.',
  '/dashboard/marketing-front-office/orders': 'Book a new order.',
  '/dashboard/marketing-front-office/clients': 'Customers and their history.',
  '/dashboard/marketing-front-office/follow-up': 'Customers to chase today.',
  '/dashboard/admin/users': 'Accounts, roles and approvals.',
  '/dashboard/admin/team': 'Who is on the team and what they do.',
  '/dashboard/storekeeper/recruitment': 'Review rider applications, interviews and recruitment replies.',
  '/dashboard/admin/executives': 'Staff records and contracts.',
  '/dashboard/admin/timetable': 'Working days and hours per person.',
  '/dashboard/admin/cms': 'Review and validate CMS entries.',
  '/dashboard/admin/allocation': 'Split the day\u2019s deliveries across riders and regions.',
  '/dashboard/admin/regions': 'Localities, districts and routes.',
  '/dashboard/admin/settings': 'Business settings, channels and keys.',
  '/dashboard/admin/blueprint': 'How the whole system fits together.',
  '/dashboard/tools': 'Imports, exports and one-off utilities.',
}

const groupForSection: Record<string, NavigationGroup> = {
  '/dashboard': 'home',
  '/dashboard/inbox': 'customers',
  '/dashboard/clients': 'customers',
  '/dashboard/ads': 'customers',
  '/dashboard/ad-intelligence': 'intelligence',
  '/dashboard/product-master': 'supply',
  '/dashboard/inventory': 'supply',
  '/dashboard/purchasing': 'supply',
  '/dashboard/deliveries': 'operations',
  '/dashboard/riders': 'operations',
  '/dashboard/contractors': 'operations',
  '/dashboard/storekeeper': 'operations',
  '/dashboard/marketing-back-office': 'operations',
  '/dashboard/marketing-front-office': 'customers',
  '/dashboard/finance': 'finance',
  '/dashboard/admin/cms': 'operations',
  '/dashboard/admin/placement': 'operations',
  '/dashboard/admin/allocation': 'operations',
  '/dashboard/admin/regions': 'operations',
  '/dashboard/admin/users': 'people',
  '/dashboard/admin/team': 'people',
  '/dashboard/storekeeper/recruitment': 'people',
  '/dashboard/admin/executives': 'people',
  '/dashboard/admin/timetable': 'people',
  '/dashboard/admin/settings': 'system',
  '/dashboard/admin/blueprint': 'system',
  '/dashboard/tools': 'system',
}

export function getNavigationDestinations(role: UserRole) {
  return navItems.filter(item => item.roles.includes(role)).flatMap(item => {
    const children = item.subItems?.filter(child => !child.roles || child.roles.includes(role))
    return (children ?? [item]).map(child => ({
      href: child.href, label: child.label, icon: child.icon,
      section: item.label, group: groupForSection[item.href] ?? 'system',
      purpose: pagePurpose[child.href] ?? '',
    }))
  })
}
export type NavigationDestination = ReturnType<typeof getNavigationDestinations>[number]

export function findCurrentDestination(destinations: NavigationDestination[], pathname: string) {
  return destinations.filter(item => pathname === item.href || (item.href !== '/dashboard' && pathname.startsWith(item.href + '/')))
    .sort((a, b) => b.href.length - a.href.length)[0]
}

export function getDefaultPins(destinations: NavigationDestination[]) {
  const preferred = ['/dashboard', '/dashboard/inbox', '/dashboard/deliveries/all', '/dashboard/product-master', '/dashboard/admin/blueprint']
  const allowed = preferred.filter(href => destinations.some(item => item.href === href))
  return allowed.length ? allowed : destinations.slice(0, 4).map(item => item.href)
}
