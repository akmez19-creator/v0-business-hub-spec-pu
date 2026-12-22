import { NextResponse } from 'next/server'
import { canViewSalesTv } from '@/lib/ads/tv2-server'
import { TEST_ACCOUNTS } from '@/lib/ads/purchase-tests'
import { isPaused, parseAdsUsage } from '@/lib/facebook/ads-usage'
import { isAppWideLimit, metaPausedUntil, noteMetaRateLimit } from '@/lib/facebook/rate-pause'
import { RATE_LIMIT_CODES } from '@/lib/facebook/write'
import { connectInboxDatabase } from '@/lib/messenger/pg'

export const maxDuration = 60
const headers = { 'Cache-Control': 'private, no-store' }
const learningWindow = 24 * 60 * 60 * 1000
type Field = 'lifetime_budget' | 'daily_budget'
type Change = { campaignId: string; amountCents: number; expectedCents: number; field: Field; force?: boolean }
type Campaign = {
  id: string; account_id: string; lifetime_budget?: string; daily_budget?: string
  adsets?: { data: { learning_stage_info?: { last_sig_edit_ts?: number } }[]; paging?: { next?: string } }
}

function error(status: number, code: string, message: string, extra = {}) {
  return NextResponse.json({ error: message, code, ...extra }, { status, headers })
}
const verify = () => error(502, 'verify_budget', 'Meta may have applied this change. Verify the live budget before trying again.')
const changed = () => error(409, 'budget_changed', 'The campaign budget or budget type has changed. Refresh and review it before continuing.')
const paused = (until?: number) => error(429, 'account_paused', 'Meta is temporarily limiting budget changes. Try again later.',
  until ? { retryAt: new Date(until).toISOString() } : {})

function valid(body: Change | null): body is Change {
  return !!body && typeof body.campaignId === 'string' && /^[1-9]\d{0,29}$/.test(body.campaignId)
    && (body.field === 'lifetime_budget' || body.field === 'daily_budget')
    && Number.isSafeInteger(body.amountCents) && body.amountCents > 0
    && Number.isSafeInteger(body.expectedCents) && body.expectedCents > 0
    && Number.isSafeInteger(body.expectedCents + body.amountCents)
    && (body.force === undefined || typeof body.force === 'boolean')
    && Object.keys(body).every(k => ['campaignId', 'amountCents', 'expectedCents', 'field', 'force'].includes(k))
}

function matches(row: Campaign, field: Field, cents: number) {
  const other = field === 'lifetime_budget' ? 'daily_budget' : 'lifetime_budget'
  return /^\d+$/.test(String(row[field])) && Number(row[field]) === cents
    && (row[other] == null || String(row[other]) === '0')
}

export async function POST(request: Request) {
  let db: Awaited<ReturnType<typeof connectInboxDatabase>> | undefined
  let attempted = false
  try {
    if (!await canViewSalesTv()) return error(403, 'forbidden', 'Access denied.')
    const body = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json'
      ? await request.json().catch(() => null) : null
    if (!valid(body)) return error(400, 'invalid_budget', 'Choose a campaign and a positive amount in whole US cents.')
    const { campaignId, field, amountCents, expectedCents } = body
    const token = process.env.FACEBOOK_ACCESS_TOKEN
    if (!token) return error(503, 'unavailable', 'Meta access is not configured.')
    const cooldown = await metaPausedUntil()
    if (cooldown) return paused(cooldown)

    // Serialize simultaneous tablet submissions across instances. This lock
    // writes no rows and is released even if the connection disappears.
    db = await connectInboxDatabase()
    await db.query('begin read only')
    const lock = await db.query('select pg_try_advisory_xact_lock(hashtextextended($1,0)) as acquired',
      ['sales-tv:budget:' + campaignId])
    if (!lock.rows[0]?.acquired) return error(409, 'budget_changed', 'Another budget change is in progress. Refresh before continuing.')

    // Never use a stale Graph cache for either the comparison or verification.
    async function graph<T>(id: string, fields: string, update?: URLSearchParams): Promise<T> {
      const url = new URL('https://graph.facebook.com/v21.0/' + id)
      if (fields) url.searchParams.set('fields', fields)
      if (update) attempted = true
      const response = await fetch(url, {
        method: update ? 'POST' : 'GET', body: update, headers: { Authorization: 'Bearer ' + token },
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8_000),
      })
      const result = await response.json() as T & { error?: { code?: number } }
      const code = result.error?.code
      if (isAppWideLimit(code)) await noteMetaRateLimit()
      const usage = parseAdsUsage(response.headers)
      if (!attempted && isPaused(usage)) throw paused(Date.now() + usage.waitMinutes * 60_000)
      if (!response.ok || result.error) {
        if (response.status === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code))) {
          if (!attempted || (update && response.status < 500)) throw paused()
        }
        if (update && result.error && response.status === 400) throw error(400, 'rejected', 'Meta rejected this budget. Review the campaign in Ads Manager.')
        throw new Error('Meta request failed')
      }
      return result
    }

    const fields = 'id,account_id,lifetime_budget,daily_budget'
    const campaign = await graph<Campaign>(campaignId, fields + ',adsets.limit(100){learning_stage_info}')
    if (campaign.id !== campaignId || typeof campaign.account_id !== 'string' || !Object.hasOwn(TEST_ACCOUNTS, campaign.account_id))
      return error(403, 'forbidden', 'This campaign is outside the Sales TV accounts.')
    if (!matches(campaign, field, expectedCents)) return changed()
    const sets = campaign.adsets
    if (!Array.isArray(sets?.data) || sets.paging?.next) return error(503, 'unavailable', 'Could not check all ad sets. No change was sent.')
    const last = Math.max(0, ...sets.data.map(s => Number(s.learning_stage_info?.last_sig_edit_ts ?? 0)))
    if (!Number.isSafeInteger(last)) return error(503, 'unavailable', 'Could not check campaign learning.')
    const settles = last * 1000 + learningWindow
    if (settles > Date.now() && body.force !== true)
      return error(409, 'still_learning', 'Meta is still learning after a recent edit. A change now can restart learning.',
        { settlesAt: new Date(settles).toISOString() })

    const accountId = 'act_' + campaign.account_id
    const account = await graph<{ id: string; currency: string }>(accountId, 'id,currency')
    if (account.id !== accountId || account.currency !== 'USD')
      return error(409, 'unsupported_currency', 'This action requires a verified USD ad account.')
    const beforeWrite = await metaPausedUntil()
    if (beforeWrite) return paused(beforeWrite)

    // Set an absolute target from the confirmed preview. Never add to a
    // newly fetched amount or retry an uncertain write.
    const nextCents = expectedCents + amountCents
    const result = await graph<{ success: boolean }>(campaignId, '', new URLSearchParams({ [field]: String(nextCents) }))
    if (result.success !== true) return verify()
    const saved = await graph<Campaign>(campaignId, fields)
    if (saved.id !== campaignId || saved.account_id !== campaign.account_id || !matches(saved, field, nextCents)) return verify()
    return NextResponse.json({ success: true, nextCents, field }, { headers })
  } catch (failure) {
    if (failure instanceof NextResponse) return failure
    return attempted ? verify() : error(503, 'unavailable', 'Could not verify the live budget. No change was sent.')
  } finally {
    if (db) {
      await db.query('rollback').catch(() => {})
      await db.end().catch(() => {})
    }
  }
}
