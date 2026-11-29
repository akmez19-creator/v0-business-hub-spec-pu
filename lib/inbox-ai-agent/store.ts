import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { todayInMauritius } from '@/lib/business-date'
import { isProviderHold, type ProviderHold } from './provider-retry'
import {
  AI_AGENT_BUSINESSES, AiAgentError, defaultConfig, isBusinessCode,
  type ActionFollowup, type ActionRow, type AgentChannel, type AgentConfig, type AssistSnapshot, type BusinessCode,
  type ConfigPatch, type Decision, type HoldReason, type OrderPlan, type RunRow, type RunSummary, type ThreadControl, type ThreadSignals,
} from './contract'

type Row = Record<string, unknown>

function str(v: unknown): string | null { return typeof v === 'string' ? v : null }
function num(v: unknown): number | null { return typeof v === 'number' && Number.isFinite(v) ? v : null }

function toConfig(row: Row): AgentConfig {
  const base = defaultConfig(row.business as BusinessCode)
  const channels = (row.channels && typeof row.channels === 'object' ? row.channels : {}) as Record<string, unknown>
  return {
    ...base,
    mode: row.mode === 'watch' || row.mode === 'live' ? row.mode : 'off',
    channels: {
      messenger: channels.messenger !== false,
      whatsapp: channels.whatsapp !== false,
      comment: channels.comment !== false,
    },
    orders: row.orders === true,
    maxPerHour: num(row.max_per_hour) ?? base.maxPerHour,
    maxPerDay: num(row.max_per_day) ?? base.maxPerDay,
    handsOffMinutes: num(row.hands_off_minutes) ?? base.handsOffMinutes,
    killedAt: str(row.killed_at),
    updatedAt: str(row.updated_at),
    updatedBy: str(row.updated_by),
  }
}

export async function loadConfigs(): Promise<Record<BusinessCode, AgentConfig>> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_ai_agent_config').select('*')
  if (error) throw new AiAgentError(`config_load_failed: ${error.message}`, 503)
  const out = {} as Record<BusinessCode, AgentConfig>
  for (const b of AI_AGENT_BUSINESSES) out[b.code] = defaultConfig(b.code)
  for (const row of (data ?? []) as Row[]) if (isBusinessCode(row.business)) out[row.business] = toConfig(row)
  return out
}

export async function saveConfig(business: BusinessCode, patch: ConfigPatch, userId: string): Promise<AgentConfig> {
  const db = createAdminClient()
  const update: Row = { updated_by: userId, updated_at: new Date().toISOString() }
  if (patch.mode !== undefined) { update.mode = patch.mode; if (patch.mode !== 'off') { update.killed_at = null; update.killed_by = null } }
  if (patch.channels !== undefined) update.channels = patch.channels
  if (patch.orders !== undefined) update.orders = patch.orders
  if (patch.maxPerHour !== undefined) update.max_per_hour = patch.maxPerHour
  if (patch.maxPerDay !== undefined) update.max_per_day = patch.maxPerDay
  if (patch.handsOffMinutes !== undefined) update.hands_off_minutes = patch.handsOffMinutes
  const { data, error } = await db.from('inbox_ai_agent_config').upsert({ business, ...update }, { onConflict: 'business' }).select('*').single()
  if (error) throw new AiAgentError(`config_save_failed: ${error.message}`, 503)
  return toConfig(data as Row)
}

/** The kill switch: every business to Off at once, remembered as a kill so the page can say so. */
export async function killAll(userId: string): Promise<void> {
  const db = createAdminClient()
  const now = new Date().toISOString()
  for (const b of AI_AGENT_BUSINESSES) {
    const { error } = await db.from('inbox_ai_agent_config').upsert({ business: b.code, mode: 'off', killed_at: now, killed_by: userId, updated_by: userId, updated_at: now }, { onConflict: 'business' })
    if (error) throw new AiAgentError(`kill_failed: ${error.message}`, 503)
  }
}

// ---- actions ---------------------------------------------------------------

