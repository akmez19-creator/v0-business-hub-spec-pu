/**
 * The HTTP calls the composer makes, with the SAME request bodies, built
 * here field for field from the composer's own code:
 *
 *   draft  POST /api/inbox/ai-assist   components/inbox/leads-channel.tsx runAssist()
 *   order  POST /api/extension         components/inbox/quick-order-panel.tsx submit()
 *   amend  POST /api/inbox/order-amendment   components/inbox/quick-order-panel.tsx applyAmendments()
 *   send   POST /api/inbox/send | /whatsapp | /comments   lib/inbox/lead-actions.ts sendLeadReply()
 *   queue  GET  /api/inbox, /api/inbox/whatsapp, /api/inbox/comments, /api/inbox/marks, /api/inbox/stars
 *
 * The body builders are pure and pinned byte-for-byte in scripts/check-ai-agent.ts,
 * so a drift from the composer shows up red. The only deliberate difference is
 * `attachmentsReviewed`: the composer waives unreadable media (the agent sees
 * it), the AI agent does not (a photo or voice note it cannot read is a hold).
 */
import type { UnifiedThread } from '@/lib/inbox/unified'
import type { AssistTurn } from '@/lib/inbox/lead-actions'
import type { ReplyAudit } from '@/lib/inbox/reply-audit'
import { whatsappIdentity, whatsappReplyUnavailable } from '@/lib/inbox/whatsapp-identity'
import type { OrderPlan } from './contract'

export type AgentHttp = { baseUrl: string; cookieHeader: string }

export type HttpResult<T> = { status: number; ok: boolean; body: T }

