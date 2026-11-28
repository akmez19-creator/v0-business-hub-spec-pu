/**
 * Pure half of the follow-ups: what happened after one AI decision, read from
 * the human sends and customer messages the runtime loaded. Kept apart from
 * followups.ts (server-only) so scripts/check-ai-agent.ts can pin it.
 */
import { EDIT_THRESHOLD, textSimilarity, type AuditedOrder } from '@/lib/inbox/reply-audit'
import type { ActionFollowup, ActionRow } from './contract'

export type AuditLite = { id: number; threadKey: string; createdAt: string; userId: string; sentText: string; orderAction: string | null; sentOrder: AuditedOrder | null; agentName?: string | null }

/** The follow-up for one action, or null when nothing new is known. */
export function measure(action: ActionRow, humanSends: AuditLite[], laterInboundAts: string[], queueUpdatedAt: string | null, now: Date): ActionFollowup | null {
  const at = Date.parse(action.createdAt)
  const customerRepliedAt = (() => {
    const candidates = [
      ...laterInboundAts.filter((iso) => Date.parse(iso) > at),
      ...(queueUpdatedAt && Date.parse(queueUpdatedAt) > at ? [queueUpdatedAt] : []),
    ].sort((a, b) => Date.parse(a) - Date.parse(b))
    return candidates[0] ?? action.followup?.customerRepliedAt ?? null
  })()
  // After a SEND, a human counts as stepping in only when they spoke before the
  // customer came back; answering the customer's next message is the next turn.
  const steppedIn = humanSends
    .filter((s) => Date.parse(s.createdAt) > at && (action.decision !== 'sent' || !customerRepliedAt || Date.parse(s.createdAt) < Date.parse(customerRepliedAt)))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0] ?? null
  const previous = action.followup
  if (!steppedIn && (previous?.customerRepliedAt ?? null) === customerRepliedAt) return null
  const similarity = steppedIn && action.replyText ? textSimilarity(action.replyText, steppedIn.sentText) : null
  return {
    checkedAt: now.toISOString(),
    customerRepliedAt,
    agentSteppedInAt: steppedIn?.createdAt ?? null,
    agentName: steppedIn?.agentName ?? null,
    agentText: steppedIn?.sentText.slice(0, 2000) ?? null,
    similarity,
    sameAsAi: similarity === null ? null : similarity >= EDIT_THRESHOLD,
    agentOrderAction: steppedIn?.orderAction ?? null,
    agentOrder: steppedIn?.sentOrder ?? null,
  }
}
