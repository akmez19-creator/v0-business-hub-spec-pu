export const PURCHASE_GOAL = 'MESSAGING_PURCHASE_CONVERSION'
export const TEST_ACCOUNTS: Record<string, string> = { '2596965990491515': 'MBM', '1076135617295424': 'DBM' }

export interface ReconciliationRow {
  key: string
  total_rows: number
  booked_rows: number
  cancelled_rows: number
  booked_value: number
  booked_clients: number
  delivered_rows: number
  delivered_value: number
  paid_rows: number
  recorded_payments: number
}
export interface PurchaseTest {
  id: string
  source_campaign_id: string
  source_name: string
  account_id: string
  status: 'preparing' | 'ready' | 'starting' | 'active' | 'paused' | 'failed'
  budget_minor: number
  days: number
  currency: string
  campaign_id: string | null
  adset_id: string | null
  ad_ids: string[]
  signal_evidence: string
  created_at: string
  launched_at: string | null
  end_at: string | null
  error: string | null
}
export interface Candidate {
  id: string
  name: string
  account: string
  adIds: string[]
  destination: string
  blocker: string | null
  goal: string
}
export interface TestReport {
  since: string | null
  until: string | null
  rows: ReconciliationRow[]
  candidates: Candidate[]
  tests: PurchaseTest[]
}
export interface Eligibility {
  compatible: boolean
  canPrepare: boolean
  reason: string | null
  destination: string
  currency: string
  suggestedDailyMinor: number
  goal: string
}
export type MetaAction = { action_type: string; value: string }

// Meta publishes overlapping aliases; choose ONE, never sum them.
export function purchaseCount(actions: MetaAction[] = []) {
  for (const key of ['omni_purchase', 'purchase', 'onsite_conversion.purchase', 'offsite_conversion.fb_pixel_purchase']) {
    const action = actions.find(a => a.action_type === key)
    if (action) return { count: Number(action.value) || 0, action: key }
  }
  return { count: 0, action: null }
}
export function validDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}
export function testBudget(value: unknown, days: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 100 || value > 500000)
    throw new Error('Total budget must be between USD 1 and USD 5,000, in whole cents.')
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 4 || days > 14)
    throw new Error('Choose a test lasting 4–14 days.')
  return { budget: value, days }
}
export function nextMauritiusDay(timestamp: string) {
  const day = new Date(timestamp).toLocaleDateString('en-CA', { timeZone: 'Indian/Mauritius' })
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
}
export function costPerBookedClient(spendUsd: number, clients: number) {
  return clients > 0 ? spendUsd / clients : null
}
