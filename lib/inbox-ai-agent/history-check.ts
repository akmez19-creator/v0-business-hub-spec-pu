import 'server-only'
import { isDeepStrictEqual } from 'node:util'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { latestRunRequestsCancellation } from '@/lib/inbox/cancellation-review'
import { salesView } from '@/lib/recruitment/sales-guard'

type Snapshot = { messages: LeadMessage[]; readVersion: string | null }

// The extended read can only narrow the original Sales context. Keep the
// previous raw row limits for prompts, phone, addresses and amendments.
export function recentSnapshot(channel: string, history: Snapshot): Snapshot {
  const max = channel === 'messenger' ? 500 : 100
  return { readVersion: history.readVersion, messages: history.messages.slice(-max) }
}

// Extend an unfinished exchange, but do not carry an old enquiry through a
// long break. The old window is always checked, even when dates are absent.
function continuous(history: LeadMessage[], recent: LeadMessage[], maxGapMs: number) {
  const boundary = history.length - recent.length
  if (!boundary || !recent.length) return recent
  const newest = Date.parse(recent.at(-1)?.createdAt ?? '')
  let start = boundary
  while (start > 0) {
    const age = newest - Date.parse(history[start - 1].createdAt ?? '')
    if (!Number.isFinite(age) || age < 0 || age > maxGapMs) break
    start--
  }
  return start === boundary ? recent : history.slice(start)
}

export function cancellationInHistory(history: LeadMessage[], recent: LeadMessage[]) {
  // The existing check stops at a business reply. Do not carry older
  // cancellations through a different delivery or a closed conversation.
  return latestRunRequestsCancellation(continuous(history, recent, 24 * 60 * 60_000))
}

export function salesHistoryView(history: LeadMessage[], recent: LeadMessage[]) {
  const current = salesView(recent)
  if (current.held) return current
  const context = continuous(history, recent, 7 * 24 * 60 * 60_000)
  if (context === recent) return current
  const extended = salesView(context)
  if (extended.held) return { held: true, messages: [] }
  const allowed = new Set(extended.messages)
  return { held: false, messages: current.messages.filter(m => allowed.has(m)) }
}

// Compare the original snapshots, never the reduced draft. An edit to an
// earlier message or a newer WhatsApp revision invalidates the draft even
// when the newest message id and text are unchanged.
export function sameHistory(before: Snapshot, after: Snapshot) {
  return before.readVersion === after.readVersion && isDeepStrictEqual(before.messages, after.messages)
}
