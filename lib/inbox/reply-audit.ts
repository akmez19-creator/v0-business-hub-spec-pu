import type { OrderDraft } from '@/components/inbox/quick-order-panel'

/**
 * What an agent did at the moment of sending, measured against what the AI
 * proposed for the same turn. One row per send; the admin reads them to see
 * where "draft, verify, send" still needs a human hand.
 *
 * Pure helpers only: the composer classifies on the client, the send routes
 * validate the payload, the review page diffs the texts. The database write
 * lives in reply-audit-store.ts.
 */
export type ReplyOrigin = 'ai' | 'ai_edited' | 'ai_replaced' | 'manual' | 'order_link'
export type ReplyOrderAction = 'none' | 'created' | 'amended'
export type ReplyAmendment = { field: string; from: string; to: string }

export const REPLY_ORIGINS: readonly ReplyOrigin[] = ['ai', 'ai_edited', 'ai_replaced', 'manual', 'order_link']
export const REPLY_ORDER_ACTIONS: readonly ReplyOrderAction[] = ['none', 'created', 'amended']

export const ORIGIN_LABELS: Record<ReplyOrigin, string> = {
  ai: 'AI draft sent as-is',
  ai_edited: 'AI draft edited',
  ai_replaced: 'AI draft replaced',
  manual: 'Typed without a draft',
  order_link: 'Order link',
}

/** The Quick Order fields worth comparing between the AI and the agent. */
export const AUDITED_ORDER_FIELDS = ['customerName', 'contact1', 'contact2', 'region', 'productId', 'qty', 'deliveryDate', 'notes', 'salesType'] as const
export type AuditedOrderField = (typeof AUDITED_ORDER_FIELDS)[number]
export type AuditedOrder = Partial<Record<AuditedOrderField, string | number>>

export const ORDER_FIELD_LABELS: Record<AuditedOrderField, string> = {
  customerName: 'Name',
  contact1: 'Phone',
  contact2: 'Phone 2',
  region: 'Locality',
  productId: 'Product',
  qty: 'Qty',
  deliveryDate: 'Delivery date',
  notes: 'Notes',
  salesType: 'Type',
}

export type ReplyAudit = {
  customerName: string | null
  /** The last customer message the agent was answering. */
  customerText: string | null
  business: string | null
  aiDraft: string | null
  aiNotice: string | null
  aiError: string | null
  origin: ReplyOrigin
  /** Word overlap between draft and sent text, 0-100; null without a draft. */
  similarity: number | null
  orderAction: ReplyOrderAction
  salesType: string | null
  aiOrder: AuditedOrder | null
  sentOrder: AuditedOrder | null
  /** Quick Order fields the agent set by hand. */
  touchedFields: string[]
  amendments: ReplyAmendment[] | null
  hasAttachment: boolean
}

const WORD = /[\p{L}\p{N}]+/gu

export function words(text: string): string[] {
  return text.toLowerCase().match(WORD) ?? []
}

/** Sorensen-Dice over word multisets, 0-100. Two empty texts count as identical. */
export function textSimilarity(a: string, b: string): number {
  const wa = words(a)
  const wb = words(b)
  if (!wa.length && !wb.length) return 100
  if (!wa.length || !wb.length) return 0
  const counts = new Map<string, number>()
  for (const w of wa) counts.set(w, (counts.get(w) ?? 0) + 1)
  let shared = 0
  for (const w of wb) {
    const n = counts.get(w) ?? 0
    if (n > 0) {
      shared++
      counts.set(w, n - 1)
    }
  }
  return Math.round((200 * shared) / (wa.length + wb.length))
}

/** Below this overlap the agent did not edit the draft, they wrote their own message. */
export const EDIT_THRESHOLD = 40

export function classifyReplyOrigin(input: { draftOrigin: 'manual' | 'ai' | 'order'; aiDraft: string | null; sentText: string }): { origin: ReplyOrigin; similarity: number | null } {
  if (input.draftOrigin === 'order') return { origin: 'order_link', similarity: null }
  const draft = input.aiDraft?.trim() ?? ''
  if (!draft) return { origin: 'manual', similarity: null }
  const sent = input.sentText.trim()
  // Punctuation and spacing are not a correction worth reviewing.
  if (words(draft).join(' ') === words(sent).join(' ')) return { origin: 'ai', similarity: 100 }
  const similarity = textSimilarity(draft, sent)
  return { origin: similarity >= EDIT_THRESHOLD ? 'ai_edited' : 'ai_replaced', similarity }
}

