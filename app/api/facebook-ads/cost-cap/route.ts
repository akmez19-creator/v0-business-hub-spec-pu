import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

const FACEBOOK_API_VERSION = 'v21.0'
const FACEBOOK_GRAPH_URL = `https://graph.facebook.com/${FACEBOOK_API_VERSION}`

// Maximum cost per client ("cost cap") on a campaign, straight from the wall.
//
// Why: raising a budget buys the next, more expensive people, and a raise of
// 20%+ restarts Facebook's learning, so the cost per conversation climbs
// (Card Holder Wallet 15 Oct: $54 -> $200 in one step, $0.90 -> $1.59 next
// day). A cost cap tells Facebook the AVERAGE it may pay per conversation;
// the budget can then be raised freely and Facebook only spends what it can
// get at that price. Delivery drops when the cap is below what the auction
// costs, which is the point.
//
// Facebook's rules for this account (probed live, validate_only):
// - every campaign here uses a campaign budget, so the strategy lives on the
//   CAMPAIGN: `bid_strategy: COST_CAP` + `adset_bid_amounts: {adsetId: minor}`
//   for every ad set (sub 1885924 without them; sub 1885742 on the ad set).
// - removing the cap = `bid_strategy: LOWEST_COST_WITHOUT_CAP`.
// Every write is validated first (execution_options validate_only), then
// written, then read back; "success: true" from Facebook is never trusted.
//
// GET  ?campaignId=  -> current strategy, cap, ad sets, 3-day cost/conversation
// POST {campaignId, capCents}  -> set the cap (capCents >= 1)
// POST {campaignId, capCents: 0} -> remove the cap
export const maxDuration = 60

type AdSet = { id: string; name: string; bid_amount?: string; optimization_goal?: string; effective_status?: string }
type Insight = { spend?: string; actions?: Array<{ action_type: string; value: string }> }

const CONVERSATION_ACTION = 'onsite_conversion.messaging_conversation_started_7d'

async function graph<T = unknown>(path: string, params: Record<string, unknown>, token: string, method: 'GET' | 'POST' = 'GET') {
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
  body.set('access_token', token)
  const url = new URL(`${FACEBOOK_GRAPH_URL}/${path}`)
  if (method === 'GET') url.search = body.toString()
  const res = await fetch(url, { method, body: method === 'POST' ? body : undefined })
  const json = (await res.json()) as T & { error?: { message?: string; error_user_msg?: string; code?: number; error_subcode?: number } }
  if (!res.ok || json.error) {
    const e = json.error
    throw new Error(`${e?.error_user_msg || e?.message || 'Facebook error'} (code ${e?.code ?? '?'} sub ${e?.error_subcode ?? '?'})`)
  }
  return json
}

function minorToMajor(minor: number) {
  return Math.round(minor) / 100
}

async function readCampaign(campaignId: string, token: string) {
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
  const until = new Date().toISOString().slice(0, 10)
  const campaign = await graph<{
    id: string
    name: string
    bid_strategy?: string
    lifetime_budget?: string
    daily_budget?: string
    adsets?: { data?: AdSet[] }
    insights?: { data?: Insight[] }
  }>(
    campaignId,
    {
      fields: `id,name,bid_strategy,lifetime_budget,daily_budget,adsets.limit(25){id,name,bid_amount,optimization_goal,effective_status},insights.time_range({"since":"${since}","until":"${until}"}){spend,actions}`,
    },
    token,
  )
  const adsets = (campaign.adsets?.data || []).filter((s) => s.effective_status !== 'DELETED' && s.effective_status !== 'ARCHIVED')
  const insight = campaign.insights?.data?.[0]
  const spend3d = Number.parseFloat(insight?.spend || '0')
  const conversations3d = Number.parseInt(insight?.actions?.find((a) => a.action_type === CONVERSATION_ACTION)?.value || '0', 10)
  const capMinor = Math.max(0, ...adsets.map((s) => Number.parseInt(s.bid_amount || '0', 10) || 0))
  return {
    id: campaign.id,
    name: campaign.name,
    bidStrategy: campaign.bid_strategy || 'LOWEST_COST_WITHOUT_CAP',
    capped: campaign.bid_strategy === 'COST_CAP' && capMinor > 0,
    cap: capMinor > 0 ? minorToMajor(capMinor) : null,
    adsets: adsets.map((s) => ({ id: s.id, name: s.name, goal: s.optimization_goal, bid: s.bid_amount ? minorToMajor(Number.parseInt(s.bid_amount, 10)) : null })),
    spend3d,
    conversations3d,
    costPerConversation3d: conversations3d > 0 ? Math.round((spend3d / conversations3d) * 100) / 100 : null,
  }
}

async function requireUser() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return user
}

export async function GET(request: Request) {
  if (!(await requireUser())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const token = process.env.FACEBOOK_ACCESS_TOKEN
  if (!token) return NextResponse.json({ error: 'Facebook access token not configured' }, { status: 500 })
  const campaignId = new URL(request.url).searchParams.get('campaignId')
  if (!campaignId) return NextResponse.json({ error: 'campaignId is required' }, { status: 400 })
  try {
    return NextResponse.json(await readCampaign(campaignId, token))
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Facebook error' }, { status: 502 })
  }
}

export async function POST(request: Request) {
  if (!(await requireUser())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const token = process.env.FACEBOOK_ACCESS_TOKEN
  if (!token) return NextResponse.json({ error: 'Facebook access token not configured' }, { status: 500 })

  let body: { campaignId?: unknown; capCents?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const campaignId = typeof body.campaignId === 'string' ? body.campaignId : null
  const capCents = typeof body.capCents === 'number' && Number.isInteger(body.capCents) && body.capCents >= 0 ? body.capCents : null
  if (!campaignId || capCents === null) {
    return NextResponse.json({ error: 'campaignId and a whole-number capCents (0 removes the cap) are required' }, { status: 400 })
  }
  // A cap under 10 cents or over $50 per conversation is a typo for this account.
  if (capCents !== 0 && (capCents < 10 || capCents > 5000)) {
    return NextResponse.json({ error: 'Cap must be between $0.10 and $50.00 per client' }, { status: 400 })
  }

  try {
    const before = await readCampaign(campaignId, token)
    if (before.adsets.length === 0) {
      return NextResponse.json({ error: 'This campaign has no ad sets to cap' }, { status: 409 })
    }

    const write: Record<string, unknown> =
      capCents === 0
        ? { bid_strategy: 'LOWEST_COST_WITHOUT_CAP' }
        : { bid_strategy: 'COST_CAP', adset_bid_amounts: Object.fromEntries(before.adsets.map((s) => [s.id, capCents])) }

    await graph(campaignId, { ...write, execution_options: ['validate_only'] }, token, 'POST')
    await graph(campaignId, write, token, 'POST')

    const after = await readCampaign(campaignId, token)
    const landed =
      capCents === 0
        ? after.bidStrategy === 'LOWEST_COST_WITHOUT_CAP'
        : after.bidStrategy === 'COST_CAP' && after.adsets.every((s) => s.bid !== null && Math.round(s.bid * 100) === capCents)
    if (!landed) {
      return NextResponse.json(
        { error: `Facebook accepted the change but reads back ${after.bidStrategy} at ${after.cap ?? 'no cap'}. Check Ads Manager.`, before, after },
        { status: 502 },
      )
    }
    return NextResponse.json({ success: true, before, after })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Facebook error' }, { status: 502 })
  }
}
