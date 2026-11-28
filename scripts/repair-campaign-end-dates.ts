/**
 * Move the end date of lifetime campaigns whose budget was ALREADY raised for
 * N extra days but whose date step was refused by Facebook's throttle
 * (15 Oct 2026: 32 campaigns funded to 21 Oct, still ending 17 Oct).
 *
 * Date only - never touches budgets. Every step is verified:
 *   - the ad-set LIST must succeed (a throttled list is NOT "zero ad sets")
 *   - every ad-set end_time write must succeed
 *   - the campaign stop_time is read back and must show the new date
 *
 *   pnpm exec tsx scripts/repair-campaign-end-dates.ts --from 2026-10-17 --days 4 [--apply]
 */
import { createClient } from '@supabase/supabase-js'

const G = 'https://graph.facebook.com/v21.0'
const T = process.env.FACEBOOK_ACCESS_TOKEN as string
const RATE_LIMIT_CODES = new Set([17, 613, 80000, 80004])

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const FROM = arg('from') ?? '2026-10-17'
const DAYS = Number.parseInt(arg('days') ?? '4', 10)
const APPLY = process.argv.includes('--apply')

type FbError = { code?: number; message?: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isLimit = (e: FbError | undefined) =>
  !!e && ((e.code !== undefined && RATE_LIMIT_CODES.has(e.code)) || /request limit|rate limit/i.test(e.message ?? ''))

async function graph<T>(path: string, init?: RequestInit): Promise<T & { error?: FbError }> {
  for (let attempt = 0; ; attempt += 1) {
    const sep = path.includes('?') ? '&' : '?'
    const res = await fetch(`${G}/${path}${sep}access_token=${T}`, init)
    const json = (await res.json()) as T & { error?: FbError }
    if (!json.error || !isLimit(json.error) || attempt >= 5) return json
    const wait = 30_000 * (attempt + 1)
    console.log(`   throttled (code ${json.error.code}) - waiting ${wait / 1000}s`)
    await sleep(wait)
  }
}

async function main() {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  })
  const { data } = await db.from('ads_cache').select('campaigns').eq('cache_key', 'today_spend').single()
  type C = { id: string; name: string; status: string; stop_time: string | null; lifetime_budget?: string }
  const targets = ((data?.campaigns ?? []) as C[]).filter(
    (c) =>
      c.status === 'ACTIVE' &&
      c.stop_time?.startsWith(FROM) &&
      (Number.parseInt(c.lifetime_budget ?? '0', 10) || 0) > 0,
  )
  console.log(`${targets.length} active lifetime campaigns end on ${FROM} per cache; +${DAYS} days; ${APPLY ? 'APPLY' : 'dry run'}`)

  const result = { moved: 0, alreadyMoved: 0, failed: [] as string[] }
  for (const c of targets) {
    const live = await graph<{ stop_time?: string }>(`${c.id}?fields=stop_time`)
    if (live.error) {
      result.failed.push(`${c.name}: read failed - ${live.error.message}`)
      continue
    }
    if (!live.stop_time?.startsWith(FROM)) {
      result.alreadyMoved += 1
      continue
    }
    const newEnd = new Date(new Date(live.stop_time).getTime() + DAYS * 86_400_000)
    const sets = await graph<{ data?: { id: string }[] }>(`${c.id}/adsets?fields=id&limit=100`)
    if (sets.error || !sets.data || sets.data.length === 0) {
      result.failed.push(`${c.name}: ad set list failed - ${sets.error?.message ?? 'no ad sets'}`)
      continue
    }
    if (!APPLY) {
      console.log(`would move ${c.name}: ${sets.data.length} ad set(s) -> ${newEnd.toISOString()}`)
      continue
    }
    let ok = true
    for (const s of sets.data) {
      const w = await graph<{ success?: boolean }>(s.id, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ end_time: newEnd.toISOString() }),
      })
      if (w.error) {
        ok = false
        result.failed.push(`${c.name}: ad set ${s.id} - ${w.error.message}`)
        break
      }
      await sleep(1_500)
    }
    if (!ok) continue
    // Read back - the campaign date is what the wall shows
    let confirmed = ''
    for (let i = 0; i < 3; i += 1) {
      if (i > 0) await sleep(2_000)
      const after = await graph<{ stop_time?: string }>(`${c.id}?fields=stop_time`)
      confirmed = after.stop_time ?? ''
      if (confirmed && new Date(confirmed).getTime() >= newEnd.getTime() - 60_000) break
    }
    if (confirmed && new Date(confirmed).getTime() >= newEnd.getTime() - 60_000) {
      result.moved += 1
      console.log(`moved ${c.name} -> ${confirmed}`)
    } else {
      result.failed.push(`${c.name}: ad sets written but campaign still ends ${confirmed || '?'}`)
    }
    await sleep(4_000)
  }
  console.log(JSON.stringify(result, null, 1))
}

main().catch((e) => {
  console.error('FAILED', e instanceof Error ? e.message : e)
  process.exit(1)
})