export function toAction(row: Row): ActionRow {
  return {
    id: Number(row.id),
    createdAt: String(row.created_at),
    decidedAt: str(row.decided_at),
    business: row.business as BusinessCode,
    channel: row.channel as AgentChannel,
    threadKey: String(row.thread_key),
    customerName: str(row.customer_name),
    inboundMessageId: String(row.inbound_message_id),
    inboundAt: str(row.inbound_at),
    customerText: str(row.customer_text),
    decision: row.decision as Decision,
    reason: (str(row.reason) as HoldReason | null) ?? null,
    reasonDetail: str(row.reason_detail),
    replyText: str(row.reply_text),
    assist: (row.assist as AssistSnapshot | null) ?? null,
    order: (row.order as OrderPlan | null) ?? null,
    deliveryId: str(row.delivery_id),
    providerMessageId: str(row.provider_message_id),
    auditId: num(row.audit_id),
    followup: (row.followup as ActionFollowup | null) ?? null,
    flaggedAt: str(row.flagged_at),
    flaggedBy: str(row.flagged_by),
    flagNote: str(row.flag_note),
  }
}

export type Claim = {
  business: BusinessCode
  channel: AgentChannel
  threadKey: string
  customerName: string | null
  inboundMessageId: string
  inboundAt: string | null
  customerText: string | null
}

/**
 * Take the message: one row per (thread, inbound message id). Null when another
 * pass already has it, which is how overlapping cron and webhook passes stay
 * out of each other's way without a global lock.
 */
export async function claimInbound(claim: Claim): Promise<number | null> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_ai_agent_actions').upsert({
    business: claim.business,
    channel: claim.channel,
    thread_key: claim.threadKey.slice(0, 200),
    customer_name: claim.customerName?.slice(0, 200) ?? null,
    inbound_message_id: claim.inboundMessageId.slice(0, 512),
    inbound_at: claim.inboundAt,
    customer_text: claim.customerText?.slice(0, 2000) ?? null,
    decision: 'pending',
  }, { onConflict: 'thread_key,inbound_message_id', ignoreDuplicates: true }).select('id')
  if (error) throw new AiAgentError(`claim_failed: ${error.message}`, 503)
  const id = (data as Row[] | null)?.[0]?.id
  return id === undefined || id === null ? null : Number(id)
}

/** The message goes back to the queue: a transient condition appeared after the claim. */
export async function releaseClaim(id: number): Promise<void> {
  const db = createAdminClient()
  await db.from('inbox_ai_agent_actions').delete().eq('id', id).eq('decision', 'pending')
}

export type Settlement = {
  decision: Exclude<Decision, 'pending'>
  reason?: HoldReason | null
  reasonDetail?: string | null
  replyText?: string | null
  assist?: AssistSnapshot | null
  order?: OrderPlan | null
  deliveryId?: string | null
  providerMessageId?: string | null
  auditId?: number | null
}

/** Open orders this thread produced (the AI's own bookings), with the numbers they carry. */
export async function linkedOpenOrders(threadKey: string): Promise<Array<{ id: string; code: string | null; contact1: string | null; contact2: string | null; onRound: boolean }>> {
  const db = createAdminClient()
  const { data: actions } = await db.from('inbox_ai_agent_actions').select('delivery_id').eq('thread_key', threadKey).not('delivery_id', 'is', null).order('created_at', { ascending: false }).limit(10)
  const ids = [...new Set((actions ?? []).map((a) => String(a.delivery_id)))]
  if (!ids.length) return []
  const { data } = await db.from('deliveries').select('id, order_code, contact_1, contact_2, status, rider_id, stock_out').in('id', ids).in('status', ['pending', 'assigned'])
  return (data ?? []).map((d) => ({ id: String(d.id), code: (d.order_code as string | null) ?? null, contact1: (d.contact_1 as string | null) ?? null, contact2: (d.contact_2 as string | null) ?? null, onRound: Boolean(d.rider_id) && Boolean(d.stock_out) }))
}

