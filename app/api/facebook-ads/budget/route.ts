import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { MAX_EXTEND_DAYS, MIN_EXTEND_DAYS, planExtension } from '@/lib/ads/extension-plan'
import { isPaused, parseAdsUsage, type AdsUsage } from '@/lib/facebook/ads-usage'

const FACEBOOK_API_VERSION = 'v21.0'
const FACEBOOK_GRAPH_URL = `https://graph.facebook.com/${FACEBOOK_API_VERSION}`

// Adjust a campaign's budget straight from the wall. Three actions:
//
// BOOST (percent 20 | 50): increase the REMAINING budget by the given
// percent. Daily campaigns grow the daily amount itself.
//
// STABILIZE (percent -10): decrease the REMAINING budget by 10% - the undo
// lever for when boosts push a campaign higher than usual. Lifetime:
//   new budget = lifetime - remaining x 10% (never below what is spent).
// Daily campaigns shrink the daily amount by 10%.
//
// OPTIMUM DECREASE (percent 'optimum' | 'optimum2'): shrink the budget to a
// calculated floor - keep what is already spent, and allocate a fixed daily
// rate per remaining day until the campaign's end date:
//   'optimum'  -> 1.25/day (the tightest floor)
//   'optimum2' -> 2.00/day (the least-aggressive optimum)
//   new lifetime budget = spent so far + remaining_days x rate
// Daily campaigns simply get their daily budget set to the rate.
// Refuses to run if the campaign is already at/below its optimum, or if a
// lifetime campaign has no end date (remaining days would be undefined).
//
// EXTEND (extendDays >= 4): push the end date out by N days AND grow the
// lifetime budget by N days at the campaign's current daily pace:
//   pace       = remaining / days_left, but at least $1/day (lib/ads/extension-plan.ts)
//   new budget = lifetime + N x pace
//   new end    = stop_time + N days      (from now if it already ended)
// so the extra days are funded, not spread thinner. Facebook refuses a later
// end date while the budget does not cover it, so the budget is written
// FIRST and the date second - on the AD SETS (end_time), the only place the
// schedule really lives. Daily campaigns only get the date moved.
//
// Auth-gated: only signed-in dashboard users can move money.
const OPTIMUM_RATES_MINOR: Record<string, number> = {
  optimum: 125, // 1.25/day in minor units (cents)
  optimum2: 200, // 2.00/day
}
// How long a campaign is left alone after a significant edit (Facebook's
// learning restart). Mirrors Facebook's own guidance of one change per day.
const SETTLE_WINDOW_MS = 24 * 3_600_000
// Throttle retries on the date step can wait ~25 s in total
export const maxDuration = 60