async function call<T>(http: AgentHttp, path: string, init?: { method?: 'GET' | 'POST'; json?: unknown; timeoutMs?: number }): Promise<HttpResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), init?.timeoutMs ?? 60_000)
  try {
    const res = await fetch(http.baseUrl + path, {
      method: init?.method ?? 'GET',
      headers: { Cookie: http.cookieHeader, Accept: 'application/json', ...(init?.json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
      cache: 'no-store',
      signal: controller.signal,
      redirect: 'manual',
    })
    const text = await res.text()
    let body: unknown = null
    try { body = text ? JSON.parse(text) : null } catch { body = { success: false, error: text.slice(0, 300) || `HTTP ${res.status}` } }
    return { status: res.status, ok: res.ok, body: body as T }
  } finally {
    clearTimeout(timer)
  }
}

// ---- draft -------------------------------------------------------------------

export type AssistOrder = {
  customerName: string
  contact1: string
  contact2: string
  region: string
  productId: string | null
  productName: string
  qty: number
  amount: number
  notes: string
  deliveryDate: string
  salesType: 'sale' | 'exchange' | 'trade_in'
  sourceDeliveryId: string | null
}

export type AssistResponse = {
  quoteDefaultDate?: string
  deliveryOptions?: string[]
  addressReview?: import('@/lib/inbox/address-review').AddressReview
  success: boolean
  error?: string
  code?: string
  reply?: string
  servedBy?: string | null
  notice?: string | null
  specGap?: unknown
  intent?: string
  readyToOrder?: boolean
  pinQuestion?: { adId: string; kind: 'area' | 'landmark' }
  deliveryPinCheck?: { state: 'needs_locality' } | { state: 'ready'; since?: number } | { state: 'review'; detail: string }
  /** The customer asked for a second item on an open order and the reply books it. */
  addition?: boolean
  missing?: string[]
  afterSales?: boolean
  salesScope?: import('./sales-policy').SalesScope
  order?: AssistOrder
  unmatched?: { product: string | null; locality: string | null } | null
}

/** leads-channel.tsx runAssist(): the WhatsApp and Messenger/comment bodies, key for key. */
export function assistBody(thread: UnifiedThread, turns: AssistTurn[], business: string | null, attachmentsReviewed: boolean): Record<string, unknown> {
  return thread.channel === 'whatsapp'
    ? { channel: 'whatsapp', phoneNumberId: thread.phoneNumberId, waId: thread.recipientId, expectedContextVersion: undefined,
      customerName: thread.name && thread.name !== thread.recipientId && !/^\+?\d[\d\s]*$/.test(thread.name) ? thread.name : '',
      pageName: thread.source, productHint: thread.product, adName: thread.adName, adId: thread.adId, customerId: thread.recipientId,
      business: business || null,
      attachmentsReviewed }
    : { messages: turns, customerName: thread.name === 'Facebook user' ? '' : thread.name,
      pageName: thread.source, pageId: thread.pageId ?? null, channel: thread.channel, productHint: thread.product, adName: thread.adName, adId: thread.adId, customerId: thread.recipientId,
      ...(thread.channel === 'comment' ? { commentPostId: thread.commentPostId } : {}),
      business: business || null,
      attachmentsReviewed }
}

export function requestAssist(http: AgentHttp, body: Record<string, unknown>): Promise<HttpResult<AssistResponse>> {
  return call<AssistResponse>(http, '/api/inbox/ai-assist', { method: 'POST', json: body, timeoutMs: 90_000 })
}

// ---- order -------------------------------------------------------------------

export type ExtensionResponse = { success: boolean; error?: string; code?: string; orderId?: string; orderIds?: string[]; proformaLink?: string | null; duplicateOf?: string }

/** quick-order-panel.tsx submit() for a plain sale: no exchange, no trade-in; an add-on only names the open order it rides with. */
export function extensionBody(plan: OrderPlan, thread: Pick<UnifiedThread, 'adId'>, whatsappOrderContext?: { waId: string; phoneNumberId: string; contextVersion: number; since: number }): Record<string, unknown> {
  return {
    customerName: plan.customerName.trim(),
    contact1: plan.contact1.trim(),
    contact2: plan.contact2.trim(),
    region: plan.region,
    products: plan.products,
    qty: plan.qty,
    amount: plan.amount,
    deliveryDate: plan.deliveryDate || undefined,
    notes: plan.notes.trim(),
    adId: thread.adId ?? undefined,
    pageCode: plan.pageCode,
    salesType: 'sale',
    returnProduct: undefined,
    sourceDeliveryId: undefined,
    outValue: undefined,
    returnQty: undefined,
    parentDeliveryId: plan.parentDeliveryId ?? undefined,
    whatsappOrderContext: plan.parentDeliveryId ? undefined : whatsappOrderContext,
  }
}

export function createOrder(http: AgentHttp, body: Record<string, unknown>): Promise<HttpResult<ExtensionResponse>> {
  return call<ExtensionResponse>(http, '/api/extension', { method: 'POST', json: body })
}

// ---- send --------------------------------------------------------------------

export type SendResponse = { success: boolean; error?: string; usedHumanAgentTag?: boolean; viaPrivateReply?: boolean; warning?: string; savedLocally?: boolean; messageId?: string; id?: string }

/** lead-actions.ts sendLeadReply(): route and payload per channel, audit riding along. */
export function sendRequest(thread: UnifiedThread, text: string, audit: ReplyAudit): { path: string; body: Record<string, unknown> } | { error: string } {
  const body = text.trim()
  if (!body) return { error: 'Message is empty' }
  if (!thread.recipientId) return { error: 'This lead has no address to reply to.' }
  switch (thread.channel) {
    case 'messenger':
      return { path: '/api/inbox/send', body: { recipientId: thread.recipientId, text: body, pageId: thread.pageId ?? undefined, media: undefined, audit } }
    case 'whatsapp': {
      const sender = { waId: thread.recipientId, phoneNumberId: thread.phoneNumberId, canSend: thread.canSend }
      const unavailable = whatsappReplyUnavailable(sender)
      if (unavailable) return { error: unavailable }
      const identity = whatsappIdentity(sender)!
      return { path: '/api/inbox/whatsapp', body: { ...identity, message: body, media: undefined, audit } }
    }
    default:
      if (!thread.pageId) return { error: 'This comment has no Page attached.' }
      return { path: '/api/inbox/comments', body: { action: 'reply', commentId: thread.recipientId, pageId: thread.pageId, message: body, audit } }
  }
}

export function sendReply(http: AgentHttp, request: { path: string; body: Record<string, unknown> }): Promise<HttpResult<SendResponse>> {
  return call<SendResponse>(http, request.path, { method: 'POST', json: request.body })
}

// ---- queue -------------------------------------------------------------------

export type QueuePayloads = {
  messenger: { success?: boolean; conversations?: unknown[]; error?: string }
  whatsapp: { success?: boolean; contacts?: unknown[]; error?: string }
  comments: { success?: boolean; comments?: unknown[]; error?: string }
  marks: { marks?: unknown[] }
  stars: { stars?: Record<string, unknown> }
}

export async function fetchQueues(http: AgentHttp): Promise<{ payloads: QueuePayloads; errors: string[] }> {
  const [m, w, c, marks, stars] = await Promise.all([
    call<QueuePayloads['messenger']>(http, '/api/inbox?pageId=all'),
    call<QueuePayloads['whatsapp']>(http, '/api/inbox/whatsapp'),
    call<QueuePayloads['comments']>(http, '/api/inbox/comments?pageId=all'),
    call<QueuePayloads['marks']>(http, '/api/inbox/marks'),
    call<QueuePayloads['stars']>(http, '/api/inbox/stars'),
  ])
  const errors: string[] = []
  const failed = (name: string, r: HttpResult<{ success?: boolean; error?: string }>) => {
    if (!r.ok || r.body?.success === false) errors.push(`${name}: ${r.body?.error ?? `HTTP ${r.status}`}`)
  }
  failed('messenger', m); failed('whatsapp', w); failed('comments', c)
  return {
    payloads: {
      messenger: m.ok && m.body ? m.body : { conversations: [] },
      whatsapp: w.ok && w.body ? w.body : { contacts: [] },
      comments: c.ok && c.body ? c.body : { comments: [] },
      marks: marks.ok && marks.body ? marks.body : { marks: [] },
      stars: stars.ok && stars.body ? stars.body : { stars: {} },
    },
    errors,
  }
}

export type CustomerRecordResponse = {
  found?: boolean
  phone?: string
  openOrders?: {
    id: string; products: string | null; qty: number | null; amount: number; deliveryDate: string | null; createdAt: string
    requestedDeliveryDate?: string | null; awaitingDateValidation?: boolean
    status: string; customerName?: string | null; locality: string | null; notes: string | null; business: string | null; parentDeliveryId: string | null
  }[]
}

/** use-customer-record.ts: the record Quick Order reads before it offers an order. */
export function fetchCustomerRecord(http: AgentHttp, phone: string): Promise<HttpResult<CustomerRecordResponse>> {
  return call<CustomerRecordResponse>(http, `/api/clients/rating?phone=${encodeURIComponent(phone)}`)
}

// ---- amend -------------------------------------------------------------------

export type AmendmentResponse = { success: boolean; error?: string; changed?: string[]; movedAddOns?: number; amount?: number }

/** quick-order-panel.tsx applyAmendments(): the open order is changed BEFORE the customer is told. */
export function amendOrder(http: AgentHttp, body: Record<string, unknown>): Promise<HttpResult<AmendmentResponse>> {
  return call<AmendmentResponse>(http, '/api/inbox/order-amendment', { method: 'POST', json: body })
}

export type ExtensionSettingsResponse = { regions?: string[] }

/** quick-order-panel.tsx: the localities the panel reads once, so a promised address in a reply can be recognised. */
export function fetchExtensionSettings(http: AgentHttp): Promise<HttpResult<ExtensionSettingsResponse>> {
  return call<ExtensionSettingsResponse>(http, '/api/extension')
}

/** A cheap authenticated read that proves the minted session is accepted by the middleware and a route. */
export function probeSession(http: AgentHttp): Promise<HttpResult<{ authenticated?: boolean }>> {
  return call<{ authenticated?: boolean }>(http, '/api/extension')
}
