import type { OrderDraft } from './quick-order-panel'
import type { UnifiedThread } from '@/lib/inbox/unified'
import { whatsappConversationKey } from '@/lib/inbox/whatsapp-identity'
import type { SpecGap } from '@/lib/inbox/product-facts'
import type { AddressReview } from '@/lib/inbox/address-review'
import { pairMessage, type PairDraft, type PairReceipt } from './quick-pair'

export type AssistResult = {
  success: boolean
  error?: string
  /** ATTACHMENT_UNREAD: the AI could not open the latest customer media; the agent may review and waive. */
  code?: string
  reply?: string
  replyOnly?: boolean
  quantityCorrection?: boolean
  /** Set when a standby model produced the draft; shown beside the AI label. */
  notice?: string | null
  /** The customer asked for a specification nothing on file answers; the composer offers to put it on file. */
  specGap?: SpecGap | null
  order?: OrderDraft
  addressReview?: AddressReview | null
  unmatched?: { product: string | null; locality: string | null } | null
}

export type OrderResult = { proformaLink: string | null; pair?: PairReceipt }

export type OrderOperation = {
  saving: boolean
  created: OrderResult | null
  previousCreated: OrderResult | null
  pair?: PairDraft
  pairUnverified?: boolean
  business: string
}

export type LeadSession = {
  draft: string
  /** This specific clarification carries no instruction to create or amend an order. */
  replyOnly?: boolean
  draftVersion: number
  draftTouched: boolean
  draftOrigin: 'manual' | 'ai' | 'order'
  order: OrderDraft
  orderTouched: Partial<Record<keyof OrderDraft, boolean>>
  orderOperation: OrderOperation
  assisting: boolean
  assisted: boolean
  assistRequest: number
  assistError: string | null
  assistNotice: string | null
  assistSpecGap: SpecGap | null
  /** The AI's reply for this turn exactly as produced, kept even after the agent edits the box, so the send can be measured against it. */
  aiDraft: string | null
  /** The order fields the AI read from the conversation, before seeds and agent edits. */
  aiOrder: Partial<OrderDraft> | null
  addressReview?: AddressReview | null
  /** Lets us discard only stale address instructions, never staff-entered notes. */
  seededAddressNotes?: string
  unmatched: AssistResult['unmatched']
  sending: boolean
  /** The server tried to read the latest customer photo/video and could not (expired link, reader down). */
  attachmentsUnread: boolean
  /** A staged photo/video to send with the draft as its caption. */
  attachment: { url: string; kind: 'image' | 'video'; mime: string; label: string } | null
}

export function newLeadSession(): LeadSession {
  return {
    draft: '', draftVersion: 0, draftTouched: false, draftOrigin: 'manual',
    order: { customerName: '', contact1: '', contact2: '', region: '', productId: null, qty: 1, notes: '', deliveryDate: '', salesType: 'sale', sourceDeliveryId: null },
    orderTouched: {}, orderOperation: { saving: false, created: null, previousCreated: null, business: '' },
    assisting: false, assisted: false, assistRequest: 0, assistError: null, assistNotice: null, assistSpecGap: null,
    aiDraft: null, aiOrder: null,
    unmatched: null, sending: false, attachmentsUnread: false, attachment: null,
  }
}

/** A queue refresh can route an open thread to Recruitment during a sales
 * draft. Invalidate that request and any untouched suggestion. Keep staff
 * edits, attachments, and order work intact if they reopen it through All. */
export function stopSalesAssist(state: LeadSession): LeadSession {
  if (!state.assistRequest && state.draftOrigin !== 'ai') return state
  return {
    ...state,
    ...(state.draftOrigin === 'ai' ? { draft: '', replyOnly: false, draftOrigin: 'manual' as const } : {}),
    assistRequest: 0, assisted: false, assisting: false, assistError: null,
    assistNotice: null, assistSpecGap: null, aiDraft: null, unmatched: null,
  }
}

/** Graph may later replace a synthetic conversation ID; the customer remains the same. */
export function stableThreadKey(thread: Pick<UnifiedThread, 'key' | 'channel' | 'pageId' | 'recipientId' | 'phoneNumberId'>): string {
  if (thread.channel === 'whatsapp') return whatsappConversationKey({ waId: thread.recipientId ?? '', phoneNumberId: thread.phoneNumberId })
  return thread.channel === 'messenger' && thread.pageId && thread.recipientId
    ? `messenger:${thread.pageId}:${thread.recipientId}`
    : thread.key
}

export function stableMessengerTranscriptUrl(thread: Pick<UnifiedThread, 'channel' | 'pageId' | 'recipientId'>): string | null {
  return thread.channel === 'messenger' && thread.pageId && thread.recipientId
    ? '/api/inbox/messages?id=' + encodeURIComponent('psid:' + thread.recipientId) + '&pageId=' + encodeURIComponent(thread.pageId)
    : null
}