export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const accessToken = process.env.FACEBOOK_ACCESS_TOKEN
  if (!accessToken) {
    return NextResponse.json({ error: 'Facebook access token not configured' }, { status: 500 })
  }

  try {
    const body = await request.json()
    const campaignId: string | undefined = typeof body?.campaignId === 'string' ? body.campaignId : undefined
    if (!campaignId) {
      return NextResponse.json({ error: 'campaignId is required' }, { status: 400 })
    }

    if (body?.extendDays !== undefined) {
      return extendCampaign(campaignId, body.extendDays, accessToken, body?.dateOnly === true, body?.targetEnd, body?.keepBudget === true)
    }

    const percent: number | 'optimum' | 'optimum2' | undefined = body?.percent
    if (percent !== 20 && percent !== 50 && percent !== -10 && percent !== 'optimum' && percent !== 'optimum2') {
      return NextResponse.json(
        { error: "percent (20 | 50 | -10 | 'optimum' | 'optimum2') or extendDays is required" },
        { status: 400 },
      )
    }

    // 1. Read the current budget state (values are in minor units, cents).
    // stop_time is needed to compute the remaining days for the optimum.
    const readRes = await fetch(
      `${FACEBOOK_GRAPH_URL}/${campaignId}?fields=lifetime_budget,daily_budget,budget_remaining,stop_time,adsets.limit(10){learning_stage_info}&access_token=${accessToken}`,
    )
    const current = await readRes.json()
    if (!readRes.ok || current.error) {
      return NextResponse.json(
        { error: current.error?.message || 'Could not read current budget from Facebook' },
        { status: 502 },
      )
    }
    const usage = parseAdsUsage(readRes.headers)
    if (isPaused(usage)) return pausedResponse(usage, accessToken)

    // ---- ONE CHANGE PER DAY ----
    // Facebook's activity log for this account (9-15 Oct) showed 125 budget
    // edits in 7 days, 110 from this wall, up to 8 on one campaign in one day,
    // 62 of them >= 20%. Every edit of that size restarts Facebook's learning
    // ("Pending process", then a fresh learning phase), and a campaign that is
    // always re-learning never settles - which is why the same ad looks
    // profitable in the morning and not in the evening. Facebook itself
    // records the last restart as learning_stage_info.last_sig_edit_ts; a new
    // budget edit within 24 h of it is refused unless the caller insists.
    const lastSig = Math.max(0, ...((current.adsets?.data || []) as { learning_stage_info?: { last_sig_edit_ts?: number } }[]).map((s) => s.learning_stage_info?.last_sig_edit_ts || 0)) * 1000
    const sinceSigMs = lastSig ? Date.now() - lastSig : Number.POSITIVE_INFINITY
    if (sinceSigMs < SETTLE_WINDOW_MS && body?.force !== true) {
      const hoursAgo = Math.max(1, Math.round(sinceSigMs / 3_600_000))
      const settlesAt = new Date(lastSig + SETTLE_WINDOW_MS)
      return NextResponse.json(
        {
          error: `Facebook restarted learning on this campaign ${hoursAgo} h ago (last significant change). Another change now restarts it again; it settles at ${settlesAt.toISOString()}.`,
          code: 'still_learning',
          lastSignificantEdit: new Date(lastSig).toISOString(),
          settlesAt: settlesAt.toISOString(),
        },
        { status: 409 },
      )
    }

    const lifetime = current.lifetime_budget ? Number.parseInt(current.lifetime_budget, 10) : 0
    const daily = current.daily_budget ? Number.parseInt(current.daily_budget, 10) : 0
    const remaining = current.budget_remaining ? Number.parseInt(current.budget_remaining, 10) : 0

    let field: 'lifetime_budget' | 'daily_budget'
    let newBudget: number
    let remainingDays: number | null = null

    if (percent === 'optimum' || percent === 'optimum2') {
      // ---- OPTIMUM DECREASE: spent + remaining_days x daily rate ----
      const rate = OPTIMUM_RATES_MINOR[percent]
      if (daily > 0 && lifetime <= 0) {
        // Daily campaign: the optimum daily allocation IS the rate
        if (daily <= rate) {
          return NextResponse.json(
            { error: `Daily budget is already at or below the ${(rate / 100).toFixed(2)}/day optimum` },
            { status: 400 },
          )
        }
        field = 'daily_budget'
        newBudget = rate
      } else if (lifetime > 0) {
        if (!current.stop_time) {
          return NextResponse.json(
            { error: 'Campaign has no end date - cannot compute remaining days for the optimum' },
            { status: 400 },
          )
        }
        const msLeft = new Date(current.stop_time).getTime() - Date.now()
        // Count today as a remaining day while the campaign is still running
        remainingDays = Math.max(1, Math.ceil(msLeft / 86_400_000))
        if (msLeft <= 0) {
          return NextResponse.json(
            { error: 'Campaign has already ended - nothing to optimize' },
            { status: 400 },
          )
        }
        const spent = Math.max(0, lifetime - remaining)
        const optimum = spent + remainingDays * rate
        if (optimum >= lifetime) {
          return NextResponse.json(
            {
              error: `Already at/below optimum (needs ${(optimum / 100).toFixed(2)}, budget is ${(lifetime / 100).toFixed(2)})`,
            },
            { status: 400 },
          )
        }
        field = 'lifetime_budget'
        newBudget = optimum
      } else {
        return NextResponse.json(
          { error: 'This campaign has no campaign-level budget (budget may be set at ad-set level)' },
          { status: 400 },
        )
      }
    } else if (percent === -10) {
      // ---- STABILIZE: shave 10% off the REMAINING budget ----
      if (lifetime > 0) {
        if (remaining <= 0) {
          return NextResponse.json(
            { error: 'No remaining budget to stabilize on this campaign' },
            { status: 400 },
          )
        }
        const cut = Math.round(remaining * 0.10)
        const spent = Math.max(0, lifetime - remaining)
        field = 'lifetime_budget'
        // Never cut below what is already spent
        newBudget = Math.max(spent, lifetime - cut)
      } else if (daily > 0) {
        // Daily campaign: shrink the daily budget itself by 10%
        field = 'daily_budget'
        newBudget = Math.max(100, Math.round(daily * 0.90)) // keep >= 1.00/day
      } else {
        return NextResponse.json(
          { error: 'This campaign has no campaign-level budget (budget may be set at ad-set level)' },
          { status: 400 },
        )
      }
    } else if (lifetime > 0) {
      // Lifetime campaign: add percent-of-REMAINING on top of the total
      const boost = Math.round((remaining > 0 ? remaining : lifetime) * (percent / 100))
      if (boost <= 0) {
        return NextResponse.json({ error: 'Nothing left to boost on this campaign' }, { status: 400 })
      }
      field = 'lifetime_budget'
      newBudget = lifetime + boost
    } else if (daily > 0) {
      // Daily campaign: no real "remaining" - grow the daily budget itself
      field = 'daily_budget'
      newBudget = Math.round(daily * (1 + percent / 100))
    } else {
      return NextResponse.json(
        { error: 'This campaign has no campaign-level budget (budget may be set at ad-set level)' },
        { status: 400 },
      )
    }

    // 2. Write the new budget back
    const writeRes = await fetch(`${FACEBOOK_GRAPH_URL}/${campaignId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ [field]: String(newBudget), access_token: accessToken }),
    })
    const writeJson = await writeRes.json()
    if (!writeRes.ok || writeJson.error) {
      return NextResponse.json(
        { error: writeJson.error?.message || 'Facebook rejected the budget change' },
        { status: 502 },
      )
    }

    // Read back: Facebook's {success:true} is not the stored value. Also report
    // what the change does to the DAILY pace, because every campaign here has a
    // lifetime budget and Facebook paces it as remaining / days left - a cut of
    // Rs X off the total only lowers each remaining day by X / days-left.
    const backRes = await fetch(
      `${FACEBOOK_GRAPH_URL}/${campaignId}?fields=lifetime_budget,daily_budget,budget_remaining,stop_time&access_token=${accessToken}`,
    )
    const back = await backRes.json()
    const stored = Number.parseInt(back?.[field] ?? '0', 10)
    if (!backRes.ok || back.error || stored !== newBudget) {
      return NextResponse.json(
        {
          error: `Facebook accepted the change but reads back ${Number.isFinite(stored) ? (stored / 100).toFixed(2) : 'unknown'} instead of ${(newBudget / 100).toFixed(2)}. Check Ads Manager.`,
        },
        { status: 502 },
      )
    }
    const daysLeft = back.stop_time ? Math.max(1, (new Date(back.stop_time).getTime() - Date.now()) / 86_400_000) : null
    const pacePerDay = (remainingMinor: number) =>
      field === 'daily_budget' ? null : daysLeft ? Math.round(remainingMinor / daysLeft / 100) : null
    const remainingAfter = back.budget_remaining ? Number.parseInt(back.budget_remaining, 10) : remaining + (newBudget - lifetime)

    return NextResponse.json({
      success: true,
      campaignId,
      field,
      // Minor units -> whole currency for the confirmation toast
      previous: Math.round((field === 'lifetime_budget' ? lifetime : daily) / 100),
      next: Math.round(newBudget / 100),
      remainingBefore: Math.round(remaining / 100),
      remainingAfter: Math.round(remainingAfter / 100),
      paceBefore: pacePerDay(remaining),
      paceAfter: pacePerDay(remainingAfter),
      daysLeft: daysLeft === null ? null : Math.round(daysLeft * 10) / 10,
      percent,
      // Optimum extras so the wall can show the math applied
      remainingDays,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to update budget' },
      { status: 500 },
    )
  }
}

// Facebook's write throttle: codes 17 (user request limit), 613 (rate limit),
// 80000/80004 (ads management call volume). The budget write usually passes
// and the ad-set write right after it is the one refused, which is how 32
// campaigns ended up funded but not extended on 15 Oct.
const RATE_LIMIT_CODES = new Set([17, 613, 80000, 80004])
const isRateLimit = (code: number | undefined, message: string | undefined) =>
  (code !== undefined && RATE_LIMIT_CODES.has(code)) || /request limit|rate limit|too many calls/i.test(message || '')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// One Facebook call never hangs the request: without this a slow answer kept
// the dialog on "Extending 0/1" until the platform cut the function at 60 s.
const CALL_TIMEOUT_MS = 12_000
const fbFetch = (url: string, init?: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })

// Facebook has paused edits on this ad account: answer at once, change nothing,
// and say when it opens again. Retrying only spends more of the same quota.
async function pausedResponse(usage: AdsUsage, accessToken: string, extra: Record<string, unknown> = {}) {
  let account = 'this ad account'
  if (usage.accountId) {
    try {
      const res = await fbFetch(`${FACEBOOK_GRAPH_URL}/act_${usage.accountId}?fields=name&access_token=${accessToken}`)
      const json = await res.json()
      if (typeof json?.name === 'string' && json.name) account = json.name
    } catch {
      // the name is a nicety
    }
  }
  const retryAt = new Date(Date.now() + usage.waitMinutes * 60_000)
  const at = retryAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Mauritius' })
  console.warn('[facebook-ads/budget] account paused by Facebook', { account, accountId: usage.accountId, percent: usage.percent, waitMinutes: usage.waitMinutes })
  return NextResponse.json(
    {
      error: `Facebook has paused changes on ${account} for about ${usage.waitMinutes} min (too many calls on that account: ${Math.round(usage.percent)}% of its limit). ${extra.budgetRaised ? 'The budget was raised but the end date did not move yet; after the pause extend it with "Keep budget" so the money is not added twice.' : 'Nothing was changed.'} Try again after ${at}.`,
      code: 'account_paused',
      paused: true,
      retryAt: retryAt.toISOString(),
      waitMinutes: usage.waitMinutes,
      rateLimited: false,
      ...extra,
    },
    { status: 429 },
  )
}

async function graphWrite(campaignId: string, fields: Record<string, string>, accessToken: string) {
  try {
    const res = await fbFetch(`${FACEBOOK_GRAPH_URL}/${campaignId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...fields, access_token: accessToken }),
    })
    const json = await res.json()
    const code: number | undefined = typeof json.error?.code === 'number' ? json.error.code : undefined
    const message = json.error?.message as string | undefined
    const ok = res.ok && !json.error
    if (!ok) console.warn('[facebook-ads/budget] write refused', { id: campaignId, fields: Object.keys(fields), code, subcode: json.error?.error_subcode, message })
    return { ok, error: message, code, rateLimited: ok ? false : isRateLimit(code, message), usage: parseAdsUsage(res.headers) }
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    return { ok: false, error: timedOut ? 'Facebook did not answer within 12 s' : 'No connection to Facebook', code: undefined, rateLimited: false, usage: null }
  }
}

