import 'server-only'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { PgHistoryStore } from './history-store.mjs'
import { runRecovery } from './history-worker.mjs'
import { enrichMessengerConversation } from '@/lib/messenger/store'
import { META_PAUSE_KEY, metaPausedUntil } from '@/lib/facebook/rate-pause'

/** After Meta lifts a block, catch up slowly for this long: a full-speed backlog is how a block comes straight back. */
const GENTLE_AFTER_PAUSE_MS = 30 * 60 * 1000
const FULL_BUDGET = { maxRequests: 45, maxSteps: 40 }
const GENTLE_BUDGET = { maxRequests: 12, maxSteps: 10 }

/** Server-owned scope/budgets. No browser or request input selects a Page, target or history mode. */
export async function reconcileRecentMessenger() {
  const client = await connectInboxDatabase()
  try {
    // recentCycleMs matches the 60s cron schedule: a thread already complete is not re-read
    // within the same minute, so the budget goes to threads that have never been read.
    const store = new PgHistoryStore(client, { dryRun: false, recentCycleMs: 60_000, reconcileRecentActivity: true })
    const budget = (await pausedRecently(client)) ? GENTLE_BUDGET : FULL_BUDGET
    const result = await runRecovery(store, {
      mode: 'recent', token: process.env.FACEBOOK_ACCESS_TOKEN,
      // Route maxDuration is 60s; ~0.9s per Graph read leaves headroom for the final status query.
      ...budget, maxRunMs: 45_000, lookbackMs: 24 * 60 * 60 * 1000,
    })
    // Names and ad labels are optional. They used to run every minute even while the worker above was
    // paused by Meta, which kept requests flowing into a blocked app for hours (15 Nov).
    if (result.halted !== 'graph_rate_limited' && !(await metaPausedUntil())) {
      await enrichRecoveredThreads(client).catch(() => console.log('[v0] messenger: recovered-thread enrichment deferred'))
    }
    return result
  } finally { await client.end().catch(() => {}) }
}

async function pausedRecently(client: Awaited<ReturnType<typeof connectInboxDatabase>>): Promise<boolean> {
  try {
    const { rows } = await client.query<{ cursor: string | null }>('SELECT cursor FROM inbox_sync_state WHERE key=$1', [META_PAUSE_KEY])
    const until = rows[0]?.cursor ? Date.parse(String((JSON.parse(rows[0].cursor) as { until?: unknown }).until)) : Number.NaN
    return Number.isFinite(until) && Date.now() - until < GENTLE_AFTER_PAUSE_MS
  } catch {
    return false
  }
}

/**
 * Minutes after a thread appears at which its missing name / ad is tried again. Every minute for two hours was
 * 120 requests for one name Meta would not give; this is 9, and the early ones still fill a new thread at once.
 */
const RETRY_AT_MINUTES = new Set([0, 1, 2, 4, 8, 15, 30, 60, 110])

/**
 * The importer writes bare conversation rows (ids only). Give the newest of
 * them the same name + ad enrichment a webhook-born thread gets. Windowed to
 * 2h and capped per run so a name Graph never returns cannot burn the
 * app-wide request budget (error #4) minute after minute.
 */
async function enrichRecoveredThreads(client: Awaited<ReturnType<typeof connectInboxDatabase>>) {
  const { rows } = await client.query<{ page_id: string; psid: string; needs_name: boolean; needs_ad: boolean; age_min: number }>(
    `SELECT c.page_id, c.psid,
       (c.customer_name IS NULL OR c.page_name IS NULL) AS needs_name,
       (c.ad_id IS NULL AND EXISTS (SELECT 1 FROM messenger_ad_refs r
          WHERE r.page_id=c.page_id AND r.sender_id=c.psid AND r.ad_name IS NOT NULL)) AS needs_ad,
       floor(extract(epoch from (now() - c.created_at)) / 60)::int AS age_min
     FROM messenger_conversations c
     WHERE c.created_at > now() - interval '2 hours'
     ORDER BY c.created_at DESC LIMIT 200`)
  const todo = rows.filter(r => (r.needs_name || r.needs_ad) && RETRY_AT_MINUTES.has(r.age_min)).slice(0, 8)
  for (const r of todo) {
    if (await metaPausedUntil()) return
    await enrichMessengerConversation(r.page_id, r.psid, { name: r.needs_name, attribution: r.needs_ad })
  }
}
