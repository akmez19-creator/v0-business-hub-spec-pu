/**
 * AI first. Where the AI Agent is live, a fresh customer message is the AI's to
 * answer: the inbox lists the lead as "AI answering", keeps the composer
 * closed and sends no presence heartbeat, so a person looking at the thread no
 * longer scares the AI off it (that was the parallel work the team saw: the
 * agent clicks, the AI steps back, both wonder who answers). The lead comes to
 * the team the moment the AI holds it, when a person presses "Take over", when
 * it was starred, within the business's hands-off window after that person's
 * own reply, or when the AI has not answered inside the grace period - or has
 * not run at all, so a stalled cron degrades to the inbox as it was before.
 *
 * Pure: the same verdict in every tab, pinned by scripts/check-ai-agent.ts.
 */
import { AI_FIRST_GRACE_MS, businessOfThread, type AgentChannel, type AiLiveMap } from './contract'

export type AiFirstThread = { channel: AgentChannel; pageId: string | null; phoneNumberId?: string | null; updatedAt: string | null; star?: unknown }

export type AiFirstVerdict =
  | 'answering'
  | 'not_waiting'
  | 'not_live'
  | 'held'
  | 'starred'
  | 'taken_over'
  | 'hands_off'
  | 'ai_down'
  | 'late'
  | 'capped'

export type AiFirstInput = {
  thread: AiFirstThread
  /** The customer spoke last and nobody closed the thread (`isWaitingOnUs`). */
  waiting: boolean
  live: AiLiveMap | null | undefined
  /** When the AI last started a pass; null when it never ran. */
  lastPassAt: string | null | undefined
  /** The AI already held the customer's current message. */
  held: boolean
  /** This person pressed "Take over" on the lead. */
  takenOver: boolean
  /** When this person last sent on the thread, judged against the business's hands-off window. */
  lastHumanSendAt?: number | null
  now?: number
}

export function aiFirst(input: AiFirstInput): AiFirstVerdict {
  const now = input.now ?? Date.now()
  if (!input.waiting) return 'not_waiting'
  const business = businessOfThread(input.thread)
  const live = business ? input.live?.[business.code] : null
  if (!live || !live.channels[input.thread.channel]) return 'not_live'
  if (input.held) return 'held'
  if (input.thread.star) return 'starred'
  if (input.takenOver) return 'taken_over'
  if (live.capped) return 'capped'
  if (input.lastHumanSendAt != null && live.handsOffMs > 0 && now - input.lastHumanSendAt < live.handsOffMs) return 'hands_off'
  const lastPass = input.lastPassAt ? Date.parse(input.lastPassAt) : Number.NaN
  if (!Number.isFinite(lastPass) || now - lastPass > AI_FIRST_GRACE_MS) return 'ai_down'
  const asked = input.thread.updatedAt ? Date.parse(input.thread.updatedAt) : Number.NaN
  if (!Number.isFinite(asked) || now - asked > AI_FIRST_GRACE_MS) return 'late'
  return 'answering'
}

/** Is any channel of any business live - i.e. does the AI-first rule apply anywhere? */
export function anyLive(live: AiLiveMap | null | undefined): boolean {
  return Boolean(live && Object.values(live).some((b) => Object.values(b.channels).some(Boolean)))
}
