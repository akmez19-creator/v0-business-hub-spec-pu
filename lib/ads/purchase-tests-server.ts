import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { PURCHASE_GOAL, TEST_ACCOUNTS, purchaseCount, nextMauritiusDay, costPerBookedClient, testBudget, type Candidate, type Eligibility, type PurchaseTest, type ReconciliationRow } from './purchase-tests'
import { mruToday } from './tv-period'

type Edge<T> = { data?: T[]; paging?: { next?: string } }
type Creative = { id: string; effective_object_story_id?: string; call_to_action_type?: string; degrees_of_freedom_spec?: { creative_features_spec?: Record<string, { enroll_status: string }> } }
type Ad = { id: string; status: string; creative?: Creative }
type AdSet = { id: string; status: string; effective_status: string; optimization_goal: string; destination_type: string; billing_event: string; targeting: Record<string, unknown>; promoted_object: Record<string, unknown>; attribution_spec?: unknown; adset_schedule?: unknown; pacing_type?: string[]; ads?: Edge<Ad> }
type Source = { id: string; name: string; status: string; effective_status: string; account_id: string; objective: string; special_ad_categories?: string[]; lifetime_budget?: string; bid_strategy?: string; adsets?: Edge<AdSet> }
type Saved = PurchaseTest & { plan: { source: Source; set: AdSet; twinCreatives?: Record<string, string> } }
const FIELDS = 'id,name,status,effective_status,account_id,objective,special_ad_categories,lifetime_budget,bid_strategy,adsets.limit(100){id,status,effective_status,optimization_goal,destination_type,billing_event,targeting,promoted_object,attribution_spec,adset_schedule,pacing_type,ads.limit(100){id,status,creative{id,effective_object_story_id,call_to_action_type,degrees_of_freedom_spec}}}'
const PUBLIC_FIELDS = 'id,source_campaign_id,source_name,account_id,status,budget_minor,days,currency,campaign_id,adset_id,ad_ids,signal_evidence,created_at,launched_at,end_at,error'
const db = () => createAdminClient()
class MetaRequestError extends Error {
  constructor(message: string, readonly code?: number) { super(message) }
}

