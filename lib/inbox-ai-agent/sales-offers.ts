import 'server-only'
import { fbGet } from '@/lib/facebook/graph'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { checkedPrice } from './checked-price'
import { linkedItem } from './held-review-store'
import { createAdminClient } from '@/lib/supabase/server'
import { activeSalesAd, matchesSalesAd, salesAdIsSource, salesPriceIssue, type MetaSaleAd, type SalesScope } from './sales-policy'

const GRAPH = 'https://graph.facebook.com/v23.0'
const AD_FIELDS = 'id,name,effective_status,creative{effective_object_story_id,object_story_spec{page_id}},adset{effective_status,start_time,end_time,adset_schedule},campaign{name,effective_status,start_time,stop_time}'
const PAGE_SIZE = 25
const FRESH_MS = 90_000

type Page<T> = { data?: T[]; paging?: { next?: string; cursors?: { after?: string } } }
type Account = { id: string; account_status: number; timezone_name?: string; ads?: Page<MetaSaleAd> }
type Snapshot = { ads: MetaSaleAd[]; complete: boolean }

async function readSnapshot(): Promise<Snapshot> {
  const token = process.env.FACEBOOK_ACCESS_TOKEN
  if (!token) return { ads: [], complete: false }
  const get = <T>(path: string, query: Record<string, string>) => fbGet<T>(`${GRAPH}/${path}?${new URLSearchParams({ ...query, access_token: token })}`, { cacheTtl: 0, timeoutMs: 6_000 })
  const snapshot: Snapshot = { ads: [], complete: true }
  const active = '["ACTIVE"]'
  const accounts = await get<Page<Account>>('me/adaccounts', { fields: `id,account_status,timezone_name,ads.limit(${PAGE_SIZE}).effective_status(${active}){${AD_FIELDS}}`, limit: '50' })
  if (!accounts.data || accounts.paging?.next) snapshot.complete = false
  // Meta account_status: 1 active, 3 unsettled, 8 pending settlement, 9 in grace period - ads still
  // deliver in all four (29 Nov: MBM and DBM were 9 with an unpaid balance and vanished from the
  // snapshot). Only disabled (2) and closed (100/101) accounts run nothing.
  const DELIVERING = new Set([1, 3, 8, 9])
  await Promise.all((accounts.data ?? []).filter((account) => DELIVERING.has(account.account_status) && /^act_\d+$/.test(account.id)).map(async (account) => {
    let page = account.ads
    for (let n = 0; page && n < 4; n++) {
      snapshot.ads.push(...(page.data ?? []).map((ad) => ({ ...ad, accountTimezone: account.timezone_name })))
      if (!page.paging?.next) return
      const after = page.paging.cursors?.after
      if (!after || n === 3) break
      try {
        page = await get<Page<MetaSaleAd>>(`${account.id}/ads`, { fields: AD_FIELDS, effective_status: active, limit: '100', after })
      } catch {
        break
      }
    }
    if (page?.paging?.next) snapshot.complete = false
  }))
  return snapshot
}

let cached: { snapshot: Snapshot; expiresAt: number } | undefined
let loading: Promise<Snapshot> | undefined

function liveAds() {
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.snapshot)
  loading ??= readSnapshot().catch((): Snapshot => ({ ads: [], complete: false })).then((snapshot) => {
    cached = { snapshot, expiresAt: Date.now() + (snapshot.complete ? FRESH_MS : 30_000) }
    return snapshot
  }).finally(() => { loading = undefined })
  return loading
}

export async function verifySalesOffer(pageId: string, scope: Extract<SalesScope, { kind: 'offer' }>): Promise<string | null> {
  // An unchanged amount alone is insufficient when a free unit was advertised.
  // Require the original ad and the same offer, even if another ad is active.
  if (scope.verifiedPriceReply) {
    if (!scope.requiredAdId) return 'The original offer needs an exact ad link.'
    const client = await connectInboxDatabase()
    try {
      const item = await linkedItem(client, scope.requiredAdId, pageId, scope.productId, scope.productName)
      const quote = item && checkedPrice(item)
      return quote && quote.reply === scope.verifiedPriceReply && quote.qty === scope.qty && quote.amount === scope.amount
        ? null : 'The advertised offer has changed or is no longer verified.'
    } finally { await client.end().catch(() => {}) }
  }
  const db = createAdminClient()
  const [{ data: product, error }, { data: mapped, error: mappingError }] = await Promise.all([
    db.from('products').select('id,name,price,bundle_prices,is_b1g1,has_variants').eq('id', scope.productId).eq('is_active', true).maybeSingle(),
    // 'strong' is a saved, reviewed link too: all of Ice Cube Mold's running ads were 'strong'
    // ("MBM - Ice Cube Mold - Set of 3" vs catalogue "Ice Cube Mold"), so 160 turns held on 25 Nov.
    db.from('page_post_ads').select('ad_id,ad_name,post_id').eq('page_id', pageId).eq('product_id', scope.productId).in('match_confidence', ['exact', 'strong']),
  ])
  if (error || !product || product.name !== scope.productName) return 'The exact product is no longer verifiable in the catalogue.'
  const priceIssue = salesPriceIssue(product, scope.qty, scope.amount)
  if (priceIssue) return priceIssue
  const labels = new Set(scope.labels)
  // THE CLICK IS THE EVIDENCE (owner, 25 + 29 Nov: "the ad is already linked, the AI already has a lead
  // of interest"). A customer who came in from an ad linked to this exact product was shown this
  // product by us; whether that campaign is still on at this minute changes nothing about what they
  // asked. Sunday 29 Nov: 1,171 MBM campaigns paused + both ad accounts in grace period -> 274 turns
  // held, customers answering "Beau bassin" to our own question left waiting. The live Meta check
  // below stays for enquiries that name a product without a click or post behind them.
  const linked = (mapped ?? []).some((row) => (scope.requiredAdId && row.ad_id === scope.requiredAdId) || (scope.requiredPostId && row.post_id === scope.requiredPostId))
  if (linked) return null
  const { ads, complete } = await liveAds()
  const live = new Map(ads.map((ad) => [ad.id, ad]))
  const ids = new Set((mapped ?? []).filter((row) => {
    const ad = live.get(row.ad_id)
    return ad && ad.name === row.ad_name && ad.creative?.effective_object_story_id === row.post_id
  }).map((row) => row.ad_id as string))
  const now = Date.now()
  if (ads.some((ad) => salesAdIsSource(ad, scope) && activeSalesAd(ad, pageId, now) && matchesSalesAd(ad, labels, ids))) return null
  // The click already proves which product the lead wants; the clicked ad being rotated out does not
  // end the promotion. Bath Mat, 25 Nov: the lead came from "MBM - Bath Mat - 2" (paused since) while
  // "MBM - Bath Mat - 6" ran the same product on the same page - the offer is verified as on today.
  if (ads.some((ad) => activeSalesAd(ad, pageId, now) && matchesSalesAd(ad, labels, ids))) return null
  if (!complete || mappingError) return 'Meta ad status or the product link could not be verified. Check Ads Manager.'
  if (scope.requiredAdId) return 'The clicked ad is not verified as on for this product today.'
  if (scope.requiredPostId) return 'No ad for this post is verified as on today for this product.'
  return 'No ad is verified as on today for this exact product on this page.'
}
