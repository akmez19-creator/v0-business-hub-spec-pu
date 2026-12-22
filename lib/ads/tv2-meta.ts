import 'server-only'
import { extractConversions, type FbAction } from '@/lib/ads-conversions'
import { fbGet, getAppUsage } from '@/lib/facebook/graph'
import { createAdminClient } from '@/lib/supabase/server'
import { usdToRs } from './currency'
import { TEST_ACCOUNTS, validDay } from './purchase-tests'
import { mruToday } from './tv-period'
import type { MetaCampaign as Campaign, TvFeed as TvMeta } from './tv2-report'

type CachedRow = {
  id: string; accountId: string; name: string; status?: string; spend: string; messages: number
  ads?: { id: string }[]; adIds?: string[]
}
type Insight = {
  campaign_id: string; campaign_name: string; ad_id: string; spend: string
  account_currency: string; actions?: FbAction[]
}
type Page = { data: Insight[]; paging?: { next?: string; cursors?: { after?: string } } }

const ttl = 15 * 60_000
const accounts = Object.entries(TEST_ACCOUNTS)
const recent = new Map<string, TvMeta>()
const pending = new Map<string, Promise<TvMeta>>()

function id(value: string) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('Invalid Meta ID.')
  return value
}
function cents(value: string | number) {
  if (!/^\d+(\.\d{1,2})?$/.test(String(value))) throw new Error('Invalid Meta spend.')
  return Math.round(Number(value) * 100)
}

// Read the shared row directly. The legacy cached endpoint can refresh and write it.
async function sharedSnapshot() {
  const { data, error } = await createAdminClient().from('ads_cache')
    .select('accounts,campaigns,account_spends,last_refresh').eq('cache_key', 'today_spend').maybeSingle()
  if (error || !data || !Array.isArray(data.campaigns)) return null
  const stamp = new Date(data.last_refresh)
  if (!Number.isFinite(stamp.getTime()) || stamp.getTime() > Date.now()) return null
  const campaigns: Campaign[] = []
  const seen = new Set<string>()
  const warnings: string[] = []
  for (const [key, account] of accounts) {
    const accountId = 'act_' + key
    if (!data.accounts?.some((a: { id: string; currency: string; tvPartial?: boolean }) => a.id === accountId && a.currency === 'USD' && !a.tvPartial)) return null
    let sum = 0
    for (const row of data.campaigns as CachedRow[]) {
      if (row.accountId !== accountId) continue
      if (seen.has(id(row.id)) || !Number.isSafeInteger(row.messages) || row.messages < 0) return null
      seen.add(row.id)
      const spend = cents(row.spend)
      sum += spend
      const adIds = [...new Set((row.ads?.map(ad => ad.id) ?? row.adIds ?? []).map(id))]
      if (spend && !adIds.length) return null
      campaigns.push({ id: row.id, name: row.name, account, spendRs: usdToRs(spend / 100),
        adIds, messages: row.messages, status: row.status ?? null })
    }
    if (sum !== cents(data.account_spends[accountId])) warnings.push(account + ' campaign spend differs from the account total.')
  }
  if (Date.now() - stamp.getTime() >= ttl) warnings.push('Today’s Meta snapshot is over 15 minutes old.')
  const excluded = Object.entries(data.account_spends).some(([key, amount]) =>
    Number(amount) > 0 && !accounts.some(([configured]) => key === 'act_' + configured))
  const snapshot: TvMeta = { source: 'cache', asOf: stamp.toISOString(), campaigns, warning: warnings.join(' ') || null }
  return { snapshot, day: mruToday(stamp), excluded }
}

// An order may arrive days after the last impression. Reuse the ad IDs,
// never another period’s spend, messages or campaign state.
function addCatalogue(rows: Campaign[], catalogue: Campaign[]) {
  const byId = new Map(rows.map(row => [row.id, row]))
  for (const row of catalogue) {
    const match = byId.get(row.id)
    if (match) match.adIds = [...new Set([...match.adIds, ...row.adIds])]
    else if (row.adIds.length) byId.set(row.id, { ...row, spendRs: 0, messages: 0, status: null })
  }
  return Array.from(byId.values())
}