async function graph<T>(path: string, params: Record<string, unknown> = {}, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const token = process.env.FACEBOOK_ACCESS_TOKEN
  if (!token) throw new Error('Facebook access is not configured.')
  const values = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined) values.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
  const url = new URL(`https://graph.facebook.com/v21.0/${path}`)
  if (method === 'GET') url.search = values.toString()
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: method === 'POST' ? values : undefined, cache: 'no-store', signal: AbortSignal.timeout(25000) })
  const data = await res.json()
  if (!res.ok || data.error) throw new MetaRequestError(data.error?.error_user_msg || data.error?.message || `Meta request failed (${res.status}).`, data.error?.code)
  if (Array.isArray(params.execution_options) && params.execution_options.includes('validate_only') && data.success !== true)
    throw new Error('Meta did not explicitly confirm this validation. Nothing can be activated.')
  return data as T
}
function activeSet(source: Source) { return source.adsets?.data?.filter(s => s.effective_status === 'ACTIVE') || [] }
function sourceBlocker(source: Source): string | null {
  if (!TEST_ACCOUNTS[source.account_id]) return 'This ad account is not configured for the TV wall.'
  if (source.effective_status !== 'ACTIVE') return 'The baseline must still be active.'
  if (source.adsets?.paging?.next) return 'The ad-set list is incomplete. Nothing will be copied.'
  const sets = activeSet(source)
  if (sets.length !== 1) return 'A controlled test currently requires exactly one active ad set.'
  const set = sets[0]
  if (set.optimization_goal !== 'CONVERSATIONS') return 'Only conversation-optimized baselines are supported.'
  if (!/MESSENGER|WHATSAPP|INSTAGRAM_DIRECT/.test(set.destination_type || '')) return 'This is not a messaging campaign.'
  if (!set.promoted_object?.page_id) return 'The messaging Page is missing.'
  if (!set.promoted_object?.whatsapp_phone_number) return 'The original has no WhatsApp number; Meta only optimises for purchases on WhatsApp here.'
  if (set.ads?.paging?.next) return 'The source ad list is incomplete.'
  const ads = set.ads?.data?.filter(a => a.status === 'ACTIVE') || []
  if (!ads.length || ads.length > 10 || ads.some(a => !a.creative?.id)) return 'Requires 1–10 active ads with reusable creatives.'
  if (ads.some(a => !a.creative?.effective_object_story_id)) return 'An original ad is not a Page post; the twin cannot rebuild its creative for WhatsApp.'
  if (source.special_ad_categories?.length) return 'Special-category campaigns need a separate reviewed setup.'
  if (source.bid_strategy && source.bid_strategy !== 'LOWEST_COST_WITHOUT_CAP') return 'A bid-constrained campaign needs a separate reviewed setup.'
  if (set.billing_event !== 'IMPRESSIONS') return 'Only impression-billed messaging campaigns are supported.'
  if (source.objective !== 'OUTCOME_ENGAGEMENT' && source.objective !== 'OUTCOME_SALES') return 'Unsupported campaign objective.'
  return null
}
async function sourceById(id: string) {
  if (!/^\d+$/.test(id)) throw new Error('Invalid campaign ID.')
  const source = await graph<Source>(id, { fields: FIELDS })
  if (!TEST_ACCOUNTS[source.account_id]) throw new Error('Campaign belongs to an unconfigured ad account.')
  return source
}
let sourcesCache: { at: number; sources: Source[] } | null = null
async function activeSources() {
  if (sourcesCache && Date.now() - sourcesCache.at < 120000) return sourcesCache.sources
  const sources: Source[] = []
  for (const account of Object.keys(TEST_ACCOUNTS)) {
    let after: string | undefined
    do {
      const page = await graph<Edge<Source> & { paging?: { next?: string; cursors?: { after?: string } } }>(`act_${account}/campaigns`, { fields: FIELDS, effective_status: ['ACTIVE'], limit: 100, after })
      sources.push(...(page.data || []))
      after = page.paging?.next ? page.paging.cursors?.after : undefined
      if (page.paging?.next && !after) throw new Error('Meta returned an incomplete campaign list.')
      if (sources.length > 500) throw new Error('Too many campaigns for one safe eligibility scan.')
    } while (after)
  }
  sourcesCache = { at: Date.now(), sources }
  return sources
}
export async function reconciliation(since: string | null, until: string | null, mapping: Record<string, string[]>) {
  const result = await db().rpc('ads_purchase_reconciliation', { p_since: since, p_until: until, p_campaign_ads: mapping })
  if (result.error) throw new Error(`Order reconciliation unavailable: ${result.error.message}`)
  return (result.data || []) as ReconciliationRow[]
}
export async function testReport(since: string | null, until: string | null) {
  const [sources, testsResult] = await Promise.all([activeSources(), db().from('ads_purchase_tests').select(PUBLIC_FIELDS).order('created_at', { ascending: false })])
  if (testsResult.error) throw new Error(testsResult.error.message)
  const tests = (testsResult.data || []) as PurchaseTest[]
  const testIds = new Set(tests.map(t => t.campaign_id))
  const candidates: Candidate[] = sources.filter(s => !testIds.has(s.id)).map(s => ({
    id: s.id, name: s.name, account: TEST_ACCOUNTS[s.account_id],
    adIds: (s.adsets?.data || []).flatMap(set => (set.ads?.data || []).map(a => a.id)),
    destination: activeSet(s).map(set => set.destination_type).join(', '),
    goal: activeSet(s).map(set => set.optimization_goal).join(', '), blocker: sourceBlocker(s),
  }))
  const mapping: Record<string, string[]> = Object.fromEntries(candidates.map(c => [c.id, c.adIds]))
  for (const t of tests) if (t.campaign_id) mapping[t.campaign_id] = t.ad_ids
  const rows = await reconciliation(since, until, mapping)
  return { since, until, candidates, tests, rows }
}
/**
 * Probed live on act_2596965990491515 (16 Oct 2026, validate_only): Meta accepts
 * MESSAGING_PURCHASE_CONVERSION only with destination_type WHATSAPP. The combined
 * Messenger + Instagram + WhatsApp destination, Messenger alone and Instagram alone
 * are refused (subcode 2490408), and the account owns no pixel for OFFSITE_CONVERSIONS.
 * The twin therefore always sends people to WhatsApp.
 */
