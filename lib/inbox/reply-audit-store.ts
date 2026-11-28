import { createAdminClient } from '@/lib/supabase/server'
import { AUDITED_ORDER_FIELDS, type AuditedOrder, type ReplyAmendment, type ReplyAudit, type ReplyOrderAction, type ReplyOrigin } from './reply-audit'
import { REVIEW_CAUSES, REVIEW_TARGETS, reviewKey, type KeyedSend, type ReplyReview, type ReviewCause, type ReviewTarget } from './reply-review'

export type ReplyAuditChannel = 'messenger' | 'whatsapp' | 'comment'

/**
 * Written after the message has gone out, so a failed insert is logged loudly
 * but can never fail the send it describes. Awaited on purpose: the activity
 * table lost every row for weeks because its inserts were fire-and-forget.
 */
export async function recordReplyAudit(args: { userId: string; channel: ReplyAuditChannel; threadKey: string; sentText: string; audit: ReplyAudit }): Promise<void> {
  const { audit } = args
  try {
    const db = createAdminClient()
    const { error } = await db.from('inbox_reply_audits').insert({
      user_id: args.userId,
      channel: args.channel,
      thread_key: args.threadKey.slice(0, 200),
      business: audit.business,
      customer_name: audit.customerName,
      customer_text: audit.customerText,
      ai_draft: audit.aiDraft,
      ai_notice: audit.aiNotice,
      ai_error: audit.aiError,
      sent_text: args.sentText.slice(0, 4000),
      origin: audit.origin,
      similarity: audit.similarity,
      order_action: audit.orderAction,
      sales_type: audit.salesType,
      ai_order: audit.aiOrder,
      sent_order: audit.sentOrder,
      touched_fields: audit.touchedFields,
      amendments: audit.amendments,
      has_attachment: audit.hasAttachment,
    })
    if (error) console.error('[reply-audit] insert failed:', error.message)
  } catch (err) {
    console.error('[reply-audit] insert failed:', err instanceof Error ? err.message : err)
  }
}

export type ReplyAuditRow = {
  id: number
  createdAt: string
  userId: string
  agent: string
  channel: ReplyAuditChannel
  threadKey: string
  business: string | null
  customerName: string | null
  customerText: string | null
  aiDraft: string | null
  aiNotice: string | null
  aiError: string | null
  sentText: string
  origin: ReplyOrigin
  similarity: number | null
  orderAction: ReplyOrderAction
  salesType: string | null
  aiOrder: AuditedOrder | null
  sentOrder: AuditedOrder | null
  touchedFields: string[]
  amendments: ReplyAmendment[] | null
  hasAttachment: boolean
  /** The AI's explanation of this send (reply-review.ts); null until reviewed. */
  review: ReplyReview | null
  reviewedAt: string | null
  /** When an admin marked this intervention as dealt with; null while it is still open. */
  solvedAt: string | null
  /** Display name of who marked it solved. */
  solvedBy: string | null
  solvedNote: string | null
}

export type ReplyAuditLoad = {
  rows: ReplyAuditRow[]
  /** Catalogue names for every product id that appears in an AI or agent order. */
  productNames: Record<string, string>
  /** Every agent with at least one send in the period, for the filter. */
  agents: { id: string; name: string }[]
  truncated: boolean
}

const MAX_ROWS = 3000

