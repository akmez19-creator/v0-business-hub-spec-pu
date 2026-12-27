/**
 * A hold that says nothing about the customer's message, only about the AI
 * provider at that minute: the main model was out of credit or rate-limited,
 * so the standby model drafted (held for the team to read closely) or no
 * provider answered at all. Once the main model is back, those turns are
 * drafted again as long as the customer is still waiting on them - a credit
 * refill used to leave every one of them with the team (24 Oct: 619 holds,
 * 121 customers never answered).
 *
 * Pure; pinned in scripts/check-ai-agent.ts.
 */
import type { Decision, HoldReason } from './contract'
import type { Candidate } from './candidates'

/** Re-draft a provider hold no sooner than this after it was decided (a probe per pass while the main model is still down). */
export const PROVIDER_RETRY_AFTER_MS = 10 * 60_000

export type ProviderHold = {
  id: number
  threadKey: string
  inboundMessageId: string
  inboundAt?: string | null
  decision?: 'held' | 'failed'
  decidedAt: string | null
  released?: boolean
  requestedAt?: string | null
}

const PROVIDER_FAILURE = /every provider failed|out of credits|no credits|insufficient credits|positive credit balance|at (?:its|their) limit|rate.?limit|quota|Too Many Requests|insufficient_quota/i

/** The row was held for the provider's sake, not the message's. */
export function isProviderHold(row: { decision: Decision | string; reason: HoldReason | string | null; reasonDetail: string | null }): boolean {
  if (row.decision !== 'held' && row.decision !== 'failed') return false
  if (row.reason === 'standby_model') return true
  if (row.reason === 'no_draft') return PROVIDER_FAILURE.test(row.reasonDetail ?? '')
  return false
}

export const holdKey = (threadKey: string, inboundMessageId: string): string => `${threadKey}\u0000${inboundMessageId}`

/**
 * Which provider holds this pass may draft again: old enough, oldest first.
 * The runtime still checks the customer is waiting on that very message.
 */
export function retryableHolds(holds: ProviderHold[], now: number, retryAfterMs = PROVIDER_RETRY_AFTER_MS): ProviderHold[] {
  const age = (h: ProviderHold) => { const t = h.decidedAt ? Date.parse(h.decidedAt) : Number.NaN; return Number.isFinite(t) ? t : 0 }
  return holds
  // A hold a person released is ready at once; provider holds wait out the probe interval.
  .filter((h) => h.released || now - age(h) >= retryAfterMs)
  .sort((a, b) => age(a) - age(b) || a.id - b.id)
}

/**
 * Only schedule candidates already eligible in Leads. Inbox lists do not carry
 * the newest DM's ID, so an already handled chat can otherwise consume one of
 * the first 40 slots on every pass. Use time only to rank the queue. The
 * transcript and the conditional claim must still match the exact message.
 */
export function scheduleProviderRecovery(candidates: Candidate[], due: ProviderHold[], limit: number, currentIds?: ReadonlyMap<string, string>): Candidate[] {
  if (limit <= 0) return []
  const waiting = new Map<string, ProviderHold>()
  for (const hold of due) {
    if (hold.released || !hold.inboundAt) continue
    const current = currentIds?.get(hold.threadKey)
    if (current && current !== hold.inboundMessageId) continue
    const prior = waiting.get(hold.threadKey)
    if (!prior || Date.parse(hold.inboundAt) > Date.parse(prior.inboundAt!)) waiting.set(hold.threadKey, hold)
  }
  const ordinary: Candidate[] = []
  const recovery: { candidate: Candidate; at: number }[] = []
  for (const candidate of candidates) {
    const hold = waiting.get(candidate.key)
    const at = Date.parse(hold?.inboundAt ?? '')
    const current = candidate.thread.channel === 'comment' ? candidate.thread.nativeId : currentIds?.get(candidate.key)
    if (hold && Number.isFinite(at) && (current
      ? hold.inboundMessageId === current
      : Math.floor(at / 1000) === Math.floor(Date.parse(candidate.thread.updatedAt ?? '') / 1000))) {
      recovery.push({ candidate, at })
    } else {
      ordinary.push(candidate)
    }
  }
  // Oldest customer messages expire first. Keep room for new conversations
  // even during a large outage, and use spare capacity for either side.
  recovery.sort((a, b) => a.at - b.at)
  const reserved = Math.min(recovery.length, Math.ceil(limit / 3))
  // Leave most slots for new arrivals. When work spills into another
  // pass, take every fourth ordinary turn from the oldest end. Keep the
  // existing ordering for ties and the reserved provider slots unchanged.
  const slots = limit - reserved
  const fresh = ordinary.slice(0, slots)
  if (ordinary.length > slots && slots >= 2) {
    const time = (c: Candidate) => Date.parse(c.thread.updatedAt ?? '')
    const ordered = [...ordinary].sort((a, b) => time(b) - time(a))
    let newest = 0, oldest = ordered.length - 1
    for (let i = 0; i < slots; i++) {
      const takeOld = (i % 4 === 3 || (slots < 4 && i === slots - 1)) && time(ordered[oldest]) < time(ordered[newest])
      fresh[i] = takeOld ? ordered[oldest--] : ordered[newest++]
    }
  }
  const queue: Candidate[] = []
  let next = 0
  // A busy pass can reach its time budget before its count limit. Put one
  // recovery in the first three workers, then continue at the same ratio.
  for (const [i, candidate] of fresh.entries()) {
    queue.push(candidate)
    if (i % 2 === 1 && next < reserved) queue.push(recovery[next++].candidate)
  }
  while (queue.length < limit && next < recovery.length) queue.push(recovery[next++].candidate)
  return queue
}

/**
 * Whether this pass may spend a draft on a retry right now. Fresh turns run
 * first; once one of them came back from the main model the backlog is
 * drafted freely. Until then a single probe per pass tells the next pass
 * whether the provider is back, instead of one standby draft per held
 * thread per minute.
 */
export function mayRetry(state: { mainModelUp: boolean; probesUsed: number }, maxProbes = 1): boolean {
  return state.mainModelUp || state.probesUsed < maxProbes
}

/**
 * Pass-wide provider state shared by the parallel workers. The first retry is
 * the probe; the others wait for its verdict instead of skipping while it is
 * still in flight, so one good answer frees the whole backlog in that pass.
 */
export type ProviderState = {
  mainModelUp: boolean
  probesUsed: number
  probe: Promise<void> | null
  settleProbe: () => void
}

export function newProviderState(): ProviderState {
  return { mainModelUp: false, probesUsed: 0, probe: null, settleProbe: () => {} }
}

/** Claim the pass's probe slot (true) or report that another worker holds it. */
export function takeProbe(state: ProviderState): boolean {
  if (state.mainModelUp) return true
  if (!mayRetry(state)) return false
  state.probesUsed++
  state.probe = new Promise<void>((resolve) => { state.settleProbe = resolve })
  return true
}

/** Wait for the in-flight probe, then say whether this retry may go ahead. */
export async function awaitProbe(state: ProviderState): Promise<boolean> {
  if (state.probe) await state.probe
  return state.mainModelUp
}

/** A deterministic template or a Gemini draft with a replaced notice is not a recovery signal. */
export function servedByMainModel(assist: { success: boolean; reply?: string | null; notice?: string | null; servedBy?: string | null }): boolean {
  return Boolean(assist.success && assist.reply?.trim() && (assist.servedBy === 'openai' || assist.servedBy === 'gateway'))
}