export const TWIN_DESTINATION = 'WHATSAPP'
function twinPromotedObject(set: AdSet) {
  return { page_id: set.promoted_object.page_id, whatsapp_phone_number: set.promoted_object.whatsapp_phone_number }
}
function setBody(set: AdSet, campaignId: string, name: string, days: number) {
  const start = Date.now() + 5 * 60000
  return {
    name, campaign_id: campaignId, status: 'PAUSED', optimization_goal: PURCHASE_GOAL,
    billing_event: set.billing_event, targeting: set.targeting, promoted_object: twinPromotedObject(set),
    // The original's 7-day click window is refused on this goal (subcode 1885423: only 1 day);
    // Meta's default attribution for the purchase goal applies.
    destination_type: TWIN_DESTINATION,
    start_time: new Date(start).toISOString(), end_time: new Date(start + days * 86400000).toISOString(),
    adset_schedule: set.adset_schedule,
    pacing_type: set.pacing_type || (set.adset_schedule ? ['day_parting'] : undefined),
  }
}
export async function checkCandidate(id: string, requestedBudget?: number, requestedDays = 7): Promise<Eligibility> {
  const source = await sourceById(id)
  const reason = sourceBlocker(source)
  const set = activeSet(source)[0]
  const account = await graph<{ currency: string; timezone_offset_hours_utc: number }>(`act_${source.account_id}`, { fields: 'currency,timezone_offset_hours_utc' })
  if (account.currency !== 'USD' || Number(account.timezone_offset_hours_utc) !== 4)
    throw new Error('This test requires a USD ad account on Mauritius time so budget units and comparison dates remain aligned.')
  const minimums = await graph<Edge<{ currency: string; min_daily_budget_low_freq?: number }>>(`act_${source.account_id}/minimum_budgets`)
  const suggestedDailyMinor = minimums.data?.find(m => m.currency === account.currency)?.min_daily_budget_low_freq || 0
  if (!suggestedDailyMinor) throw new Error('Meta did not return a budget guideline. No default spend is invented.')
  const base = { destination: set?.destination_type || '', currency: account.currency, suggestedDailyMinor, goal: PURCHASE_GOAL }
  if (reason) return { ...base, compatible: false, canPrepare: false, reason }
  try {
    // A nested campaign_spec validates a NEW Sales campaign. Validating under
    // the original Engagement campaign tests the wrong objective.
    const proposed = setBody(set, '', 'Purchase test validation only', requestedDays)
    const { campaign_id: _unused, ...adset } = proposed
    await graph(`act_${source.account_id}/adsets`, {
      ...adset,
      campaign_spec: {
        name: 'Purchase test validation only', objective: 'OUTCOME_SALES', status: 'PAUSED',
        special_ad_categories: source.special_ad_categories || [], buying_type: 'AUCTION',
        lifetime_budget: requestedBudget ?? suggestedDailyMinor * requestedDays,
        bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      },
      execution_options: ['validate_only'],
    }, 'POST')
    return { ...base, compatible: true, canPrepare: true, reason: null }
  } catch (error) {
    if (error instanceof MetaRequestError && error.code === 2) {
      try {
        await graph(`act_${source.account_id}/campaigns`, {
          name: 'Purchase test validation only', objective: 'OUTCOME_SALES', status: 'PAUSED',
          special_ad_categories: source.special_ad_categories || [], buying_type: 'AUCTION',
          lifetime_budget: requestedBudget ?? suggestedDailyMinor * requestedDays,
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP', execution_options: ['validate_only'],
        }, 'POST')
        return { ...base, compatible: false, canPrepare: true, reason: 'Meta could validate the Sales campaign shell, but not the nested purchase-goal preview. You can explicitly create a PAUSED draft for the final check. If its goal, destination, budget or ads are rejected, it stays paused and cannot start.' }
      } catch (fallbackError) {
        return { ...base, compatible: false, canPrepare: false, reason: fallbackError instanceof Error ? fallbackError.message : 'Meta validation unavailable.' }
      }
    }
    return { ...base, compatible: false, canPrepare: false, reason: error instanceof Error ? error.message : 'Meta validation failed.' }
  }
}
async function save(id: string, values: Record<string, unknown>) {
  const { error } = await db().from('ads_purchase_tests').update({ ...values, updated_at: new Date().toISOString() }).eq('id', id)
  if (error) throw new Error(`Could not save test state: ${error.message}`)
}
const TWIN_DAYS = 7
/** The purchase signal is our own ledger: orders booked on the exact ad IDs of the source over the last 14 days. */
async function internalSignal(source: Source) {
  const adIds = (source.adsets?.data || []).flatMap(set => (set.ads?.data || []).map(a => a.id))
  const until = mruToday()
  const since = mruToday(new Date(Date.now() - 14 * 86400000))
  const row = (await reconciliation(since, until, { [source.id]: adIds })).find(r => r.key === source.id)
  return `internal:exact-ad-id ledger ${since}..${until} · ${row?.booked_clients || 0} booked clients · ${row?.booked_rows || 0} rows · Rs ${Math.round(row?.booked_value || 0)} · ads ${adIds.join(',')}`
}
/** One click: Meta check, guideline budget x 7 days, internal signal, paused twin, read-back, start. */
export async function createTwin(campaignId: string, userId: string) {
  const prior = await db().from('ads_purchase_tests').select('id,status').eq('source_campaign_id', campaignId).maybeSingle()
  if (prior.error) throw new Error(prior.error.message)
  if (prior.data) {
    if (prior.data.status === 'ready') return startTest(prior.data.id)
    if (prior.data.status === 'failed') {
      // A twin whose tree is already complete and PAUSED (e.g. the start itself failed) is
      // started as is; one with a missing ad set or ads is completed in place first.
      const complete = await verifyTree(await loadTest(prior.data.id), 'PAUSED').then(() => true, () => false)
      const repaired = complete ? 'Twin already complete and paused.' : await finishTwinTree(prior.data.id)
      if (complete) await save(prior.data.id, { status: 'ready', error: null })
      const started = await startTest(prior.data.id)
      return { ...started, testId: prior.data.id, message: `${repaired} ${started.message}` }
    }
    return { message: 'This campaign already has a purchase twin; nothing new was created.', testId: prior.data.id }
  }
  const eligibility = await checkCandidate(campaignId, undefined, TWIN_DAYS)
  if (!eligibility.canPrepare) throw new Error(eligibility.reason || 'Meta did not validate a purchase twin for this campaign.')
  const prepared = await prepareTest({ campaignId, budgetMinor: eligibility.suggestedDailyMinor * TWIN_DAYS, days: TWIN_DAYS }, userId)
  if (!prepared.testId) throw new Error(prepared.message)
  const started = await startTest(prepared.testId)
  return { ...started, testId: prepared.testId, message: `Purchase twin created, verified and started: USD ${(eligibility.suggestedDailyMinor * TWIN_DAYS / 100).toFixed(2)} total over ${TWIN_DAYS} days. The original is unchanged. Comparison starts tomorrow (Mauritius day).` }
}
export async function prepareTest(input: { campaignId: string; budgetMinor: number; days: number; signalEvidence?: string }, userId: string) {
  const { budget, days } = testBudget(input.budgetMinor, input.days)
  const prior = await db().from('ads_purchase_tests').select('id,status').eq('source_campaign_id', input.campaignId).maybeSingle()
  if (prior.error) throw new Error(prior.error.message)
  if (prior.data) return { message: 'A test already exists; no new campaign was created.', testId: prior.data.id }
  const eligibility = await checkCandidate(input.campaignId, budget, days)
  if (!eligibility.canPrepare) throw new Error(eligibility.reason || 'Meta did not validate preparation of a paused Sales test.')
  const source = await sourceById(input.campaignId)
  const blocker = sourceBlocker(source)
  if (blocker) throw new Error(blocker)
  const set = activeSet(source)[0]
  const evidence = input.signalEvidence?.trim() || await internalSignal(source)
  const created = await db().from('ads_purchase_tests').insert({ source_campaign_id: source.id, source_name: source.name, account_id: source.account_id, budget_minor: budget, days, currency: 'USD', signal_evidence: evidence, created_by: userId, plan: { source, set } }).select('id').single()
  if (created.error) {
    if (created.error.code === '23505') return { message: 'Another request already reserved this campaign. Refresh to see its test.' }
    throw new Error(created.error.message)
  }
  const id = created.data.id as string
  let newId: string | undefined
  try {
    const name = `${source.name.slice(0, 130)} · Purchase test ${id.slice(0, 8)}`
    const campaign = await graph<{ id: string }>(`act_${source.account_id}/campaigns`, {
      name, objective: 'OUTCOME_SALES', status: 'PAUSED', special_ad_categories: source.special_ad_categories || [],
      lifetime_budget: budget, bid_strategy: 'LOWEST_COST_WITHOUT_CAP', buying_type: 'AUCTION',
    }, 'POST')
    if (!campaign.id || campaign.id === source.id) throw new Error('Meta returned no distinct test campaign ID. Manual review required; do not retry creation.')
    newId = campaign.id
    await save(id, { campaign_id: newId })
    await buildTwinTree(id, source.account_id, set, newId, name, days)
    return { message: 'Purchase test created and read back PAUSED. No spending started. Review it, then press Start delivery.', testId: id }
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Creation failed.'
    await save(id, { status: 'failed', error: `${detail} ${newId ? `New campaign ${newId} was created paused.` : 'Creation response may be incomplete; inspect Meta before any manual retry.'}` })
    throw error
  }
}
/**
 * The original creative carries three messaging call-to-actions (Messenger, WhatsApp,
 * Instagram). Meta refuses that creative inside a WhatsApp-only ad set ("destination
 * type must be consistent with app destination in call to action"). The twin ad gets a
 * creative of its own: the SAME Page post, a WhatsApp call-to-action, and the original's
 * creative-enhancement choices. `standard_enhancements` is dropped because Meta now
 * rejects that key (subcode 3858504); the individual features carry the same opt-ins.
 * Probed live 16 Oct 2026: creative accepted, ad validate_only OK, read-back shows the
 * same post with call_to_action_type WHATSAPP_MESSAGE.
 */