export async function loadReplyAudits(filter: { fromIso: string; toIso: string; userId?: string | null }): Promise<ReplyAuditLoad> {
  const db = createAdminClient()
  let query = db
    .from('inbox_reply_audits')
    .select('*')
    .gte('created_at', filter.fromIso)
    .lt('created_at', filter.toIso)
    .order('created_at', { ascending: false })
    .limit(MAX_ROWS)
  if (filter.userId) query = query.eq('user_id', filter.userId)
  const { data, error } = await query
  if (error) {
    console.error('[reply-audit] load failed:', error.message)
    return { rows: [], productNames: {}, agents: [], truncated: false }
  }
  const raw = (data ?? []) as Record<string, unknown>[]

  const userIds = Array.from(new Set(raw.map((r) => String(r.user_id))))
  const profileIds = new Set(userIds)
  const productIds = new Set<string>()
  for (const r of raw) {
    if (typeof r.solved_by === 'string' && r.solved_by) profileIds.add(r.solved_by)
    for (const order of [r.ai_order, r.sent_order] as (AuditedOrder | null)[]) {
      const id = order?.productId
      if (typeof id === 'string' && id) productIds.add(id)
    }
  }

  const [profiles, products] = await Promise.all([
    profileIds.size ? db.from('profiles').select('id, name, email').in('id', Array.from(profileIds)) : Promise.resolve({ data: [] as { id: string; name: string | null; email: string | null }[] }),
    productIds.size ? db.from('products').select('id, name').in('id', Array.from(productIds)) : Promise.resolve({ data: [] as { id: string; name: string | null }[] }),
  ])
  const agentName = new Map<string, string>()
  for (const p of (profiles.data ?? []) as { id: string; name: string | null; email: string | null }[]) {
    agentName.set(p.id, p.name?.trim() || p.email?.split('@')[0] || p.id.slice(0, 8))
  }
  const productNames: Record<string, string> = {}
  for (const p of (products.data ?? []) as { id: string; name: string | null }[]) productNames[p.id] = p.name ?? p.id

  const rows: ReplyAuditRow[] = raw.map((r) => ({
    id: Number(r.id),
    createdAt: String(r.created_at),
    userId: String(r.user_id),
    agent: agentName.get(String(r.user_id)) ?? String(r.user_id).slice(0, 8),
    channel: r.channel as ReplyAuditChannel,
    threadKey: String(r.thread_key),
    business: (r.business as string | null) ?? null,
    customerName: (r.customer_name as string | null) ?? null,
    customerText: (r.customer_text as string | null) ?? null,
    aiDraft: (r.ai_draft as string | null) ?? null,
    aiNotice: (r.ai_notice as string | null) ?? null,
    aiError: (r.ai_error as string | null) ?? null,
    sentText: String(r.sent_text ?? ''),
    origin: r.origin as ReplyOrigin,
    similarity: typeof r.similarity === 'number' ? r.similarity : null,
    orderAction: (r.order_action as ReplyOrderAction) ?? 'none',
    salesType: (r.sales_type as string | null) ?? null,
    aiOrder: pickOrder(r.ai_order),
    sentOrder: pickOrder(r.sent_order),
    touchedFields: Array.isArray(r.touched_fields) ? (r.touched_fields as string[]) : [],
    amendments: Array.isArray(r.amendments) ? (r.amendments as ReplyAmendment[]) : null,
    hasAttachment: r.has_attachment === true,
    review: pickReview(r.review),
    reviewedAt: (r.reviewed_at as string | null) ?? null,
    solvedAt: (r.solved_at as string | null) ?? null,
    solvedBy: typeof r.solved_by === 'string' && r.solved_by ? (agentName.get(r.solved_by) ?? r.solved_by.slice(0, 8)) : null,
    solvedNote: (r.solved_note as string | null) ?? null,
  }))

  const agents = userIds
    .map((id) => ({ id, name: agentName.get(id) ?? id.slice(0, 8) }))
    .sort((a, b) => a.name.localeCompare(b.name))

  return { rows, productNames, agents, truncated: raw.length >= MAX_ROWS }
}

/**
 * Mark sends as solved (the system change behind them is made) or reopen
 * them. Returns how many rows changed. Solving stamps who and when so the
 * card can say it; reopening clears all three. A shipped fix passes no person
 * and the moment it went live as `at`.
 */