export async function settleAction(id: number, s: Settlement): Promise<void> {
  const db = createAdminClient()
  const { error } = await db.from('inbox_ai_agent_actions').update({
  decision: s.decision,
  // A released hold is spent by its one re-run, whatever the new verdict.
  retry_requested_at: null,
  retry_requested_by: null,
  decided_at: new Date().toISOString(),
    reason: s.reason ?? null,
    reason_detail: s.reasonDetail?.slice(0, 1000) ?? null,
    reply_text: s.replyText?.slice(0, 4000) ?? null,
    assist: s.assist ?? null,
    order: s.order ?? null,
    delivery_id: s.deliveryId ?? null,
    provider_message_id: s.providerMessageId ?? null,
    audit_id: s.auditId ?? null,
  }).eq('id', id)
  if (error) throw new AiAgentError(`settle_failed: ${error.message}`, 503)
}

/** Claims a crashed pass left behind become failures after ten minutes, so the feed never shows a pending forever. */
export async function failStaleClaims(): Promise<number> {
  const db = createAdminClient()
  const cutoff = new Date(Date.now() - 10 * 60_000).toISOString()
  const { data, error } = await db.from('inbox_ai_agent_actions')
    .update({ decision: 'failed', reason: 'no_draft', reason_detail: 'The pass that claimed this message did not finish.', decided_at: new Date().toISOString() })
    .eq('decision', 'pending').lt('created_at', cutoff).select('id')
  if (error) return 0
  return (data ?? []).length
}

export type ActionFilter = {
  sinceIso: string
  business?: BusinessCode | null
  channel?: AgentChannel | null
  decision?: Decision | null
  flagged?: boolean
  limit?: number
}

export async function listActions(filter: ActionFilter): Promise<ActionRow[]> {
  const db = createAdminClient()
  let q = db.from('inbox_ai_agent_actions').select('*').gte('created_at', filter.sinceIso).neq('decision', 'pending').order('created_at', { ascending: false }).limit(filter.limit ?? 200)
  if (filter.business) q = q.eq('business', filter.business)
  if (filter.channel) q = q.eq('channel', filter.channel)
  if (filter.decision) q = q.eq('decision', filter.decision)
  if (filter.flagged) q = q.not('flagged_at', 'is', null)
  const { data, error } = await q
  if (error) throw new AiAgentError(`actions_load_failed: ${error.message}`, 503)
  return ((data ?? []) as Row[]).map(toAction)
}

export async function getAction(id: number): Promise<ActionRow | null> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_ai_agent_actions').select('*').eq('id', id).maybeSingle()
  return data ? toAction(data as Row) : null
}

/**
 * Drafts per business since an instant - the hourly and daily caps. A draft is
 * one model call (about 5,400 tokens of gpt-4.1, measured 11 Oct 2026) whether
 * it was then sent, watched or held, so the caps bound the spend in every mode.
 * Counting sends alone left Watch uncapped: it would have drafted every
 * customer turn of the day - 1,000 to 1,700 of them - while sending nothing.
 */
export async function countDrafts(business: BusinessCode, sinceIso: string): Promise<number> {
  const db = createAdminClient()
  const { count, error } = await db.from('inbox_ai_agent_actions').select('id', { count: 'exact', head: true }).eq('business', business).not('reply_text', 'is', null).gte('created_at', sinceIso)
  if (error) throw new AiAgentError(`count_failed: ${error.message}`, 503)
  return count ?? 0
}

/** Midnight in Mauritius (UTC+4) for the daily cap. */
export function mauritiusDayStartIso(now = new Date()): string {
  const ymd = todayInMauritius(now)
  return new Date(`${ymd}T00:00:00+04:00`).toISOString()
}

/** Decided rows of the last 48h whose follow-up is still open (no agent has spoken yet). */
export async function actionsAwaitingFollowup(sinceIso: string): Promise<ActionRow[]> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_ai_agent_actions').select('*').gte('created_at', sinceIso).in('decision', ['sent', 'watched', 'held']).order('created_at', { ascending: false }).limit(1000)
  if (error) throw new AiAgentError(`followup_load_failed: ${error.message}`, 503)
  return ((data ?? []) as Row[]).map(toAction).filter((a) => !a.followup?.agentSteppedInAt)
}

export async function saveFollowup(id: number, followup: ActionFollowup): Promise<void> {
  const db = createAdminClient()
  await db.from('inbox_ai_agent_actions').update({ followup }).eq('id', id)
}

