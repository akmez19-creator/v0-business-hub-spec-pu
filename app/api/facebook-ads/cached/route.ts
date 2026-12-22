import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { extractConversions } from '@/lib/ads-conversions'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!

const FACEBOOK_API_VERSION = 'v21.0'
const FACEBOOK_GRAPH_URL = `https://graph.facebook.com/${FACEBOOK_API_VERSION}`
const CACHE_TTL_SECONDS = 15 * 60 // 15 minutes
const CAMPAIGN_FIELDS =
  'id,name,status,objective,created_time,lifetime_budget,daily_budget,budget_remaining,start_time,stop_time,adsets.limit(10){learning_stage_info},insights.date_preset(today){spend,actions}'
const CAMPAIGN_PAGE_SIZE = 50

type FbCampaignRow = {
  id: string
  name: string
  status: string
  objective?: string
  created_time?: string
  lifetime_budget?: string
  daily_budget?: string
  budget_remaining?: string
  start_time?: string
  stop_time?: string
  // Facebook's own record of the last change big enough to restart learning
  // (budget +/-20%, targeting, creative...). Seconds since epoch, per ad set.
  adsets?: { data?: Array<{ learning_stage_info?: { status?: string; last_sig_edit_ts?: number } }> }
  insights?: { data?: Array<{ spend?: string; actions?: Array<{ action_type: string; value: string }> }> }
}

/** Newest significant edit across a campaign's ad sets, as ISO, or null when Facebook reports none. */
export function lastSignificantEdit(campaign: Pick<FbCampaignRow, 'adsets'>): string | null {
  const ts = Math.max(0, ...(campaign.adsets?.data || []).map((s) => s.learning_stage_info?.last_sig_edit_ts || 0))
  return ts ? new Date(ts * 1000).toISOString() : null
}

/**
 * Shape one Facebook campaign into the row the dashboard consumes.
 *
 * This lives in one place on purpose: the first page of campaigns and the
 * pagination loop used to build this object separately, so a field added to
 * one copy silently went missing from the other.
 */
function toCachedCampaign(
  campaign: FbCampaignRow,
  ads: { id: string; postId: string | null }[],
  account: { id: string; name?: string },
) {
  const insights = campaign.insights?.data?.[0]
  const conv = extractConversions(insights?.actions)
  return {
    id: campaign.id,
    name: campaign.name,
    status: campaign.status,
    objective: campaign.objective,
    created_time: campaign.created_time,
    lifetime_budget: campaign.lifetime_budget || null,
    daily_budget: campaign.daily_budget || null,
    budget_remaining: campaign.budget_remaining || null,
    start_time: campaign.start_time || null,
    stop_time: campaign.stop_time || null,
    last_sig_edit: lastSignificantEdit(campaign),
    spend: insights?.spend || '0',
    // Conversion counts behind the cost-per-message metric
    messages: conv.messages,
    results: conv.results,
    resultKind: conv.resultKind,
    ads,
    accountId: account.id,
    accountName: account.name || account.id,
  }
}

type CachedAccount = { id: string; name?: string; tvPartial?: boolean }

// Store completeness on the existing account JSON, including accounts that
// had no previous campaigns to carry forward. A later cache hit must still
// disclose a partial refresh even though last_refresh has advanced.
function accountCoverage(accounts: CachedAccount[]) {
  const partialAccountIds = Array.isArray(accounts)
    ? accounts.filter(a => a?.tvPartial === true).map(a => a.id)
    : []
  return { partialAccounts: partialAccountIds.length > 0, partialAccountIds }
}

