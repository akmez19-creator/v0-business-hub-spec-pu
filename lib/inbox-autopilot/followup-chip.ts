import { FOLLOWUP_LAST_STEP, LADDER_GRACE_MS, FOLLOWUP_STEPS, dueAt } from '@/lib/inbox-autopilot/followup-schedule'
import type { FollowupSignal } from '@/lib/inbox-autopilot/followup-signals'

/**
 * The "Re-attack" chip on a quiet customer's row: what the ladder sent, what it
 * holds, or when its next rung is due. Pure, so scripts/check-followup-ladder.ts
 * pins every branch. Owner, 15 Oct 2026: "how to know the AI is working and
 * sending re-attacking messages" - the answer lives on the row itself.
 */
export type FollowupChip = { tone: 'sent' | 'planned' | 'stopped'; label: string; title: string }

export type FollowupChipInput = {
  signal: FollowupSignal | null
  /** The ladder runs for this business (own switch or the AI Agent live). */
  ladderOn: boolean
  /** The row's last activity - our last message when the customer is silent. */
  updatedAt: string | null
  now: number
}

const SKIP_LABELS: Record<string, string> = {
  needs_staff: 'left to the team',
  no_anchor: 'nothing to chase',
  order_exists: 'order exists',
  done_in_business_suite: 'done in Business Suite',
  customer_replied: 'client replied',
  messenger_window_closed: 'Messenger window closed',
}

function human(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000))
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 48) return m % 60 >= 30 && h < 6 ? `${h}h${String(m % 60).padStart(2, '0')}` : `${h} h`
  return `${Math.floor(h / 24)} d`
}

export function followupChip(input: FollowupChipInput): FollowupChip | null {
  if (!input.ladderOn) return null
  const moved = input.updatedAt ? Date.parse(input.updatedAt) : Number.NaN
  const s = input.signal
  if (s) {
    const at = Date.parse(s.at)
    // A human (or the customer) wrote after the ladder acted: that signal is history.
    const stale = Number.isFinite(moved) && Number.isFinite(at) && moved - at > 2 * 60_000
    if (!stale) {
      if (s.state === 'skipped') {
        const why = (s.reason && SKIP_LABELS[s.reason]) ?? (s.reason ? s.reason.replace(/_/g, ' ') : 'held')
        return { tone: 'stopped', label: `Re-attack · ${why}`, title: `The AI did not send rung ${s.step} of ${FOLLOWUP_LAST_STEP}: ${why}.` }
      }
      const next = s.nextAt ? Date.parse(s.nextAt) : Number.NaN
      const nextPart = Number.isFinite(next)
        ? (next > input.now ? ` · next in ${human(next - input.now)}` : ' · next due')
        : s.step >= FOLLOWUP_LAST_STEP ? ' · last one' : ''
      return {
        tone: 'sent',
        label: `Re-attack ${s.step}/${FOLLOWUP_LAST_STEP} · ${human(input.now - at)} ago${nextPart}`,
        title: `AI re-attack ${s.step} of ${FOLLOWUP_LAST_STEP} sent ${new Date(at).toLocaleString()}${s.text ? `\n"${s.text}"` : ''}${s.nextAt ? `\nNext: ${new Date(s.nextAt).toLocaleString()}` : ''}`,
      }
    }
  }
  if (!Number.isFinite(moved)) return null
  const age = input.now - moved
  if (age < 0 || age > FOLLOWUP_STEPS[FOLLOWUP_LAST_STEP - 1] + LADDER_GRACE_MS) return null
  const first = dueAt(moved, 1)
  const label = first > input.now ? `Re-attack 1/${FOLLOWUP_LAST_STEP} in ${human(first - input.now)}` : `Re-attack 1/${FOLLOWUP_LAST_STEP} due`
  return { tone: 'planned', label, title: `If the client stays quiet the AI sends a short re-opening message at ${new Date(first).toLocaleString()}, then at 3 h, 6 h and 1 day after your message (never 23:00-08:00).` }
}