export async function flagAction(id: number, userId: string, note: string | null): Promise<ActionRow | null> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_ai_agent_actions').update({ flagged_at: new Date().toISOString(), flagged_by: userId, flag_note: note?.slice(0, 500) ?? null }).eq('id', id).select('*').maybeSingle()
  if (error) throw new AiAgentError(`flag_failed: ${error.message}`, 503)
  return data ? toAction(data as Row) : null
}

export async function unflagAction(id: number): Promise<void> {
  const db = createAdminClient()
  await db.from('inbox_ai_agent_actions').update({ flagged_at: null, flagged_by: null, flag_note: null }).eq('id', id)
}

/** Thread keys with a decided row in the window, so one customer turn is never evaluated twice. */
export async function decidedInboundIds(threadKeys: string[]): Promise<Set<string>> {
  if (!threadKeys.length) return new Set()
  const db = createAdminClient()
  const out = new Set<string>()
  for (let i = 0; i < threadKeys.length; i += 200) {
    const { data } = await db.from('inbox_ai_agent_actions').select('thread_key, inbound_message_id').in('thread_key', threadKeys.slice(i, i + 200))
    for (const row of (data ?? []) as Row[]) out.add(`${row.thread_key}\u0000${row.inbound_message_id}`)
  }
  return out
}

/**
 * Holds on these threads that only the provider caused (standby draft, every
 * provider failed), plus holds a person explicitly released for one re-run
 * (retry_requested_at, set from the console after a gate fix). The runtime
 * drafts them again; the verdict settles the same row.
 */
export async function providerHolds(threadKeys: string[]): Promise<ProviderHold[]> {
  if (!threadKeys.length) return []
  const db = createAdminClient()
  const out: ProviderHold[] = []
  for (let i = 0; i < threadKeys.length; i += 200) {
    const { data } = await db.from('inbox_ai_agent_actions')
      .select('id, thread_key, inbound_message_id, decision, reason, reason_detail, decided_at, retry_requested_at')
      .in('thread_key', threadKeys.slice(i, i + 200))
      .in('decision', ['held', 'failed'])
    for (const row of (data ?? []) as Row[]) {
      const released = row.retry_requested_at != null
      if (!released && !isProviderHold({ decision: String(row.decision), reason: (row.reason as string | null) ?? null, reasonDetail: (row.reason_detail as string | null) ?? null })) continue
      out.push({ id: Number(row.id), threadKey: String(row.thread_key), inboundMessageId: String(row.inbound_message_id), decidedAt: (row.decided_at as string | null) ?? null, released })
    }
  }
  return out
}

/**
 * A person releases held turns for one AI re-run - after a gate fix is
 * published, the customers those holds silenced are still waiting (25 Nov: 160
 * "clicked ad is not verified" holds). Only held rows are released, each once;
 * the pass still re-checks the customer is waiting on that exact message.
 */
/**
 * Released holds whose customer message is still inside the reply window, newest
 * first. The pass turns them into candidates of their own: the inbox queue only
 * carries the newest few threads, so on 29 Nov 1,895 released rows sat untouched
 * while every pass re-read the same 17 queue threads ("skipped: claimed").
 */
export async function releasedHolds(input: { sinceIso: string; limit: number }): Promise<Array<{ id: number; threadKey: string; business: BusinessCode }>> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_ai_agent_actions')
    .select('id, thread_key, business, inbound_at, retry_requested_at')
    .eq('decision', 'held').not('retry_requested_at', 'is', null)
    .gte('inbound_at', input.sinceIso)
    .order('inbound_at', { ascending: false }).limit(input.limit)
  return ((data ?? []) as Row[]).map((r) => ({ id: Number(r.id), threadKey: String(r.thread_key), business: r.business as BusinessCode }))
}

/** One attempt per release: the mark is spent whether the turn was drafted, skipped or its thread is gone. */
export async function spendReleases(ids: number[]): Promise<void> {
  if (!ids.length) return
  const db = createAdminClient()
  await db.from('inbox_ai_agent_actions').update({ retry_requested_at: null, retry_requested_by: null }).in('id', ids)
}

/** A release older than the reply window can no longer be answered (WhatsApp closes at 24h): cleared, so the backlog count is honest. */
export async function expireReleases(beforeIso: string): Promise<number> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_ai_agent_actions').update({ retry_requested_at: null, retry_requested_by: null })
    .not('retry_requested_at', 'is', null).lt('inbound_at', beforeIso).select('id')
  return (data ?? []).length
}