function twinCreativeBody(sourceAd: Ad, name: string) {
  const features = { ...(sourceAd.creative?.degrees_of_freedom_spec?.creative_features_spec || {}) }
  delete features.standard_enhancements
  return {
    name: `${name} · WhatsApp`,
    object_story_id: sourceAd.creative!.effective_object_story_id,
    call_to_action: { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } },
    ...(Object.keys(features).length ? { degrees_of_freedom_spec: { creative_features_spec: features } } : {}),
  }
}
async function createTwinCreative(accountId: string, sourceAd: Ad, name: string) {
  const created = await graph<{ id: string }>(`act_${accountId}/adcreatives`, twinCreativeBody(sourceAd, name), 'POST')
  if (!created.id) throw new Error('Meta returned no creative ID. The new campaign remains paused.')
  const back = await graph<Creative>(created.id, { fields: 'id,effective_object_story_id,call_to_action_type' })
  if (back.effective_object_story_id !== sourceAd.creative!.effective_object_story_id || back.call_to_action_type !== 'WHATSAPP_MESSAGE')
    throw new Error(`Twin creative ${created.id} did not read back as the original post with a WhatsApp call-to-action.`)
  return created.id
}
/** True when an ad set already inside the twin campaign is exactly the paused WhatsApp purchase ad set we would create. */
function isTwinSet(set: AdSet, plan: AdSet) {
  return set.status === 'PAUSED' && set.optimization_goal === PURCHASE_GOAL && set.destination_type === TWIN_DESTINATION
    && set.promoted_object?.page_id === plan.promoted_object?.page_id && set.promoted_object?.whatsapp_phone_number === plan.promoted_object?.whatsapp_phone_number
}
/**
 * Ad set (created, or an already-correct one reused), one WhatsApp creative + one ad per
 * active original ad, then a full read-back. Everything stays PAUSED.
 */
