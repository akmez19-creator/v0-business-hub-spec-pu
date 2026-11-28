import { generateText, Output } from 'ai'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/server'
import { cronAuthorization } from '@/lib/messenger/recovery/cron-auth.mjs'
import { loadConfirmationTv, readCallActivity, RECAP_KEY } from '@/lib/confirmation-tv-server'
import { RECAP_INTERVAL_MS, ISSUE_LABELS, type ConfirmationRecap, type IssueKey } from '@/lib/confirmation-tv'

export const runtime = 'nodejs'
export const maxDuration = 45
const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request) {
  const auth = cronAuthorization(request.headers.get('authorization'), process.env.CRON_SECRET)
  if (auth !== 'authorized') return Response.json({ error: auth === 'unconfigured' ? 'Schedule not configured' : 'Unauthorized' }, { status: auth === 'unconfigured' ? 503 : 401, headers })
  if (new URL(request.url).search) return Response.json({ error: 'Parameters are not accepted' }, { status: 400, headers })
  try {
    const now = Date.now()
    const end = new Date(Math.floor(now / RECAP_INTERVAL_MS) * RECAP_INTERVAL_MS).toISOString()
    const start = new Date(Date.parse(end) - RECAP_INTERVAL_MS).toISOString()
    const db = createAdminClient()
    const tv = await loadConfirmationTv(db, now)
    if (tv.recap && tv.recap.end >= end) return Response.json({ success: true, alreadyCurrent: true }, { headers })
    const activity = await readCallActivity(db, start, end)
    const counts = Object.values(activity.outcomes).reduce((a, b) => a + b, 0)
    const top = (Object.entries(tv.queue.issues) as [IssueKey, number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0]
    const recap: ConfirmationRecap = {
      start, end, ...activity, source: 'counts',
      headline: counts ? `${counts} orders had a recorded call result in this period.` : 'No call results recorded in this period.',
      action: tv.queue.issues.dispatch ? 'Ask dispatch to review cancellations that are still open.' : top ? `Largest queue category: ${ISSUE_LABELS[top[0]]} (${top[1]}).` : 'No issue category is currently flagged.',
    }
    if (counts || tv.queue.toCall || tv.queue.issues.dispatch || top) {
      try {
        const { output } = await generateText({
          model: 'openai/gpt-4.1-mini',
          output: Output.object({ schema: z.object({ headline: z.string(), action: z.string() }) }),
          maxOutputTokens: 240,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(18_000),
          system: 'Summarize confirmation-call operations for a TV. Write one short headline and one practical next action. Use only the aggregate facts provided. Reasons are recorded classifications, not verified causes. Queue categories can overlap; activity counts are latest recorded results per order, not a complete call history. Do not speculate or suggest contacting anyone who cancelled. No personal data.',
          prompt: JSON.stringify({ recent: activity, liveQueue: tv.queue }),
        })
        if (output.headline.trim() && output.action.trim()) Object.assign(recap, { headline: output.headline.trim().slice(0, 200), action: output.action.trim().slice(0, 200), source: 'ai' })
      } catch {
        // The wall still gets a factual recap if the model is unavailable.
      }
    }
    // A single private row is shared by every wall; a slower run cannot overwrite a newer recap.
    const { error: seedError } = await db.from('inbox_sync_state').upsert({ key: RECAP_KEY }, { onConflict: 'key', ignoreDuplicates: true })
    if (seedError) throw seedError
    const stamp = new Date().toISOString()
    const { error } = await db.from('inbox_sync_state').update({ cursor: JSON.stringify(recap), last_run_at: end, last_ok_at: stamp, updated_at: stamp }).eq('key', RECAP_KEY).or(`last_run_at.is.null,last_run_at.lt.${end}`)
    if (error) throw error
    return Response.json({ success: true, source: recap.source }, { headers })
  } catch {
    return Response.json({ error: 'Could not refresh confirmation recap' }, { status: 503, headers })
  }
}