export async function setReplyAuditsSolved(input: { ids: number[]; solved: boolean; userId: string | null; at?: string | null; note?: string | null; ref?: string | null }): Promise<number> {
  if (!input.ids.length) return 0
  const db = createAdminClient()
  const patch = input.solved
    ? { solved_at: input.at ?? new Date().toISOString(), solved_by: input.userId, solved_note: input.note?.trim() || null, solved_ref: input.ref ?? null }
    : { solved_at: null, solved_by: null, solved_note: null, solved_ref: null }
  let updated = 0
  // A plan action can cover a few hundred sends; keep each statement's id list short.
  for (let i = 0; i < input.ids.length; i += 200) {
    const { data, error } = await db.from('inbox_reply_audits').update(patch).in('id', input.ids.slice(i, i + 200)).select('id')
    if (error) throw new Error(`Could not update the sends: ${error.message}`)
    updated += data?.length ?? 0
  }
  return updated
}

/** Reopen exactly the sends one plan action solved, whatever period they fell in. */
export async function reopenReplyAuditsByRef(ref: string): Promise<number> {
  const db = createAdminClient()
  const { data, error } = await db
    .from('inbox_reply_audits')
    .update({ solved_at: null, solved_by: null, solved_note: null, solved_ref: null })
    .eq('solved_ref', ref)
    .select('id')
  if (error) throw new Error(`Could not reopen the sends: ${error.message}`)
  return data?.length ?? 0
}

/**
 * Explained interventions reduced to id, group key and solved state - what a
 * plan action needs to know which sends it covers. Rule-closed sends (cause
 * "none") are never interventions and are left out at the database.
 */
export async function loadKeyedSends(filter: { fromIso: string; toIso: string; userId?: string | null }): Promise<KeyedSend[]> {
  const db = createAdminClient()
  let query = db
    .from('inbox_reply_audits')
    .select('id, created_at, solved_at, solved_ref, review')
    .gte('created_at', filter.fromIso)
    .lte('created_at', filter.toIso)
    .not('review', 'is', null)
    .neq('review->>cause', 'none')
    .order('created_at', { ascending: false })
    .limit(5000)
  if (filter.userId) query = query.eq('user_id', filter.userId)
  const { data, error } = await query
  if (error) throw new Error(`Could not load the explained sends: ${error.message}`)
  const sends: KeyedSend[] = []
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    const review = pickReview(r.review)
    if (!review) continue
    sends.push({
      id: Number(r.id),
      key: reviewKey(review),
      createdAt: new Date(String(r.created_at)).toISOString(),
      solvedAt: r.solved_at ? new Date(String(r.solved_at)).toISOString() : null,
      solvedRef: typeof r.solved_ref === 'string' && r.solved_ref ? r.solved_ref : null,
    })
  }
  return sends
}

function pickReview(value: unknown): ReplyReview | null {
  if (!value || typeof value !== 'object') return null
  const r = value as Record<string, unknown>
  if (!REVIEW_CAUSES.includes(r.cause as ReviewCause) || !REVIEW_TARGETS.includes(r.target as ReviewTarget)) return null
  return {
    cause: r.cause as ReviewCause,
    target: r.target as ReviewTarget,
    why: typeof r.why === 'string' ? r.why : '',
    fix: typeof r.fix === 'string' ? r.fix : '',
    automatable: r.automatable === true,
    severity: typeof r.severity === 'number' && r.severity >= 1 && r.severity <= 5 ? r.severity : null,
    confidence: r.confidence === 'high' || r.confidence === 'low' ? r.confidence : 'medium',
    model: typeof r.model === 'string' ? r.model : 'unknown',
    reviewedAt: typeof r.reviewedAt === 'string' ? r.reviewedAt : '',
  }
}

function pickOrder(value: unknown): AuditedOrder | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const out: AuditedOrder = {}
  let any = false
  for (const key of AUDITED_ORDER_FIELDS) {
    const v = source[key]
    if (typeof v === 'number' || (typeof v === 'string' && v)) {
      out[key] = v
      any = true
    }
  }
  return any ? out : null
}
