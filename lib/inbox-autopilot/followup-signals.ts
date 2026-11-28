import 'server-only'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { AUTOPILOT_BUSINESSES, type BusinessKey } from '@/lib/inbox-autopilot/contract'
import { followupConfig } from '@/lib/inbox-autopilot/followup-runtime'
import { FOLLOWUP_LAST_STEP, dueAt } from '@/lib/inbox-autopilot/followup-schedule'

/**
 * What the re-attack ladder did last on a thread, for the inbox queue chip.
 * Keyed like the inbox thread (`messenger:<pageId>:<psid>` / `whatsapp:<phoneNumberId>:<waId>`).
 */
export type FollowupSignal = {
  step: number
  state: 'sent' | 'sending' | 'unknown' | 'skipped'
  reason: string | null
  /** When the ladder acted (sent_at for a send, else created_at). */
  at: string
  /** Our original message the ladder is chasing. */
  anchorAt: string
  /** Next rung's due time (business hours applied), null after the last rung or a skip. */
  nextAt: string | null
  text: string | null
}

export type FollowupSignals = {
  /** Business code -> the ladder runs for it (own switch or the AI Agent live). */
  on: Record<string, boolean>
  /** Business code -> follow-ups sent today (Mauritius day). */
  sentToday: Record<string, number>
  threads: Record<string, FollowupSignal>
}

const KEYS = Object.keys(AUTOPILOT_BUSINESSES) as BusinessKey[]

export async function recentFollowupSignals(now = new Date()): Promise<FollowupSignals> {
  const db = await connectInboxDatabase()
  try {
    const out: FollowupSignals = { on: {}, sentToday: {}, threads: {} }
    for (const key of KEYS) {
      const cfg = await followupConfig(key, db, now)
      out.on[AUTOPILOT_BUSINESSES[key].code] = cfg.enabled
      out.sentToday[AUTOPILOT_BUSINESSES[key].code] = cfg.sentToday
    }
    const r = await db.query(
      `SELECT DISTINCT ON (channel, owner_id, customer_id)
         channel, owner_id, customer_id, step, state, reason, anchor_at, sent_at, created_at, draft_text
       FROM public.inbox_autopilot_followups
       WHERE created_at > $1::timestamptz - interval '36 hours' AND state IN ('sent','sending','unknown','skipped')
       ORDER BY channel, owner_id, customer_id, created_at DESC, step DESC`,
      [now.toISOString()],
    )
    for (const row of r.rows as Record<string, unknown>[]) {
      const state = String(row.state) as FollowupSignal['state']
      const step = Number(row.step)
      const anchorAt = new Date(String(row.anchor_at)).toISOString()
      const sentLike = state !== 'skipped'
      out.threads[`${row.channel}:${row.owner_id}:${row.customer_id}`] = {
        step, state, reason: typeof row.reason === 'string' ? row.reason : null,
        at: new Date(String(row.sent_at ?? row.created_at)).toISOString(),
        anchorAt,
        nextAt: sentLike && step < FOLLOWUP_LAST_STEP ? new Date(dueAt(anchorAt, step + 1)).toISOString() : null,
        text: typeof row.draft_text === 'string' ? row.draft_text : null,
      }
    }
    return out
  } finally {
    await db.end().catch(() => {})
  }
}