// Same write, but a throttled answer is retried with growing pauses instead
// of being reported - unless Facebook says the account is paused for minutes
// (then waiting seconds is pointless) or the request would run past `deadline`.
const RETRY_WAITS_MS = [3_000, 8_000, 14_000]
async function graphWriteRetrying(id: string, fields: Record<string, string>, accessToken: string, deadline = Number.POSITIVE_INFINITY) {
  let last = await graphWrite(id, fields, accessToken)
  for (const wait of RETRY_WAITS_MS) {
    if (last.ok || !last.rateLimited || isPaused(last.usage)) return last
    if (Date.now() + wait + CALL_TIMEOUT_MS > deadline) return last
    await sleep(wait)
    last = await graphWrite(id, fields, accessToken)
  }
  return last
}

// `dateOnly` = the repair path: the budget for these days was ALREADY raised
// by an earlier attempt whose date step was refused, so only the end date
// moves. The client sends it when the error it got says `budgetRaised`.
//
// `targetEnd` (ISO) makes the call IDEMPOTENT: the dialog sends the end date it
// showed ("ends Sun 6 Dec"). If the campaign already ends on or after it - a
// previous attempt worked but its answer was lost (1 Dec, Solar Wall Light:
// extended on Facebook while the dialog spun on "Extending 0/1") - nothing is
// written and success is returned. Without it a retry added N MORE days.
// `keepBudget`: move the date only; the budget changes ONLY when Facebook's
// $1-per-day floor demands it, and then by exactly the shortfall.
async function extendCampaign(campaignId: string, rawDays: unknown, accessToken: string, dateOnly = false, rawTarget?: unknown, keepBudget = false) {
  const target = typeof rawTarget === 'string' ? new Date(rawTarget).getTime() : Number.NaN
  const hasTarget = Number.isFinite(target)
  let extendDays = typeof rawDays === 'number' ? Math.trunc(rawDays) : Number.parseInt(String(rawDays), 10)
  if (!hasTarget && (!Number.isFinite(extendDays) || extendDays < MIN_EXTEND_DAYS || extendDays > MAX_EXTEND_DAYS)) {
    return NextResponse.json(
      { error: `extendDays must be between ${MIN_EXTEND_DAYS} and ${MAX_EXTEND_DAYS}` },
      { status: 400 },
    )
  }

  // Everything below must finish well inside maxDuration (60 s), or the
  // platform cuts the request and the dialog only learns "no answer".
  const deadline = Date.now() + 45_000
  let readRes: Response
  try {
    readRes = await fbFetch(
      `${FACEBOOK_GRAPH_URL}/${campaignId}?fields=account_id,lifetime_budget,daily_budget,budget_remaining,start_time,stop_time&access_token=${accessToken}`,
    )
  } catch {
    return NextResponse.json({ error: 'Facebook did not answer when reading the campaign. Nothing was changed.', rateLimited: false, budgetRaised: false }, { status: 504 })
  }
  const current = await readRes.json()
  if (!readRes.ok || current.error) {
    return NextResponse.json(
      { error: current.error?.message || 'Could not read the campaign from Facebook' },
      { status: 502 },
    )
  }
  // Reads still pass while Facebook refuses writes, so this is the moment to
  // know: a paused account would only fail every write below, slowly.
  const usage = parseAdsUsage(readRes.headers)
  if (isPaused(usage)) {
    const target = typeof rawTarget === 'string' ? new Date(rawTarget).getTime() : Number.NaN
    const alreadyThere = Number.isFinite(target) && current.stop_time && new Date(current.stop_time).getTime() >= target - 60_000
    if (!alreadyThere) return pausedResponse({ ...usage, accountId: usage.accountId ?? (current.account_id || null) }, accessToken, { budgetRaised: false })
  }
  if (!current.stop_time) {
    return NextResponse.json(
      { error: 'Campaign has no end date - nothing to extend (it already runs until stopped)' },
      { status: 400 },
    )
  }

  const lifetime = current.lifetime_budget ? Number.parseInt(current.lifetime_budget, 10) : 0
  const daily = current.daily_budget ? Number.parseInt(current.daily_budget, 10) : 0
  const remaining = current.budget_remaining ? Number.parseInt(current.budget_remaining, 10) : 0

  const now = Date.now()
  const currentEnd = new Date(current.stop_time).getTime()
  if (Number.isNaN(currentEnd)) {
    return NextResponse.json({ error: 'Facebook returned an unreadable end date' }, { status: 502 })
  }
  // An ended campaign restarts from now; a running one keeps its own clock.
  const base = Math.max(currentEnd, now)
  const daysLeft = Math.max(0, Math.ceil((currentEnd - now) / 86_400_000))

  if (hasTarget) {
    if (target > now + MAX_EXTEND_DAYS * 86_400_000 + 86_400_000) {
      return NextResponse.json({ error: `The new end date is more than ${MAX_EXTEND_DAYS} days away` }, { status: 400 })
    }
    // Already there: an earlier attempt did the work. Report it, change nothing.
    if (currentEnd >= target - 60_000) {
      return NextResponse.json({
        success: true,
        alreadyExtended: true,
        campaignId,
        field: lifetime > 0 ? 'lifetime_budget' : 'daily_budget',
        previous: Math.round((lifetime > 0 ? lifetime : daily) / 100),
        next: Math.round((lifetime > 0 ? lifetime : daily) / 100),
        added: 0,
        extendDays: 0,
        previousStopTime: current.stop_time,
        newStopTime: current.stop_time,
      })
    }
    extendDays = Math.max(1, Math.round((target - base) / 86_400_000))
  }
  const newEnd = hasTarget ? new Date(target) : new Date(base + extendDays * 86_400_000)

  let next: number | null = null
  let added = 0
  let perDay = 0
  let minRate = false
  if (lifetime > 0 && dateOnly) {
    next = lifetime
  } else if (lifetime > 0) {
    // Same rule the wall previews: pace = remaining / days left, but never
    // under $1 per extra day (lib/ads/extension-plan.ts).
    const plan = planExtension({ lifetime, remaining, stopTime: current.stop_time, extraDays: extendDays, now, addBudget: !keepBudget })!
    next = plan.next
    added = plan.added
    perDay = plan.perDay
    minRate = plan.minRate

    // Keep-budget with enough left: nothing to write, only the date moves.
    const budgetWrite = next === lifetime ? { ok: true, error: undefined, rateLimited: false, usage: null } : await graphWriteRetrying(campaignId, { lifetime_budget: String(next) }, accessToken, deadline)
    if (!budgetWrite.ok && isPaused(budgetWrite.usage)) return pausedResponse(budgetWrite.usage, accessToken, { budgetRaised: false })
    if (!budgetWrite.ok) {
      return NextResponse.json(
        {
          error: budgetWrite.error || 'Facebook rejected the budget increase',
          rateLimited: budgetWrite.rateLimited,
          budgetRaised: false,
        },
        { status: 502 },
      )
    }
  } else if (daily <= 0) {
    return NextResponse.json(
      { error: 'This campaign has no campaign-level budget (budget may be set at ad-set level)' },
      { status: 400 },
    )
  }

  // The schedule lives on the AD SETS. A stop_time write on the campaign
  // returns success:true and changes nothing (verified 15 Oct on Silicone
  // Broom: budget went up, date stayed 17 Oct). Writing end_time on each ad
  // set moves the ad set AND the campaign's stop_time.
  // The list itself gets throttled too: a throttled list is NOT "no ad sets"
  // (the 15 Oct repair script made that mistake and reported 30 moves that
  // never happened), so it is retried like the writes.
  // Whatever fails from here on, the budget is already up: the client must
  // retry with dateOnly, never with a fresh budget raise.
  const budgetRaised = lifetime > 0 && !dateOnly && next !== lifetime
  const raisedNote = budgetRaised && next !== null ? ` (the budget was already raised to ${(next / 100).toFixed(2)})` : ''
  let adsetsOk = false
  let adsets: { data?: { id: string }[]; error?: { code?: number; message?: string } } = {}
  for (let attempt = 0; ; attempt += 1) {
    try {
      const adsetsRes = await fbFetch(
        `${FACEBOOK_GRAPH_URL}/${campaignId}/adsets?fields=id,end_time&limit=100&access_token=${accessToken}`,
      )
      adsets = await adsetsRes.json()
      adsetsOk = adsetsRes.ok
      const listUsage = parseAdsUsage(adsetsRes.headers)
      if (adsets.error && isPaused(listUsage)) return pausedResponse(listUsage, accessToken, { budgetRaised })
    } catch {
      adsets = { error: { message: 'Facebook did not answer when listing the ad sets' } }
      adsetsOk = false
    }
    if (!adsets.error || !isRateLimit(adsets.error.code, adsets.error.message) || attempt >= RETRY_WAITS_MS.length) break
    if (Date.now() + RETRY_WAITS_MS[attempt] + CALL_TIMEOUT_MS > deadline) break
    await sleep(RETRY_WAITS_MS[attempt])
  }
  const adsetIds: string[] = Array.isArray(adsets?.data) ? adsets.data.map((a: { id: string }) => a.id) : []
  if (!adsetsOk || adsets.error || adsetIds.length === 0) {
    return NextResponse.json(
      {
        error: (adsets.error?.message || 'Could not list the ad sets to move the end date') + raisedNote,
        budgetRaised,
        rateLimited: isRateLimit(adsets.error?.code, adsets.error?.message),
      },
      { status: 502 },
    )
  }
  const stopIso = newEnd.toISOString()
  // One ad set at a time: parallel writes are exactly what trips the throttle
  const dateWrites: Awaited<ReturnType<typeof graphWrite>>[] = []
  for (const id of adsetIds) {
    const w = await graphWriteRetrying(id, { end_time: stopIso }, accessToken, deadline)
    dateWrites.push(w)
    if (!w.ok) break
  }
  const failed = dateWrites.find((w) => !w.ok)
  if (failed && isPaused(failed.usage)) return pausedResponse(failed.usage, accessToken, { budgetRaised })
  if (failed) {
    return NextResponse.json(
      {
        error: (failed.error || 'Facebook rejected the new end date') + raisedNote,
        budgetRaised,
        rateLimited: failed.rateLimited,
      },
      { status: 502 },
    )
  }

  // Read back: the campaign's stop_time is what the wall displays. Facebook
  // propagates ad set -> campaign with a small lag, so a stale answer is
  // re-read before it is called a failure.
  let confirmedStop = stopIso
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await sleep(2_000)
    try {
      const afterRes = await fbFetch(`${FACEBOOK_GRAPH_URL}/${campaignId}?fields=stop_time&access_token=${accessToken}`)
      const after = await afterRes.json()
      if (typeof after?.stop_time === 'string') confirmedStop = after.stop_time
    } catch {
      // the ad set writes succeeded; a slow read-back is re-tried
    }
    if (new Date(confirmedStop).getTime() >= newEnd.getTime() - 60_000) break
  }
  if (new Date(confirmedStop).getTime() < newEnd.getTime() - 60_000) {
    return NextResponse.json(
      {
        error: `Facebook kept the end date at ${confirmedStop} after the ad set update` + raisedNote,
        budgetRaised,
        rateLimited: false,
      },
      { status: 502 },
    )
  }

  return NextResponse.json({
    success: true,
    campaignId,
    field: lifetime > 0 ? 'lifetime_budget' : 'daily_budget',
    previous: Math.round((lifetime > 0 ? lifetime : daily) / 100),
    next: Math.round((next ?? daily) / 100),
    added: Math.round(added / 100),
    remainingBefore: Math.round(remaining / 100),
    extendDays,
    perDayUsd: Math.round(perDay) / 100,
    minRate,
    daysLeftBefore: daysLeft,
    previousStopTime: current.stop_time,
    newStopTime: confirmedStop,
    adsetsMoved: adsetIds.length,
  })
}
