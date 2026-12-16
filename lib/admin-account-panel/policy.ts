import type { UserRole } from '@/lib/types'

export const FRAME_HEADER = 'x-moris-phone'
export const INTERNAL_HEADER = 'x-moris-verified-view'
export const FRAME_PARAM = '__phone'
export const DATA_ROUTE = '/api/admin/account-panel/data'
export const LOOKUP_ROUTE = '/api/admin/account-panel/lookup'
export function landingPage(role: UserRole) {
  switch (role) {
    case 'rider': return '/dashboard/riders'
    case 'contractor': return '/dashboard/contractors'
    case 'storekeeper': return '/dashboard/storekeeper'
    case 'supplier': return '/supplier'
    default: return '/dashboard'
  }
}

export function isRead(method: string) {
  return method === 'GET' || method === 'HEAD'
}

// The phone can use the application's pages and business endpoints only.
// Never enter login, linked-account switching, public integrations or account management.
export function allowedRequest(path: string, method: string, actions: boolean) {
  if (path === LOOKUP_ROUTE) return method === 'POST'
  if (!actions && !isRead(method)) return false
  if (/^\/(dashboard|supplier)(\/|$)/.test(path)) return isRead(method) || method === 'POST'
  if (path === '/api/account/linked') return method === 'GET'
  if (path === DATA_ROUTE) return true
  return path.startsWith('/api/') &&
    !/^\/api\/(admin|auth|account|cron|extension|webhooks|shop|debug|internal)(\/|$)/.test(path)
}

// Only tables used by the native browser components. No arbitrary URL, RPC,
// auth, schema or service-role operations are exposed to a browser.
const tables = new Set([
  'bank_deposits', 'cash_collection_sessions', 'contractors', 'deductions', 'deliveries',
  'delivery_attempts', 'delivery_imports', 'extension_settings', 'import_mappings',
  'localities', 'product_1688_sku_links', 'product_aliases', 'product_price_history',
  'product_variants', 'products', 'profiles', 'purchase_orders', 'return_collections',
  'rider_stock', 'riders', 'stock_dispatch_sessions', 'stock_movements',
  'stock_transaction_items', 'stock_transactions',
])
export function allowedDataPath(path: string, method: string) {
  const table = /^\/rest\/v1\/([a-z0-9_]+)$/.exec(path)?.[1]
  if (table) return tables.has(table) && (table !== 'profiles' || isRead(method) || method === 'PATCH')
  if (path === '/rest/v1/rpc/find_duplicate_products') return method === 'POST'
  return /^\/storage\/v1\/object\/(product-images|reels|stock_issue_photos|van_return_photos)\/[a-zA-Z0-9_./-]+$/.test(path)
    && !path.includes('..') && !path.includes('//')
}