/** Holds a code fix can lift: the AI's own reading of the turn. Photos, complaints, paused and agent-owned threads stay with a person. */
export const RELEASABLE_HOLD_REASONS = ['sales_offer_unverified', 'product_unmatched', 'locality_unmatched', 'reply_rejected', 'no_intent', 'open_order_change'] as const

export async function releaseHeldForRetry(input: { reasons: readonly string[]; sinceIso: string; userId: string }): Promise<number> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_ai_agent_actions')
    .update({ retry_requested_at: new Date().toISOString(), retry_requested_by: input.userId })
    .eq('decision', 'held').in('reason', [...input.reasons]).gte('inbound_at', input.sinceIso)
    .is('retry_requested_at', null)
    .select('id')
  if (error) throw new AiAgentError(`release_failed: ${error.message}`, 503)
  return (data ?? []).length
}

/** Our most recent send on each thread, to refuse repeating ourselves. */
export async function lastSentReplies(threadKeys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!threadKeys.length) return out
  const db = createAdminClient()
  for (let i = 0; i < threadKeys.length; i += 200) {
    const { data } = await db.from('inbox_ai_agent_actions').select('thread_key, reply_text, created_at').eq('decision', 'sent').in('thread_key', threadKeys.slice(i, i + 200)).order('created_at', { ascending: false }).limit(1000)
    for (const row of (data ?? []) as Row[]) {
      const key = String(row.thread_key)
      if (!out.has(key) && typeof row.reply_text === 'string') out.set(key, row.reply_text)
    }
  }
  return out
}

/** The AI's recent holds and sends over a window, newest first, for the inbox. */
export async function recentThreadSignals(sinceIso: string): Promise<ThreadSignals> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_ai_agent_actions')
    .select('id, thread_key, decision, reason, reason_detail, reply_text, provider_message_id, created_at, decided_at')
    .gte('created_at', sinceIso).in('decision', ['held', 'sent', 'failed']).order('created_at', { ascending: false }).limit(2000)
  if (error) throw new AiAgentError(`signals_load_failed: ${error.message}`, 503)
  const out: ThreadSignals = { held: {}, sent: {} }
  const newestSeen = new Set<string>()
  for (const row of (data ?? []) as Row[]) {
    const key = String(row.thread_key)
    const at = str(row.decided_at) ?? String(row.created_at)
    if (row.decision === 'sent') {
      ;(out.sent[key] ??= []).push({ id: Number(row.id), at, providerMessageId: str(row.provider_message_id), text: str(row.reply_text) })
    } else if (!newestSeen.has(key) && !out.sent[key]) {
      // Newest first: a hold counts only while nothing newer was sent on the
      // thread. A refused send (Meta blocked the number, 15 Oct) is a hold too:
      // the AI will not try again, so the lead must come to the team now, with
      // Meta's words, not sit under "AI answering" until the grace runs out.
      const failed = row.decision === 'failed'
      out.held[key] = {
        reason: failed ? 'send_unavailable' : ((str(row.reason) as HoldReason | null) ?? null),
        detail: failed ? `The AI's reply was refused: ${str(row.reason_detail) ?? 'send failed'}` : str(row.reason_detail),
        at,
      }
    }
    newestSeen.add(key)
  }
  return out
}

// ---- thread controls & presence --------------------------------------------

export async function listThreadControls(): Promise<ThreadControl[]> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_ai_agent_thread_controls').select('*').eq('paused', true).order('paused_at', { ascending: false }).limit(500)
  if (error) throw new AiAgentError(`controls_load_failed: ${error.message}`, 503)
  const rows = (data ?? []) as Row[]
  const ids = Array.from(new Set(rows.map((r) => str(r.paused_by)).filter((v): v is string => Boolean(v))))
  const names = new Map<string, string>()
  if (ids.length) {
    const { data: profiles } = await db.from('profiles').select('id, name').in('id', ids)
    for (const p of (profiles ?? []) as Row[]) names.set(String(p.id), String(p.name ?? ''))
  }
  return rows.map((r) => ({ threadKey: String(r.thread_key), paused: r.paused === true, pausedBy: str(r.paused_by), pausedByName: str(r.paused_by) ? names.get(String(r.paused_by)) ?? null : null, pausedAt: String(r.paused_at), note: str(r.note) }))
}