async function buildTwinTree(id: string, accountId: string, set: AdSet, campaignId: string, name: string, days: number, existingSet?: AdSet) {
  let adsetId = existingSet?.id
  if (!adsetId) {
    await graph(`act_${accountId}/adsets`, { ...setBody(set, campaignId, name, days), execution_options: ['validate_only'] }, 'POST')
    const adset = await graph<{ id: string }>(`act_${accountId}/adsets`, setBody(set, campaignId, name, days), 'POST')
    if (!adset.id) throw new Error('Meta returned no ad-set ID. The new campaign remains paused.')
    adsetId = adset.id
  }
  await save(id, { adset_id: adsetId })
  const adIds: string[] = []
  const twinCreatives: Record<string, string> = {}
  for (const sourceAd of (set.ads?.data || []).filter(a => a.status === 'ACTIVE')) {
    const creativeId = await createTwinCreative(accountId, sourceAd, name)
    twinCreatives[sourceAd.creative!.id] = creativeId
    const adBody = { name, adset_id: adsetId, creative: { creative_id: creativeId }, status: 'PAUSED' }
    await graph(`act_${accountId}/ads`, { ...adBody, execution_options: ['validate_only'] }, 'POST')
    const ad = await graph<{ id: string }>(`act_${accountId}/ads`, adBody, 'POST')
    if (!ad.id) throw new Error('Meta returned no ad ID. The new campaign remains paused.')
    adIds.push(ad.id)
    await save(id, { ad_ids: adIds, plan: { ...(await loadTest(id)).plan, twinCreatives } })
  }
  await verifyTree(await loadTest(id), 'PAUSED')
  await save(id, { status: 'ready', error: null })
  sourcesCache = null
}
/**
 * A twin that failed AFTER its paused campaign existed (e.g. Meta refused the first
 * ad-set shape) is completed inside that same campaign. No second campaign is created.
 */
