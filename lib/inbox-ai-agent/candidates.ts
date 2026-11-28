/**
 * The AI agent's queue is the agents' queue: the three channel payloads turned
 * into UnifiedThreads exactly as components/inbox/leads-channel.tsx does it
 * (`all`, lines 249-263), marks and stars merged, then `needsReplyWithin` -
 * the same pure filter behind the inbox's "needs reply · 24h" view. Only
 * threads of the two configured businesses are kept.
 */
import { fromComment, fromMessenger, fromWhatsApp, type UnifiedThread } from '@/lib/inbox/unified'
import { effectiveMark, type ThreadMark } from '@/lib/inbox/thread-marks'
import type { ThreadStar } from '@/lib/inbox/thread-stars'
import { latestActivityAt, needsReplyWithin } from '@/components/inbox/inbox-behavior'
import { stableThreadKey } from '@/components/inbox/inbox-session'
import type { CommentItem } from '@/components/inbox/comments-channel'
import { businessOfThread, REPLY_WINDOW_MS, type AgentBusiness, type AgentConfig, type BusinessCode, type SkipReason } from './contract'
import type { QueuePayloads } from './client'

export type Candidate = { thread: UnifiedThread; business: AgentBusiness; key: string }

/** Every thread waiting on us inside the 24h window, newest first, for our two businesses. */
export function queueThreads(payloads: QueuePayloads, now = Date.now()): Candidate[] {
  const marksByKey = new Map(((payloads.marks.marks ?? []) as ThreadMark[]).map((m) => [m.key, m]))
  const starsByKey = (payloads.stars.stars ?? {}) as Record<string, ThreadStar>
  const all: UnifiedThread[] = [
    ...((payloads.messenger.conversations ?? []) as Parameters<typeof fromMessenger>[0][]).map(fromMessenger).map((thread) => ({ ...thread, key: stableThreadKey(thread) })),
    ...((payloads.whatsapp.contacts ?? []) as Parameters<typeof fromWhatsApp>[0][]).map(fromWhatsApp),
    ...((payloads.comments.comments ?? []) as CommentItem[]).filter((c) => !c.fromPage).map((comment) => fromComment({ ...comment, authorName: comment.from?.name, needsReply: comment.needsReply && !comment.hidden,
      createdTime: latestActivityAt([comment.createdTime, ...comment.replies.map((reply) => reply.createdTime)]) })),
  ].map((thread) => {
    const mark = effectiveMark(marksByKey.get(thread.key), thread.updatedAt)
    const star = starsByKey[thread.key] ?? null
    return mark || star ? { ...thread, ...(mark ? { mark } : {}), ...(star ? { star } : {}) } : thread
  })
  const time = (value: string | null) => { const t = value ? Date.parse(value) : Number.NaN; return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY }
  return all
    .filter((thread) => needsReplyWithin(thread, REPLY_WINDOW_MS, now))
    .map((thread) => ({ thread, business: businessOfThread(thread), key: stableThreadKey(thread) }))
    .filter((c): c is Candidate => c.business !== null)
    .sort((a, b) => time(b.thread.updatedAt) - time(a.thread.updatedAt) || a.key.localeCompare(b.key))
}

export type Selection = {
  /** Threads the pass will draft, newest first, bounded. */
  draft: Candidate[]
  /** Threads an agent paused: recorded as held, never drafted. */
  paused: Candidate[]
  skipped: Partial<Record<SkipReason, number>>
}

export type SelectionInput = {
  candidates: Candidate[]
  configs: Record<BusinessCode, AgentConfig>
  pausedKeys: Set<string>
  /** Thread keys a human has open or opened moments ago. */
  presence: Map<string, string>
  /** `${threadKey}\0${inboundId}` pairs already decided (one verdict per customer turn). */
  decided: Set<string>
  /** Current newest inbound id per thread key, when the list already tells it (comments). */
  inboundIdOf: (c: Candidate) => string | null
  limit: number
}

/**
 * What this pass will look at. Mode and channel are read per business;
 * everything a human is doing (open thread, star) passes for now and leaves
 * the message for the next pass; a paused thread is a verdict and gets a row.
 */
export function selectCandidates(input: SelectionInput): Selection {
  const skipped: Partial<Record<SkipReason, number>> = {}
  const bump = (reason: SkipReason) => { skipped[reason] = (skipped[reason] ?? 0) + 1 }
  const draft: Candidate[] = []
  const paused: Candidate[] = []
  for (const c of input.candidates) {
    const config = input.configs[c.business.code]
    if (!config || config.mode === 'off' || !config.channels[c.thread.channel]) continue
    const inboundId = input.inboundIdOf(c)
    if (inboundId && input.decided.has(`${c.key}\u0000${inboundId}`)) continue
    if (input.pausedKeys.has(c.key)) { paused.push(c); continue }
    if (c.thread.star) { bump('escalated'); continue }
    if (input.presence.has(c.key)) { bump('agent_present'); continue }
    // The list can carry the ad id before the ad's product is resolved; the
    // composer waits 6s for it, a pass simply comes back next minute.
    if (c.thread.adId && !c.thread.product && c.thread.productSource !== 'comment') { bump('ad_pending'); continue }
    if (draft.length < input.limit) draft.push(c)
  }
  return { draft, paused, skipped }
}
