import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * ONE cooldown for every Meta (Graph) caller, shared by all server instances.
 *
 * 15 Nov 2026: the app hit "(#4) Application request limit reached" at 14:53 and Messenger stayed blocked for
 * more than six hours. Meta's limit is a rolling hour, and every request made while blocked still counts. Only
 * the history worker paused; name lookups (every minute), permission checks, Page lookups, sends and the AI
 * kept calling, so the hour never emptied. Each server instance also only knew about its own failures.
 *
 * Now the first app-wide refusal writes a pause that every instance reads, and nothing calls Meta until it
 * ends. The row is the history worker's own (`messenger:recovery:rate-pause:v1`), so both honour each other.
 */
export const META_PAUSE_KEY = 'messenger:recovery:rate-pause:v1'
export const META_PAUSE_MS = 5 * 60 * 1000
const LOCAL_TTL_MS = 10_000
const WRITE_SPACING_MS = 30_000
/** A corrupt or far-future row must not silence the inbox for a day. */
const MAX_PAUSE_MS = 60 * 60 * 1000

/** Refusals that cover the whole app or the token's user. Page, ad-account and other scoped limits are not these. */
const APP_WIDE_CODES = new Set([4, 17])

let local: { until: number; checkedAt: number } | null = null
let lastWriteAt = 0
let client: SupabaseClient | null | undefined

function store(): SupabaseClient | null {
  if (client !== undefined) return client
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  client = url && key
    ? createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
        // Some lookups run inside Next's cache scope; the pause itself must always be read live.
        global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
      })
    : null
  return client
}

export function isAppWideLimit(code: unknown): boolean {
  return typeof code === 'number' && APP_WIDE_CODES.has(code)
}

/** When the pause ends (epoch ms), or null when Meta may be called. A storage failure never blocks a call. */
export async function metaPausedUntil(now = Date.now()): Promise<number | null> {
  if (local && now - local.checkedAt < LOCAL_TTL_MS) return local.until > now ? local.until : null
  // One read per instance at a time, however many requests arrive together.
  reading ??= readStored().finally(() => { reading = null })
  const stored = await reading
  // `local` is read again AFTER the wait: a refusal noted meanwhile must not be overwritten by an older row.
  const until = Math.min(Math.max(local?.until ?? 0, stored), now + MAX_PAUSE_MS)
  local = { until, checkedAt: now }
  return until > now ? until : null
}

/**
 * True while Meta is paused and for a short while after. The AI must not be the first caller once a pause
 * lapses: its probe would be a customer reply, sent after the order is already created. The every-minute
 * history read goes first and re-arms the pause if Meta still refuses.
 */
export async function metaRecentlyPaused(graceMs = 90_000, now = Date.now()): Promise<boolean> {
  await metaPausedUntil(now)
  return (local?.until ?? 0) > now - graceMs
}

let reading: Promise<number> | null = null

async function readStored(): Promise<number> {
  try {
    const db = store()
    if (!db) return 0
    const { data } = await db.from('inbox_sync_state').select('cursor').eq('key', META_PAUSE_KEY).maybeSingle()
    const stored = data?.cursor ? Date.parse(String((JSON.parse(String(data.cursor)) as { until?: unknown }).until)) : Number.NaN
    return Number.isFinite(stored) ? stored : 0
  } catch {
    // Keep what this instance already knows.
    return 0
  }
}

/** Meta refused the app: pause every caller. Only ever extends a pause. Returns when it ends. */
export async function noteMetaRateLimit(now = Date.now(), pauseMs = META_PAUSE_MS): Promise<number> {
  const until = Math.max(local?.until ?? 0, now + pauseMs)
  local = { until, checkedAt: now }
  if (now - lastWriteAt < WRITE_SPACING_MS) return until
  lastWriteAt = now
  try {
    const db = store()
    if (db) {
      const stamp = new Date(now).toISOString()
      await db.from('inbox_sync_state').upsert(
        { key: META_PAUSE_KEY, cursor: JSON.stringify({ until: new Date(until).toISOString(), reason: 'graph_rate_limited' }), last_run_at: stamp, updated_at: stamp },
        { onConflict: 'key' },
      )
    }
  } catch {
    // This instance still pauses; the others learn from their own refusal.
  }
  return until
}

/** For callers that keep their own fetch (AI send checks, ad names): a refusal they receive still pauses everyone. */
export const metaAwareFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init)
  if (!response.ok) {
    const copy = response.clone()
    void copy.json().then((body: unknown) => {
      const code = (body as { error?: { code?: unknown } } | null)?.error?.code
      if (isAppWideLimit(code)) return noteMetaRateLimit()
    }).catch(() => undefined)
  }
  return response
}

/** "21:45" in Mauritius time, for the message an agent reads. */
export function pauseLabel(until: number): string {
  return new Date(until).toLocaleTimeString('en-GB', { timeZone: 'Indian/Mauritius', hour: '2-digit', minute: '2-digit' })
}