async function accountInsights(key: string, account: string, range: string, token: string) {
  const params = new URLSearchParams({ level: 'ad', time_range: range, limit: '500', access_token: token,
    fields: 'account_currency,campaign_id,campaign_name,ad_id,spend,actions' })
  const campaigns = new Map<string, Campaign>()
  const seen = new Set<string>()
  for (let page = 0; page < 10; page++) {
    const usage = getAppUsage()
    if (usage && usage.pct >= 90 && Date.now() - usage.at < 300_000) throw new Error('Meta quota reserved.')
    // Own the cache for the complete window. fbGet's per-page cache silently
    // serves stale results on errors, which would give a misleading asOf.
    const result: Page = await fbGet('https://graph.facebook.com/v21.0/act_' + key + '/insights?' + params,
      { cacheTtl: 0, timeoutMs: 8_000 })
    if (!Array.isArray(result.data)) throw new Error('Missing Meta insights.')
    for (const row of result.data) {
      if (row.account_currency !== 'USD' || seen.has(id(row.ad_id))) throw new Error('Inconsistent Meta insights.')
      seen.add(row.ad_id)
      const campaign = campaigns.get(id(row.campaign_id)) ?? {
        id: row.campaign_id, name: row.campaign_name, account, adIds: [] as string[], status: null, spendRs: 0, messages: 0,
      }
      campaign.adIds.push(row.ad_id)
      campaign.spendRs += usdToRs(cents(row.spend) / 100)
      campaign.messages += extractConversions(row.actions).messages
      campaigns.set(row.campaign_id, campaign)
    }
    if (!result.paging?.next) return Array.from(campaigns.values())
    const after = result.paging.cursors?.after
    if (!after || after === params.get('after')) break
    params.set('after', after)
  }
  throw new Error('Incomplete Meta insights.')
}

async function load(since: string, until: string, range: string): Promise<TvMeta> {
  const today = mruToday()
  const key = range + (until === today ? ':open' : ':closed')
  const previous = recent.get(key)
  if (until < today && previous && Date.now() - Date.parse(previous.asOf) < ttl) return previous
  const shared = await sharedSnapshot().catch(() => null)
  const cached = since === today && shared?.day === today ? shared.snapshot : null
  const scope = cached && shared?.excluded ? 'Other ad accounts also spent today. Only MBM and DBM are included.' : null
  if (cached && !cached.warning) return { ...cached, warning: scope }
  if (previous && Date.now() - Date.parse(previous.asOf) < ttl) return previous
  try {
    const token = process.env.FACEBOOK_ACCESS_TOKEN
    if (!token) throw new Error('Missing Meta configuration.')
    const rows = await Promise.all(accounts.map(([key, account]) => accountInsights(key, account, range, token)))
    const snapshot: TvMeta = { source: 'meta', asOf: new Date().toISOString(),
      campaigns: addCatalogue(rows.flat(), shared?.snapshot.campaigns ?? []), warning: scope }
    if (recent.size >= 16) recent.delete(recent.keys().next().value!)
    recent.set(key, snapshot)
    return snapshot
  } catch {
    if (previous && (!cached || Date.parse(previous.asOf) > Date.parse(cached.asOf)))
      return { ...previous, warning: 'Meta refresh failed. Showing an older snapshot for these dates.' }
    if (cached) return { ...cached, warning: ['Meta refresh failed.', cached.warning, scope].filter(Boolean).join(' ') }
    throw new Error('Meta spend is unavailable for these dates.')
  }
}

export async function readTvMeta(since: string, until: string): Promise<TvMeta> {
  if (!validDay(since) || !validDay(until) || since > until || until > mruToday()) throw new Error('Invalid Meta date range.')
  const range = JSON.stringify({ since, until })
  const existing = pending.get(range)
  if (existing) return existing
  const request = load(since, until, range).finally(() => pending.delete(range))
  pending.set(range, request)
  return request
}