export async function pausedThreadKeys(): Promise<Set<string>> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_ai_agent_thread_controls').select('thread_key').eq('paused', true).limit(5000)
  return new Set(((data ?? []) as Row[]).map((r) => String(r.thread_key)))
}

export async function pauseThread(threadKey: string, userId: string, note: string | null): Promise<void> {
  const db = createAdminClient()
  const { error } = await db.from('inbox_ai_agent_thread_controls').upsert({ thread_key: threadKey.slice(0, 200), paused: true, paused_by: userId, paused_at: new Date().toISOString(), note: note?.slice(0, 500) ?? null }, { onConflict: 'thread_key' })
  if (error) throw new AiAgentError(`pause_failed: ${error.message}`, 503)
}

export async function resumeThread(threadKey: string): Promise<void> {
  const db = createAdminClient()
  const { error } = await db.from('inbox_ai_agent_thread_controls').delete().eq('thread_key', threadKey)
  if (error) throw new AiAgentError(`resume_failed: ${error.message}`, 503)
}

export async function touchPresence(threadKey: string, userId: string): Promise<void> {
  const db = createAdminClient()
  await db.from('inbox_ai_agent_presence').upsert({ thread_key: threadKey.slice(0, 200), user_id: userId, seen_at: new Date().toISOString() }, { onConflict: 'thread_key' })
}

/**
 * Threads a person is answering right now: the inbox beats only while that
 * person holds the composer (a held lead, or one they took over). Merely
 * opening a lead the AI is answering sends no heartbeat and leaves no mark
 * here, so a look does not stop the AI - the inbox_open footprint that used to
 * count as presence did exactly that.
 */
export async function humanPresence(args: { presenceSinceIso: string; excludeUserId: string | null }): Promise<Map<string, string>> {
  const db = createAdminClient()
  const out = new Map<string, string>()
  const { data } = await db.from('inbox_ai_agent_presence').select('thread_key, user_id, seen_at').gte('seen_at', args.presenceSinceIso).limit(2000)
  for (const row of ((data ?? []) as Row[])) if (row.user_id !== args.excludeUserId && row.thread_key) out.set(String(row.thread_key), String(row.seen_at))
  return out
}

/** Did a person take this one thread while the AI was drafting? Read right before a live send. */
export async function humanHolds(threadKey: string, sinceIso: string, excludeUserId: string | null): Promise<boolean> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_ai_agent_presence').select('user_id').eq('thread_key', threadKey.slice(0, 200)).gte('seen_at', sinceIso).limit(5)
  return ((data ?? []) as Row[]).some((row) => row.user_id !== excludeUserId)
}

// ---- runs --------------------------------------------------------------------

export async function startRun(trigger: string): Promise<number | null> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_ai_agent_runs').insert({ trigger }).select('id').single()
  return data ? Number((data as Row).id) : null
}

export async function finishRun(id: number | null, summary: RunSummary | null, error: string | null): Promise<void> {
  if (id === null) return
  const db = createAdminClient()
  await db.from('inbox_ai_agent_runs').update({ finished_at: new Date().toISOString(), summary, error: error?.slice(0, 2000) ?? null }).eq('id', id)
}

export async function latestRuns(limit = 5): Promise<RunRow[]> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_ai_agent_runs').select('*').order('started_at', { ascending: false }).limit(limit)
  return ((data ?? []) as Row[]).map((r) => ({ id: Number(r.id), startedAt: String(r.started_at), finishedAt: str(r.finished_at), trigger: String(r.trigger), summary: (r.summary as RunSummary | null) ?? null, error: str(r.error) }))
}

/** A pass is running when its row has no finish and started under five minutes ago. */
export async function runInProgress(): Promise<boolean> {
  const db = createAdminClient()
  const { data } = await db.from('inbox_ai_agent_runs').select('id').is('finished_at', null).gte('started_at', new Date(Date.now() - 5 * 60_000).toISOString()).limit(1)
  return Boolean(data?.length)
}