/** Keep only the fields that carry a value; '' and null mean "not stated". */
export function auditedOrder(order: Partial<OrderDraft> | null | undefined): AuditedOrder | null {
  if (!order) return null
  const out: AuditedOrder = {}
  let any = false
  for (const key of AUDITED_ORDER_FIELDS) {
    const value = order[key]
    if (value === undefined || value === null || value === '') continue
    out[key] = typeof value === 'number' ? value : String(value)
    any = true
  }
  return any ? out : null
}

/** Fields where the agent's order differs from what the AI read, with both values. */
export function orderFieldDiffs(ai: AuditedOrder | null, sent: AuditedOrder | null): { field: AuditedOrderField; ai: string | number | null; sent: string | number | null }[] {
  if (!ai && !sent) return []
  const diffs: { field: AuditedOrderField; ai: string | number | null; sent: string | number | null }[] = []
  for (const field of AUDITED_ORDER_FIELDS) {
    const a = ai?.[field] ?? null
    const s = sent?.[field] ?? null
    if (String(a ?? '').trim().toLowerCase() === String(s ?? '').trim().toLowerCase()) continue
    diffs.push({ field, ai: a, sent: s })
  }
  return diffs
}

export type DiffPart = { kind: 'same' | 'removed' | 'added'; text: string }

/** Word-level diff (LCS) of the draft against what was sent, for display. */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.trim().split(/\s+/).filter(Boolean).slice(0, 400)
  const b = after.trim().split(/\s+/).filter(Boolean).slice(0, 400)
  const n = a.length
  const m = b.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }
  const parts: DiffPart[] = []
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = parts[parts.length - 1]
    if (last && last.kind === kind) last.text += ' ' + text
    else parts.push({ kind, text })
  }
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push('same', a[i])
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push('removed', a[i++])
    } else {
      push('added', b[j++])
    }
  }
  while (i < n) push('removed', a[i++])
  while (j < m) push('added', b[j++])
  return parts
}

function str(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() ? value.slice(0, max) : null
}

function parseOrder(value: unknown): AuditedOrder | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const out: AuditedOrder = {}
  let any = false
  for (const key of AUDITED_ORDER_FIELDS) {
    const v = source[key]
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = v
      any = true
    } else if (typeof v === 'string' && v.trim()) {
      out[key] = v.slice(0, 500)
      any = true
    }
  }
  return any ? out : null
}

/** Validates what the composer posted alongside a send; null when it is not an audit at all. */
export function parseReplyAudit(input: unknown): ReplyAudit | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  if (!REPLY_ORIGINS.includes(o.origin as ReplyOrigin)) return null
  const amendments = Array.isArray(o.amendments)
    ? o.amendments
        .filter((a): a is Record<string, unknown> => Boolean(a) && typeof a === 'object' && typeof (a as Record<string, unknown>).field === 'string')
        .slice(0, 20)
        .map((a) => ({ field: String(a.field).slice(0, 50), from: String(a.from ?? '').slice(0, 300), to: String(a.to ?? '').slice(0, 300) }))
    : null
  return {
    customerName: str(o.customerName, 200),
    customerText: str(o.customerText, 2000),
    business: str(o.business, 100),
    aiDraft: str(o.aiDraft, 4000),
    aiNotice: str(o.aiNotice, 500),
    aiError: str(o.aiError, 1000),
    origin: o.origin as ReplyOrigin,
    similarity: typeof o.similarity === 'number' && Number.isFinite(o.similarity) ? Math.max(0, Math.min(100, Math.round(o.similarity))) : null,
    orderAction: REPLY_ORDER_ACTIONS.includes(o.orderAction as ReplyOrderAction) ? (o.orderAction as ReplyOrderAction) : 'none',
    salesType: str(o.salesType, 50),
    aiOrder: parseOrder(o.aiOrder),
    sentOrder: parseOrder(o.sentOrder),
    touchedFields: Array.isArray(o.touchedFields) ? o.touchedFields.filter((f): f is string => typeof f === 'string').slice(0, 20) : [],
    amendments: amendments && amendments.length ? amendments : null,
    hasAttachment: o.hasAttachment === true,
  }
}