function incompletePage(response: Response, body: { data?: unknown; error?: unknown } | null) {
  return !response.ok || !!body?.error || !Array.isArray(body?.data)
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const forceRefresh = searchParams.get('forceRefresh') === 'true'
  const cacheKey = 'today_spend' // We primarily cache today's data
  
  const supabase = createClient(supabaseUrl, supabaseServiceKey)
  
  // Load any existing cache up front so we can fall back to it if Facebook fails
  const { data: cached } = await supabase
    .from('ads_cache')
    .select('*')
    .eq('cache_key', cacheKey)
    .single()
  
  // Helper to return cached (possibly stale) data with an optional error message
  const returnCache = (stale: boolean, errorMessage?: string) => {
    if (!cached) return null
    const lastRefresh = new Date(cached.last_refresh)
    const ageSeconds = (Date.now() - lastRefresh.getTime()) / 1000
    const remainingSeconds = Math.max(0, CACHE_TTL_SECONDS - ageSeconds)
    return NextResponse.json({
      accounts: cached.accounts,
      ...accountCoverage(cached.accounts),
      campaigns: cached.campaigns,
      accountSpends: cached.account_spends,
      lastRefresh: cached.last_refresh,
      nextRefreshIn: Math.round(remainingSeconds),
      fromCache: true,
      stale,
      ...(errorMessage ? { error: errorMessage } : {})
    })
  }
  
  try {
    // Return cached data if still valid
    if (!forceRefresh && cached) {
      const ageSeconds = (Date.now() - new Date(cached.last_refresh).getTime()) / 1000
      if (ageSeconds < CACHE_TTL_SECONDS) {
        return returnCache(false)!
      }
    }
    
    // Fetch fresh data from Facebook
    const accessToken = process.env.FACEBOOK_ACCESS_TOKEN
    
    if (!accessToken) {
      // Fall back to stale cache if available
      return returnCache(true, 'Facebook access token not configured') ??
        NextResponse.json({ error: 'Facebook access token not configured' }, { status: 500 })
    }
    
    // Fetch all accounts including billing info
    // balance = current amount owed (positive = you owe Facebook)
    // spend_cap = spending limit
    // amount_spent = total amount spent (lifetime)
    const accountsResponse = await fetch(
      `${FACEBOOK_GRAPH_URL}/me/adaccounts?fields=id,name,account_status,currency,balance,spend_cap,amount_spent&access_token=${accessToken}`
    )
    
    if (!accountsResponse.ok) {
      const error = await accountsResponse.json()
      const message = error.error?.message || 'Failed to fetch ad accounts'
      // Fall back to stale cache instead of crashing (e.g. expired token)
      const fallback = returnCache(true, message)
      if (fallback) return fallback
      throw new Error(message)
    }
    
    const accountsData = await accountsResponse.json()
    if (incompletePage(accountsResponse, accountsData)) throw new Error('Incomplete ad account list')
    const accounts: CachedAccount[] = accountsData.data
    
    // Fetch campaigns and spend for each account (today's data) - in parallel for speed
    const allCampaigns: unknown[] = []
    const accountSpends: Record<string, number> = {}
    // Accounts whose campaign list Facebook refused this pass. Their rows are
    // kept from the previous cache instead of being overwritten with nothing.
    const failedAccounts = new Set<string>()
    // Spend or ad-ID failures should warn without throwing away usable
    // campaign rows or changing how the classic dashboard calculates spend.
    const incompleteAccounts = new Set<string>()
    
    // Process all accounts in parallel
    await Promise.all(accounts.map(async (account: { id: string; name?: string }) => {
      try {
        // Get account-level spend AND campaigns with spend in one call using insights breakdown.
        // Also fetch all ads for the account so we can show each campaign's ad IDs.
        const [spendResponse, campaignsResponse, adsResponse] = await Promise.all([
          fetch(`${FACEBOOK_GRAPH_URL}/${account.id}/insights?fields=spend&date_preset=today&access_token=${accessToken}`),
          // `actions` carries today's conversion counts (messaging conversations
          // started, leads, purchases). It rides on the existing insights
          // expansion, so it adds no extra Facebook API call.
          // Pages of 50: with the nested ad sets + insights, 500 rows exceed
          // Facebook's response budget ("Please reduce the amount of data").
          fetch(`${FACEBOOK_GRAPH_URL}/${account.id}/campaigns?fields=${CAMPAIGN_FIELDS}&access_token=${accessToken}&limit=${CAMPAIGN_PAGE_SIZE}`),
          fetch(`${FACEBOOK_GRAPH_URL}/${account.id}/ads?fields=id,campaign_id,creative{effective_object_story_id}&access_token=${accessToken}&limit=500`)
        ])
        
        const spendData = await spendResponse.json()
        if (incompletePage(spendResponse, spendData)) incompleteAccounts.add(account.id)
        accountSpends[account.id] = parseFloat(spendData.data?.[0]?.spend || '0')
        
        // Build a map of campaign_id -> [{ id, postId }, ...] (with pagination).
        // postId is the creative's effective_object_story_id (pageId_postId),
        // which links directly to the boosted post: facebook.com/{postId}
        const adsByCampaign: Record<string, { id: string; postId: string | null }[]> = {}
        const collectAds = (ads: { id: string; campaign_id?: string; creative?: { effective_object_story_id?: string } }[]) => {
          for (const ad of ads) {
            if (!ad.campaign_id) continue
            if (!adsByCampaign[ad.campaign_id]) adsByCampaign[ad.campaign_id] = []
            adsByCampaign[ad.campaign_id].push({
              id: ad.id,
              postId: ad.creative?.effective_object_story_id || null
            })
          }
        }
        const adsData = await adsResponse.json()
        if (incompletePage(adsResponse, adsData)) incompleteAccounts.add(account.id)
        collectAds(adsData.data || [])
        let nextAdsUrl = adsData.paging?.next
        while (nextAdsUrl) {
          const r = await fetch(nextAdsUrl)
          const d = await r.json()
          if (incompletePage(r, d)) incompleteAccounts.add(account.id)
          collectAds(d.data || [])
          nextAdsUrl = d.paging?.next
        }
        
        const campaignsData = await campaignsResponse.json()
        if (incompletePage(campaignsResponse, campaignsData)) throw new Error('Incomplete campaign list')
        const accountCampaigns: unknown[] = []
        for (const campaign of (campaignsData.data || []) as FbCampaignRow[]) {
          accountCampaigns.push(toCachedCampaign(campaign, adsByCampaign[campaign.id] || [], account))
        }
        
        // Handle pagination if needed
        let nextUrl = campaignsData.paging?.next
        while (nextUrl) {
          const nextResponse = await fetch(nextUrl)
          const nextData = await nextResponse.json()
          if (incompletePage(nextResponse, nextData)) throw new Error('Incomplete campaign page')
          for (const campaign of (nextData.data || []) as FbCampaignRow[]) {
            accountCampaigns.push(toCachedCampaign(campaign, adsByCampaign[campaign.id] || [], account))
          }
          nextUrl = nextData.paging?.next
        }
        allCampaigns.push(...accountCampaigns)
      } catch (err) {
        console.error(`Failed to fetch data for account ${account.id}:`, err)
        failedAccounts.add(account.id)
      }
    }))

    // A refused account keeps its previous rows: an empty list would wipe the
    // wall for 15 minutes even though the campaigns are still running.
    if (failedAccounts.size > 0 && cached) {
      for (const row of (cached.campaigns || []) as Array<{ accountId?: string }>) {
        if (row.accountId && failedAccounts.has(row.accountId)) allCampaigns.push(row)
      }
      for (const id of failedAccounts) {
        if (accountSpends[id] === undefined && cached.account_spends?.[id] !== undefined) {
          accountSpends[id] = cached.account_spends[id]
        }
      }
    }
    
    // Sort campaigns by spend descending
    allCampaigns.sort((a: unknown, b: unknown) => {
      const aSpend = parseFloat((a as { spend: string }).spend || '0')
      const bSpend = parseFloat((b as { spend: string }).spend || '0')
      return bSpend - aSpend
    })
    
    const snapshotAccounts = accounts.map(account =>
      failedAccounts.has(account.id) || incompleteAccounts.has(account.id) ? { ...account, tvPartial: true } : account
    )
    const now = new Date().toISOString()
    
    // Phone navigation never writes to the shared cache.
    if (!(await phoneContext())) await supabase
      .from('ads_cache')
      .upsert({
        cache_key: cacheKey,
        accounts: snapshotAccounts,
        campaigns: allCampaigns,
        account_spends: accountSpends,
        last_refresh: now,
        updated_at: now
      }, { onConflict: 'cache_key' })
    
    return NextResponse.json({
      accounts: snapshotAccounts,
      ...accountCoverage(snapshotAccounts),
      campaigns: allCampaigns,
      accountSpends,
      lastRefresh: now,
      nextRefreshIn: CACHE_TTL_SECONDS,
      fromCache: false
    })
    
  } catch (error) {
    console.error('Cached Facebook API Error:', error)
    const message = error instanceof Error ? error.message : 'Failed to fetch ads data'
    // Fall back to stale cache if we have any, otherwise return the error
    const fallback = returnCache(true, message)
    if (fallback) return fallback
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
