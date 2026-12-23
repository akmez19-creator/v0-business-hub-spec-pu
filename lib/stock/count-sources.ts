import { TEST_ACCOUNTS } from '../ads/purchase-tests'
import { exactProductId } from '../orders/product-identity'
import { outgoingQty } from '../stock-direction'
import { advertisedProducts, type CountCatalogue } from './count-reference'
import { hasRoundIssue, type RoundDispatchOrder } from './live-opening-rows'

// Restrict the count to the same two trading accounts as Sales TV. Never
// change the shared ad snapshot, historical links, or Ads Manager filters.
const tradingAccounts = new Set(Object.keys(TEST_ACCOUNTS).map(id => 'act_' + id))
type Snapshot = {
  last_refresh: string
  accounts: { id: string; tvPartial?: boolean }[]
  campaigns: {
    id: string; name?: string; accountId: string; status?: string
    start_time?: string | null; stop_time?: string | null
  }[]
}

export function stockCampaigns(data: Snapshot, links: Parameters<typeof advertisedProducts>[1],
  available: Set<string>, now: number) {
  const stamp = Date.parse(data?.last_refresh)
  if (!Number.isFinite(stamp) || stamp > now || !Array.isArray(data?.campaigns) || !Array.isArray(data.accounts)) return null
  const present = data.accounts.filter(a => tradingAccounts.has(a.id))
  if (!present.length) return null
  let partial = [...tradingAccounts].some(id => !present.some(a => a.id === id && !a.tvPartial))
  const active = data.campaigns.filter(c => {
    if (c?.status !== 'ACTIVE' || !tradingAccounts.has(c.accountId)) return false
    if (!c.id || (c.start_time && !Number.isFinite(Date.parse(c.start_time))) ||
        (c.stop_time && !Number.isFinite(Date.parse(c.stop_time)))) {
      partial = true
      return false
    }
    if ((c.start_time && Date.parse(c.start_time) > now) || (c.stop_time && Date.parse(c.stop_time) <= now)) return false
    // Match only the named hiring campaign, never a product containing "rider".
    return !/^(?:MBM|DBM)\s*-\s*Delivery Rider\s*-\s*\d+$/i.test(c.name?.trim() ?? '')
  })
  return { ...advertisedProducts(active, links, available), asOf: data.last_refresh,
    partial, stale: now - stamp >= 15 * 60_000 }
}

type IssueRow = RoundDispatchOrder & {
  products: string | null; product_id?: string | null; qty: number | null; van_qty: number | null
}

// The opening plan can lose a row when the rider records CMS or NWD.
// Keep actual store handovers visible for counting through the day's results.
// No quantity is written back to the catalogue or subtracted from a shelf.
export function countIssues(due: IssueRow[], catalogue: CountCatalogue, day: string) {
  const issued: Record<string, number> = {}
  let unmatchedIssues = 0
  for (const row of due) {
    if (row.no_stock || !hasRoundIssue(row, day)) continue
    const qty = outgoingQty(row) - Math.max(0, Number(row.van_qty ?? 0))
    if (!(qty > 0)) continue
    const id = exactProductId(row.products ?? '', catalogue, row.product_id)
    if (!id || (row.product_id && id !== row.product_id)) {
      unmatchedIssues++
      continue
    }
    issued[id] = (issued[id] ?? 0) + qty
  }
  return { issued, unmatchedIssues }
}
