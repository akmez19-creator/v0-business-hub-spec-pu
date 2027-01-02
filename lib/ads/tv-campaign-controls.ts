import { mruToday } from './tv-period'

// The history query can serve an old Graph response, even on a manual refresh.
// Keep its insights but take control values only from the complete Today feed,
// before the Today display filter hides paused campaigns without spend.
type Campaign = {
  id: string
  accountId?: string
  accountName?: string
  name: string
  status: string
  lifetime_budget?: string | null
  daily_budget?: string | null
  budget_remaining?: string | null
  stop_time?: string | null
  last_sig_edit?: string | null
  ads?: { id: string; postId: string | null }[]
  adIds?: string[]
}
type Feed = {
  accounts: { id: string; tvPartial?: boolean }[]
  campaigns: Campaign[]
  lastRefresh: string
  fromCache?: boolean
  stale?: boolean
  error?: unknown
  partialAccounts?: boolean
  partialAccountIds?: string[]
}

export const TV_REFRESH_SECONDS = 15 * 60

export function campaignSnapshot(feed: Feed, requestedAt: number) {
  const accounts = new Set(feed.accounts.map(a => a.id))
  const partial = new Set(feed.partialAccountIds ?? [])
  for (const a of feed.accounts) if (a.tvPartial) partial.add(a.id)
  const byId = new Map<string, Campaign | null>()
  for (const c of feed.campaigns) {
    if (!c.id || !c.accountId || !accounts.has(c.accountId)) continue
    // The write endpoints use campaign ID. Never resolve an ambiguous ID by name or list position.
    byId.set(c.id, byId.has(c.id) ? null : c)
  }
  return {
    accounts, partial, byId,
    at: Date.parse(feed.lastRefresh),
    requestedAt: feed.fromCache ? 0 : requestedAt,
    stale: !!(feed.stale || feed.error || (feed.partialAccounts && !partial.size)),
  }
}
export type CampaignSnapshot = ReturnType<typeof campaignSnapshot>

export function snapshotCurrent(snapshot: CampaignSnapshot | null, now = Date.now()) {
  return !!snapshot && !snapshot.stale && Number.isFinite(snapshot.at)
    && now - snapshot.at < TV_REFRESH_SECONDS * 1000
    && mruToday(new Date(snapshot.at)) === mruToday(new Date(now))
}

export function campaignWarning(snapshot: CampaignSnapshot | null, accountIds: string[], now = Date.now()) {
  if (!snapshot || !snapshotCurrent(snapshot, now)) return 'Refresh to check current campaign settings before editing.'
  if (accountIds.some(id => !snapshot.accounts.has(id) || snapshot.partial.has(id))) {
    return 'Some campaigns could not refresh. Check Meta before editing.'
  }
  return ''
}

export function withCampaignControls<T extends Campaign>(row: T, snapshot: CampaignSnapshot | null) {
  const current = snapshot?.byId.get(row.id)
  if (!current || current.accountId !== row.accountId) {
    return { ...row, status: 'Unavailable', controlsUnavailable: true,
      lifetime_budget: null, daily_budget: null, budget_remaining: null, stop_time: null, last_sig_edit: null }
  }
  return {
    ...row,
    name: current.name, accountName: current.accountName ?? row.accountName, status: current.status,
    lifetime_budget: current.lifetime_budget, daily_budget: current.daily_budget,
    budget_remaining: current.budget_remaining, stop_time: current.stop_time, last_sig_edit: current.last_sig_edit,
    ads: row.ads?.length ? row.ads : current.ads?.length ? current.ads : current.adIds?.map(id => ({ id, postId: null })),
    controlsUnavailable: current.status !== 'ACTIVE' && current.status !== 'PAUSED',
  }
}