/** Local Mauritian mobile (8 digits starting 5) from a wa_id, or '' if not one. */
function localMobileFromWaId(waId: string | null | undefined): string {
  if (!waId) return ''
  let digits = waId.replace(/\D/g, '')
  if (digits.length === 11 && digits.startsWith('230')) digits = digits.slice(3)
  return /^5\d{7}$/.test(digits) ? digits : ''
}

/**
 * Pre-fill the order from what the thread already tells us: the WhatsApp
 * number as the phone, and the ad's resolved product. Only fills a field that
 * is still empty AND untouched, and deliberately does NOT mark it touched, so
 * the AI draft and the agent both still override it. A no-op returns the same
 * reference so the effect that calls this cannot loop.
 */
export function seedOrderFromThread(state: LeadSession, thread: Pick<UnifiedThread, 'channel' | 'recipientId' | 'productId'>): LeadSession {
  const phone = thread.channel === 'whatsapp' ? localMobileFromWaId(thread.recipientId) : ''
  const next = { ...state.order }
  let changed = false
  if (phone && !state.order.contact1 && !state.orderTouched.contact1) { next.contact1 = phone; changed = true }
  if (thread.productId && !state.order.productId && !state.orderTouched.productId) { next.productId = thread.productId; changed = true }
  return changed ? { ...state, order: next } : state
}

/** What the customer's last delivery recorded fills only EMPTY, untouched fields and never marks them touched,
 * so what the agent types and what the AI reads in THIS conversation both still win. */
export type RecordSeedFields = Partial<Pick<OrderDraft, 'customerName' | 'contact1' | 'contact2' | 'region' | 'notes' | 'deliveryDate'>>

export function seedOrderFromRecord(state: LeadSession, fields: RecordSeedFields): LeadSession {
  const next = { ...state.order }
  let changed = false
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    const value = fields[key]
    // A late history fetch must not resolve a question the current conversation left open.
    if (state.addressReview?.status === 'unresolved' && (key === 'region' || key === 'notes')) continue
    if (key === 'notes' && state.order.region && fields.region && state.order.region !== fields.region) continue
    if (value && !state.order[key] && !state.orderTouched[key]) { next[key] = value; changed = true }
  }
  return changed ? { ...state, order: next, seededAddressNotes: next.notes !== state.order.notes ? next.notes : state.seededAddressNotes } : state
}

export function beginAnotherOrder(state: OrderOperation): OrderOperation {
  if (state.saving || !state.created) return state
  return { saving: false, business: state.business, previousCreated: state.created, created: null }
}

/** Keep each basket in the thread that opened it, including while another
 * chat is selected. A one-item suggestion cannot confirm a two-item sale. */
export function changeOrderOperation(state: LeadSession, update: (op: OrderOperation) => OrderOperation): LeadSession {
  const next = update(state.orderOperation)
  if (state.orderOperation === next) return state
  const entering = next.pair && !state.orderOperation.pair
  const leavingReceipt = !next.created && state.orderOperation.created?.pair
  const dropSuggestion = (entering && state.draftOrigin === 'ai') ||
    (leavingReceipt && state.draftOrigin === 'order' && state.draft === pairMessage(leavingReceipt))
  return {
    ...state,
    ...(dropSuggestion ? { draft: '', draftVersion: state.draftVersion + 1, draftOrigin: 'manual' as const } : {}),
    ...(entering ? { assistRequest: 0, assisting: false, assisted: true } : {}),
    orderOperation: next,
  }
}

export function orderReply(state: LeadSession, result: OrderResult): LeadSession {
  if (state.draft.trim()) return state
  const draft = result.pair ? pairMessage(result.pair)
    : result.proformaLink ? 'Here is your order confirmation: ' + result.proformaLink : ''
  return draft ? { ...state, draft, draftTouched: true, draftVersion: state.draftVersion + 1, draftOrigin: 'order' } : state
}

export function pairSendBlock(operation: OrderOperation, confirming: boolean, amendments: boolean, text: string) {
  confirming ||= /\b(?:your|the|both)\s+(?:orders?|items?|products?)\s+(?:is|are|has been|have been)\s+(?:confirmed|booked|scheduled)\b/i.test(text)
  if (!operation.created && operation.previousCreated?.pair?.lines.some(line => text.includes(line.url)) && (confirming || amendments)) {
    return 'This reply contains a previous order link. Check the current order before confirming.'
  }
  if (!operation.pair && !operation.created?.pair) return null
  if (operation.saving || operation.pairUnverified) return 'Check that both products were saved before replying.'
  if (amendments) return 'Check the open order separately before sending this reply.'
  const links = text.split(/\s+/)
  if (!confirming && !operation.created?.pair?.lines.some(line => text.includes(line.url))) return null
  if (!operation.created?.pair) return 'Review and save both products in Quick order before sending a confirmation.'
  if (operation.created.pair.lines.some(line => links.filter(word => word === line.url).length !== 1)) return 'Include both saved proforma links once before confirming the two products.'
  return null
}