async function finishTwinTree(id: string) {
  const test = await loadTest(id)
  if (!test.campaign_id || test.campaign_id === test.source_campaign_id) throw new Error('The failed twin has no campaign of its own; nothing to repair. Inspect Meta before retrying.')
  const actual = await graph<Source>(test.campaign_id, { fields: FIELDS })
  if (actual.account_id !== test.account_id || actual.status !== 'PAUSED' || actual.objective !== 'OUTCOME_SALES' || Number(actual.lifetime_budget) !== test.budget_minor)
    throw new Error('The failed twin campaign no longer matches its approved budget, objective or paused status. Repair refused.')
  const source = await sourceById(test.source_campaign_id)
  const blocker = sourceBlocker(source)
  if (blocker) throw new Error(blocker)
  const set = activeSet(source)[0]
  const held = actual.adsets?.data || []
  if (held.length > 1 || actual.adsets?.paging?.next) throw new Error('The failed twin campaign holds several ad sets. Inspect it in Meta before retrying.')
  const existingSet = held[0]
  if (existingSet && !isTwinSet(existingSet, set)) throw new Error(`Ad set ${existingSet.id} in the twin campaign is not the paused WhatsApp purchase ad set. Inspect it in Meta before retrying.`)
  if (existingSet && ((existingSet.ads?.data || []).length || existingSet.ads?.paging?.next)) throw new Error(`Ad set ${existingSet.id} already holds ads. Inspect it in Meta before retrying.`)
  await save(id, { status: 'preparing', error: null, plan: { source, set } })
  try {
    await buildTwinTree(id, test.account_id, set, test.campaign_id, actual.name, test.days, existingSet)
    return `Twin ${test.campaign_id} completed inside its existing paused campaign (WhatsApp purchase goal).`
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Repair failed.'
    await save(id, { status: 'failed', error: `${detail} Campaign ${test.campaign_id} remains paused.` })
    throw error
  }
}
async function loadTest(id: string) {
  const result = await db().from('ads_purchase_tests').select(`${PUBLIC_FIELDS},plan`).eq('id', id).single()
  if (result.error || !result.data) throw new Error('Purchase test not found.')
  const test = result.data as Saved
  if (!TEST_ACCOUNTS[test.account_id]) throw new Error('Unconfigured test account.')
  return test
}
async function verifyTree(test: Saved, status: 'ACTIVE' | 'PAUSED') {
  if (!test.campaign_id || test.campaign_id === test.source_campaign_id || !test.adset_id || !test.ad_ids.length) throw new Error('Test is incomplete; activation refused.')
  const actual = await graph<Source>(test.campaign_id, { fields: FIELDS })
  const sets = actual.adsets?.data || []
  if (actual.account_id !== test.account_id || actual.status !== status || Number(actual.lifetime_budget) !== test.budget_minor || actual.objective !== 'OUTCOME_SALES' || sets.length !== 1 || actual.adsets?.paging?.next)
    throw new Error('Test campaign read-back does not match the approved budget, account, objective or status.')
  const set = sets[0]
  if (set.id !== test.adset_id || set.status !== status || set.optimization_goal !== PURCHASE_GOAL || set.destination_type !== TWIN_DESTINATION || set.promoted_object?.page_id !== test.plan.set.promoted_object?.page_id || set.promoted_object?.whatsapp_phone_number !== test.plan.set.promoted_object?.whatsapp_phone_number)
    throw new Error('The test ad set does not match the approved purchase goal, destination or status.')
  const ads = set.ads?.data || []
  const originals = (test.plan.set.ads?.data || []).filter(a => a.status === 'ACTIVE')
  const twinCreatives = test.plan.twinCreatives || {}
  const expectedCreatives = originals.map(a => twinCreatives[a.creative!.id]).sort()
  const expectedPosts = originals.map(a => a.creative?.effective_object_story_id).sort()
  const actualCreatives = ads.map(a => a.creative?.id).sort()
  const actualPosts = ads.map(a => a.creative?.effective_object_story_id).sort()
  if (set.ads?.paging?.next || ads.length !== test.ad_ids.length || ads.some(a => a.status !== status || !test.ad_ids.includes(a.id))
    || JSON.stringify(expectedCreatives) !== JSON.stringify(actualCreatives) || JSON.stringify(expectedPosts) !== JSON.stringify(actualPosts)
    || ads.some(a => a.creative?.call_to_action_type !== 'WHATSAPP_MESSAGE'))
    throw new Error('The test ads are incomplete, or their WhatsApp creatives do not match the original posts.')
  return actual
}
export async function startTest(id: string) {
  const test = await loadTest(id)
  if (test.status === 'active') return { message: 'This test was already activated. No second launch was made.' }
  if (test.status !== 'ready') throw new Error('Only a fully prepared, never-launched test can start. Refresh its status.')
  await verifyTree(test, 'PAUSED')
  const baseline = await sourceById(test.source_campaign_id)
  if (sourceBlocker(baseline)) throw new Error('The original is no longer an eligible active baseline. It has not been changed.')
  const claimed = await db().from('ads_purchase_tests').update({ status: 'starting', updated_at: new Date().toISOString() }).eq('id', id).eq('status', 'ready').select('id')
  if (claimed.error) throw new Error(claimed.error.message)
  if (!claimed.data?.length) throw new Error('Another request is already starting this test.')
  // The paused ad set was created with start_time = creation + 5 min. Once that moment has
  // passed Meta refuses any start_time edit (subcode 1487057, even while PAUSED), so the
  // start is whichever is later: the set's own start or now; only end_time is (re)written
  // so the test always gets its full approved number of days from the real launch.
  const current = await graph<{ start_time: string }>(test.adset_id!, { fields: 'start_time' })
  const existingStart = Date.parse(current.start_time)
  const startIsEditable = existingStart > Date.now() + 60000
  const start = startIsEditable ? new Date(Date.now() + 5 * 60000) : new Date(Math.max(existingStart, Date.now()))
  const end = new Date(start.getTime() + test.days * 86400000)
  try {
    await graph(test.adset_id!, startIsEditable ? { start_time: start.toISOString(), end_time: end.toISOString() } : { end_time: end.toISOString() }, 'POST')
    const schedule = await graph<{ start_time: string; end_time: string }>(test.adset_id!, { fields: 'start_time,end_time' })
    if (Math.abs(Date.parse(schedule.end_time) - end.getTime()) > 2000 || (startIsEditable && Math.abs(Date.parse(schedule.start_time) - start.getTime()) > 2000)) throw new Error('Meta did not confirm the approved test schedule.')
    for (const ad of test.ad_ids) await graph(ad, { status: 'ACTIVE' }, 'POST')
    await graph(test.adset_id!, { status: 'ACTIVE' }, 'POST')
    await graph(test.campaign_id!, { status: 'ACTIVE' }, 'POST')
    await verifyTree(test, 'ACTIVE')
    await save(id, { status: 'active', launched_at: start.toISOString(), end_at: end.toISOString(), error: null })
    sourcesCache = null
    return { message: 'New test activated with its approved lifetime cap and end date. Meta may still be reviewing it; delivery is not guaranteed. The original was not changed.' }
  } catch (error) {
    let paused = false
    try {
      await graph(test.campaign_id!, { status: 'PAUSED' }, 'POST')
      paused = (await graph<{ status: string }>(test.campaign_id!, { fields: 'status' })).status === 'PAUSED'
    } catch { /* The warning must not claim a rollback that Meta did not confirm. */ }
    const message = `${error instanceof Error ? error.message : 'Activation failed.'} ${paused ? 'The new campaign is confirmed paused.' : 'URGENT: pause could not be confirmed. Check this NEW campaign in Meta now.'}`
    await save(id, { status: 'failed', error: message })
    throw new Error(message)
  }
}
export async function pauseTest(id: string) {
  const test = await loadTest(id)
  if (!test.campaign_id || test.campaign_id === test.source_campaign_id) throw new Error('No distinct test campaign to pause.')
  if (test.status === 'preparing' || test.status === 'starting') throw new Error('An operation is in progress. Wait for it to finish or pause the NEW campaign in Meta.')
  await graph(test.campaign_id, { status: 'PAUSED' }, 'POST')
  const readback = await graph<{ status: string }>(test.campaign_id, { fields: 'status' })
  if (readback.status !== 'PAUSED') throw new Error('Meta did not confirm the pause.')
  await save(id, { status: 'paused', error: null })
  sourcesCache = null
  return { message: 'Test campaign paused and confirmed. The original was not changed.' }
}
export async function compareTest(id: string) {
  const test = await loadTest(id)
  const note = 'Booked clients and Meta purchase events are different units. Recorded outcomes are incomplete; paid ROAS and delivered-client cost are not established. Audience overlap, reporting lag and unequal budgets prevent a causal winner claim.'
  if (!test.launched_at || !test.campaign_id) return { note: 'Comparison starts after this test is activated.' }
  const since = nextMauritiusDay(test.launched_at)
  const until = test.end_at ? [mruToday(), mruToday(new Date(test.end_at))].sort()[0] : mruToday()
  if (since > until) return { note: 'Comparison begins on the next Mauritius calendar day, excluding the partial launch day.', since, until }
  const mapping = { [test.source_campaign_id]: (test.plan.source.adsets?.data || []).flatMap(s => (s.ads?.data || []).map(a => a.id)), [test.campaign_id]: test.ad_ids }
  const rows = await reconciliation(since, until, mapping)
  const arms = []
  for (const [campaignId, name] of [[test.source_campaign_id, 'Original · conversations'], [test.campaign_id, 'Test · messaging purchases']]) {
    const insights = await graph<Edge<{ spend: string; actions?: { action_type: string; value: string }[] }>>(`${campaignId}/insights`, { fields: 'spend,actions', time_range: { since, until }, action_report_time: 'conversion', use_unified_attribution_setting: true })
    if (insights.paging?.next) throw new Error('Meta returned incomplete comparison insights.')
    const insight = insights.data?.[0]
    const spend = Number(insight?.spend || 0)
    const purchases = purchaseCount(insight?.actions)
    const row = rows.find(r => r.key === campaignId)
    arms.push({ name, spend, purchases: purchases.count, purchaseAction: purchases.action, clients: row?.booked_clients || 0, cac: costPerBookedClient(spend, row?.booked_clients || 0), bookedValue: row?.booked_value || 0 })
  }
  return { since, until, note, arms }
}
