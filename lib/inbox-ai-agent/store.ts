import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { todayInMauritius } from '@/lib/business-date'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { isProviderHold, PROVIDER_RETRY_AFTER_MS, type ProviderHold } from './provider-retry'
import {
  AI_AGENT_BUSINESSES, AiAgentError, defaultConfig, isBusinessCode, PRESENCE_WINDOW_MS, REPLY_WINDOW_MS,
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

const RETRY_FIELDS = 'id, business, channel, thread_key, inbound_message_id, inbound_at, decision, reason, reason_detail, decided_at, retry_requested_at, retry_requested_by, delivery_id, provider_message_id, audit_id, order, flagged_at, flagged_by, followup'
const RECOVERY_NOTE = 'Recovery started. Verify the conversation and orders before retrying if this does not finish.'
type RetryDb = ReturnType<typeof createAdminClient>

function automaticProviderHold(row: Row, now: number): boolean {
  const inbound = Date.parse(str(row.inbound_at) ?? '')
  const decision = Date.parse(str(row.decided_at) ?? '')
  if (!Number.isFinite(inbound) || inbound > now || now - inbound >= REPLY_WINDOW_MS ||
      !Number.isFinite(decision) || decision > now || decision < inbound) return false
  if (!isProviderHold({ decision: String(row.decision), reason: str(row.reason), reasonDetail: str(row.reason_detail) })) return false
  if (row.retry_requested_at !== null || row.retry_requested_by !== null || row.flagged_at !== null || row.flagged_by !== null ||
      row.delivery_id !== null || row.provider_message_id !== null || row.audit_id !== null || row.order !== null) return false
  const followup = row.followup as ActionFollowup | null
  return !followup || (!followup.agentSteppedInAt && !followup.agentText && !followup.agentOrder &&
    (!followup.agentOrderAction || followup.agentOrderAction === 'none') && !followup.customerRepliedAt)
}

function readRetryRows(build: Parameters<typeof fetchAll<Row>>[0]): Promise<Row[]> {
  return fetchAll<Row>(async (from, to) => {
    const page = await build(from, to)
    if (page.error || !Array.isArray(page.data)) throw new Error('Provider recovery lookup unavailable')
    return page
  })
}

/** Leave explicit one-shot releases on their existing path. Automatic retries must
 * have no order, send, staff intervention or subsequent audit for the same turn. */
export async function providerHolds(threadKeys: string[], hasScheduledReleases = false): Promise<ProviderHold[]> {
  if (!threadKeys.length) return []
  const db = createAdminClient()
  const now = Date.now()
  const since = new Date(now - REPLY_WINDOW_MS).toISOString()
  const keys = [...new Set(threadKeys)]
  const out: ProviderHold[] = []
  for (let i = 0; i < keys.length; i += 150) {
    const batch = keys.slice(i, i + 150)
    const rows = await readRetryRows((from, to) => db.from('inbox_ai_agent_actions').select(RETRY_FIELDS)
      .in('thread_key', batch).in('decision', ['held', 'failed']).gte('inbound_at', since)
      .or('reason.in.(standby_model,no_draft),retry_requested_at.not.is.null').order('id').range(from, to)).catch(() => null)
    if (!rows) {
      // Aborting here preserves scheduled one-shot releases. Otherwise the
      // rest of the queue can still proceed without these automatic retries.
      if (hasScheduledReleases) throw new Error('Released action lookup unavailable')
      console.warn('[ai-agent] Action lookup unavailable. Leaving provider holds untouched.')
      continue
    }
    const releases = rows.filter(row => row.decision === 'held' && row.retry_requested_at != null &&
      (RELEASABLE_HOLD_REASONS as readonly string[]).includes(String(row.reason)))
    const automatic = rows.filter(row => automaticProviderHold(row, now))
    const latestAudit = new Map<string, number>()
    if (automatic.length) {
      const threads = [...new Set(automatic.map(row => String(row.thread_key)))]
      const audits = await readRetryRows((from, to) => db.from('inbox_reply_audits').select('id, thread_key, created_at')
        .in('thread_key', threads).gte('created_at', since).order('id').range(from, to)).catch(() => null)
      if (!audits) {
        console.warn('[ai-agent] Reply audit lookup unavailable. Leaving provider holds untouched.')
        automatic.length = 0
      }
      for (const audit of audits ?? []) {
        const key = String(audit.thread_key)
        latestAudit.set(key, Math.max(latestAudit.get(key) ?? 0, Date.parse(String(audit.created_at))))
      }
    }
    for (const row of [...releases, ...automatic]) {
      const released = row.retry_requested_at != null
      const threadKey = String(row.thread_key)
      if (!released && !(Date.parse(String(row.inbound_at)) > (latestAudit.get(threadKey) ?? 0))) continue
      out.push({ id: Number(row.id), threadKey, inboundMessageId: String(row.inbound_message_id), decidedAt: str(row.decided_at),
        requestedAt: str(row.retry_requested_at), inboundAt: str(row.inbound_at), decision: row.decision as 'held' | 'failed', released })
    }
  }
  return out
}

// No claim token is accepted from the caller. A pass has to own this exact
// object and the database must still contain the timestamp it won.
const retryLeases = new WeakMap<ProviderHold, string>()

async function commentStillWaiting(db: RetryDb, row: Row): Promise<boolean> {
  if (row.channel !== 'comment') return true
  const id = String(row.inbound_message_id)
  const business = AI_AGENT_BUSINESSES.find(b => b.code === row.business)
  if (!business || row.thread_key !== `comment:${id}`) return false
  const [comment, replies] = await Promise.all([
    db.from('page_comments').select('comment_id').eq('comment_id', id).eq('page_id', business.pageId)
      .eq('is_deleted', false).eq('is_hidden', false).eq('from_page', false).is('replied_at', null).is('parent_id', null).maybeSingle(),
    db.from('page_comments').select('comment_id').eq('parent_id', id).eq('from_page', true).limit(1),
  ])
  return !comment.error && comment.data?.comment_id === id && !replies.error && replies.data?.length === 0
}

/** Both before redrafting and immediately before any live effect. Check the
 * inbound time, not the later lease time: a staff reply during the outage wins. */
async function noIntervention(db: RetryDb, row: Row, now: number): Promise<boolean> {
  const key = String(row.thread_key)
  const inbound = String(row.inbound_at)
  const markSince = new Date(Math.floor(Date.parse(inbound) / 1000) * 1000).toISOString()
  const [commentOk, ...blocks] = await Promise.all([
    commentStillWaiting(db, row),
    db.from('inbox_reply_audits').select('id').eq('thread_key', key).gte('created_at', inbound).limit(1),
    db.from('inbox_ai_agent_actions').select('id').eq('thread_key', key).gt('inbound_at', inbound).limit(1),
    db.from('inbox_ai_agent_thread_controls').select('thread_key').eq('thread_key', key).eq('paused', true).limit(1),
    db.from('inbox_ai_agent_presence').select('thread_key').eq('thread_key', key).gte('seen_at', new Date(now - PRESENCE_WINDOW_MS).toISOString()).limit(1),
    db.from('inbox_thread_stars').select('thread_key').eq('thread_key', key).limit(1),
    db.from('inbox_thread_marks').select('thread_key').eq('thread_key', key).gte('marked_at', markSince).limit(1),
  ] as const)
  return commentOk && blocks.every(({ data, error }) => !error && data?.length === 0)
}

async function advanceProviderRetry(hold: ProviderHold, final: boolean): Promise<boolean> {
  try {
    const previous = final ? retryLeases.get(hold) : hold.decidedAt
    if (final) retryLeases.delete(hold)
    const now = Date.now()
    if (hold.released || !previous || !Number.isSafeInteger(hold.id) || !hold.threadKey || !hold.inboundMessageId) return false
    const age = now - Date.parse(previous)
    if (!Number.isFinite(age) || age < 0 || (final ? age >= PROVIDER_RETRY_AFTER_MS : age < PROVIDER_RETRY_AFTER_MS)) return false
    const db = createAdminClient()
    const { data: row, error } = await db.from('inbox_ai_agent_actions').select(RETRY_FIELDS)
      .eq('id', hold.id).eq('thread_key', hold.threadKey).eq('inbound_message_id', hold.inboundMessageId)
      .eq('decided_at', previous).maybeSingle()
    if (error || !row || row.decision !== hold.decision || row.inbound_at !== hold.inboundAt ||
        !automaticProviderHold(row, now) || !(await noIntervention(db, row, now))) return false

    // Compare-and-set. Keep the original verdict and payload during the lease.
    // Before effectful work, disarm automatic retry even if this worker later
    // crashes between the order, channel send and final settlement.
    const update = final
      ? { decision: 'held', reason: 'send_unavailable', reason_detail: RECOVERY_NOTE }
      : { decided_at: new Date(now).toISOString() }
    let write = db.from('inbox_ai_agent_actions').update(update)
      .eq('id', hold.id).eq('thread_key', hold.threadKey).eq('inbound_message_id', hold.inboundMessageId)
      .eq('inbound_at', row.inbound_at).eq('decided_at', previous).eq('decision', row.decision).eq('reason', row.reason)
      .is('retry_requested_at', null).is('retry_requested_by', null).is('flagged_at', null).is('flagged_by', null)
      .is('delivery_id', null).is('provider_message_id', null).is('audit_id', null)
      .or('order.is.null') // The top-level PostgREST parameter "order" controls sorting.
      .is('followup->>agentSteppedInAt', null).is('followup->>agentOrder', null)
      .is('followup->>agentText', null).is('followup->>customerRepliedAt', null)
    write = row.reason_detail === null ? write.is('reason_detail', null) : write.eq('reason_detail', row.reason_detail)
    const action = (row.followup as ActionFollowup | null)?.agentOrderAction
    write = action ? write.eq('followup->>agentOrderAction', action) : write.is('followup->>agentOrderAction', null)
    const result = await write.select('id, decided_at').maybeSingle()
    if (result.error || Number(result.data?.id) !== hold.id || !result.data?.decided_at) return false
    if (!final) retryLeases.set(hold, result.data.decided_at)
    return true
  } catch {
    return false
  }
}

export function claimProviderRetry(hold: ProviderHold): Promise<boolean> {
  return advanceProviderRetry(hold, false)
}

/** Consumes the lease. A second invocation cannot authorize another send. */
export function providerTurnStillWaiting(hold: ProviderHold): Promise<boolean> {
  return advanceProviderRetry(hold, true)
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

/** Consume only the exact manual retry this worker is starting. If another
 * pass already won, or the release was withdrawn and requested again, stop.
 * Keep all other requests available, including work deferred by the budget. */
export async function claimReleasedRetry(hold: ProviderHold): Promise<boolean> {
  if (!hold.released || !hold.requestedAt || hold.decision !== 'held' || !hold.inboundAt ||
      !Number.isSafeInteger(hold.id) || !hold.threadKey || !hold.inboundMessageId) return false
  const now = Date.now()
  const age = now - Date.parse(hold.inboundAt)
  if (!Number.isFinite(age) || age < 0 || age >= REPLY_WINDOW_MS) return false
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_ai_agent_actions').select(RETRY_FIELDS)
    .eq('id', hold.id).eq('thread_key', hold.threadKey).eq('inbound_message_id', hold.inboundMessageId)
    .eq('retry_requested_at', hold.requestedAt).eq('decision', 'held').maybeSingle()
  if (error || !data || data.inbound_at !== hold.inboundAt ||
      !(RELEASABLE_HOLD_REASONS as readonly string[]).includes(data.reason) || !(await noIntervention(db, data, now))) return false
  const result = await db.from('inbox_ai_agent_actions').update({
    retry_requested_at: null, retry_requested_by: null,
    reason: 'send_unavailable', reason_detail: RECOVERY_NOTE,
  }).eq('id', hold.id).eq('thread_key', hold.threadKey).eq('inbound_message_id', hold.inboundMessageId)
    .eq('inbound_at', hold.inboundAt).eq('retry_requested_at', hold.requestedAt)
    .eq('decision', 'held').eq('reason', data.reason)
    .is('delivery_id', null).is('provider_message_id', null).is('audit_id', null)
    .is('flagged_at', null).is('flagged_by', null)
    .select('id').maybeSingle()
  return !result.error && Number(result.data?.id) === hold.id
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