/** A previous drop's directions don't belong to a different delivery area. */
export function editOrderField(state: LeadSession, order: OrderDraft, field: keyof OrderDraft): LeadSession {
  const dropNotes = field === 'region' && order.region !== state.order.region &&
    !state.orderTouched.notes && Boolean(state.seededAddressNotes) && order.notes === state.seededAddressNotes
  return {
    ...state,
    order: dropNotes ? { ...order, notes: '' } : order,
    seededAddressNotes: dropNotes || field === 'notes' ? undefined : state.seededAddressNotes,
    orderTouched: { ...state.orderTouched, [field]: true },
  }
}

/** An answer belongs to one request; edits made while it ran always win. */
export function applyAssistResult(state: LeadSession, request: number, draftVersion: number, force: boolean, result: AssistResult): LeadSession {
  if (state.assistRequest !== request) return state
  if (state.orderOperation.pair || state.orderOperation.created?.pair) {
    return { ...state, assisting: false, assistError: 'Two products selected. Review the items and write the reply here.' }
  }
  const next = { ...state, assisting: false, assistError: result.success ? null : result.error || 'Could not draft a reply', assistNotice: result.success ? result.notice ?? null : null, assistSpecGap: result.success ? result.specGap ?? null : null }
  if (!result.success) {
    // Drafting no longer waits on unreadable media, so this should not come back;
    // if it ever does, remember the unread media AND keep the error visible,
    // because there is no longer a waiver banner to explain the empty draft.
    if (result.code === 'ATTACHMENT_UNREAD') return { ...next, attachmentsUnread: true }
    return next
  }
  if (state.draftVersion === draftVersion && (force || !state.draftTouched)) {
    next.draft = result.reply ?? ''
    next.draftOrigin = 'ai'
    next.replyOnly = result.replyOnly === true
    if (next.replyOnly) {
      next.aiOrder = null
      next.assistNotice = result.notice || 'Reply only. Confirm the item and recipient before recording a new order.'
    }
  }
  // Remembered even when the agent's own typing kept the box: the send is
  // still measured against what the AI would have said.
  next.aiDraft = result.reply?.trim() ? result.reply : null
  next.unmatched = result.unmatched ?? null
  // A plain follow-up without new address evidence cannot release an earlier review.
  if (result.addressReview) next.addressReview = result.addressReview
  else if (result.order?.region && state.addressReview?.status !== 'unresolved') next.addressReview = null
  // A count correction must retire an earlier AI exchange, including the
  // automatically linked source. Never change a staff-selected order type.
  if (result.quantityCorrection && !state.orderTouched.salesType && !state.orderOperation.created && !state.orderOperation.saving) {
    next.aiOrder = null
    next.order = { ...state.order, salesType: 'sale', sourceDeliveryId: null }
    next.orderTouched = { ...state.orderTouched, sourceDeliveryId: false }
  }
  if (result.order && !result.replyOnly) {
    next.aiOrder = { ...result.order }
    next.order = { ...state.order }
    for (const key of Object.keys(result.order) as (keyof OrderDraft)[]) {
      const value = result.order[key]
      // '' / null from the AI means "not said in this conversation", not "clear it":
      // it must not wipe the ad's product or a returning client's recorded details.
      const blank = value === '' || value === null || value === undefined
      if (!state.orderTouched[key] && !(blank && state.order[key])) Object.assign(next.order, { [key]: value })
    }
  }
  if (!result.replyOnly && result.order?.salesType === 'sale' && !state.orderTouched.salesType && state.order.sourceDeliveryId) {
    next.order.sourceDeliveryId = null
    next.orderTouched = { ...state.orderTouched, sourceDeliveryId: false }
  }
  if (next.addressReview?.status === 'unresolved' && !state.orderTouched.region) {
    next.order = { ...next.order, region: '' }
  }
  if (next.order.region !== state.order.region && state.seededAddressNotes && !state.orderTouched.notes &&
      next.order.notes === state.seededAddressNotes && !result.order?.notes) {
    next.order = { ...next.order, notes: '' }
    next.seededAddressNotes = undefined
  }
  return next
}

export function completeSend(state: LeadSession, sentText: string, draftVersion: number): LeadSession {
  // The attachment went out with this send whatever happened to the text since.
  if (state.draftVersion !== draftVersion || state.draft !== sentText) return { ...state, sending: false, attachment: null }
  // The AI draft was answered by this send; a second message typed right after it is the agent's own.
  return { ...state, sending: false, draft: '', replyOnly: false, assistNotice: state.replyOnly ? null : state.assistNotice, draftVersion: state.draftVersion + 1, draftTouched: true, draftOrigin: 'manual', attachment: null, aiDraft: null }
}

/** Failed refreshes throw so SWR keeps its last successful cached value. */
export async function readInbox(url: string) {
  const response = await fetch(url, { cache: 'no-store' })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body || body.success === false) {
    throw new Error(body?.error || (response.status === 401 ? 'Please sign in again to update your inbox.' : 'Inbox could not update. Please retry.'))
  }
  return body
}
