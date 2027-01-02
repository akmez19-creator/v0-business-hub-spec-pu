/**
 * Code decides whether the draft goes out, never the model. The inputs are the
 * ai-assist answer the composer would have shown the agent and what the thread
 * itself says; the output is "send" (with the order to create first, if the
 * reply confirms one) or "hold" with the one reason the team will read.
 *
 * Pure: every reason is pinned in scripts/check-ai-agent.ts.
 */
import { containsConfirmationTemplate, containsExchangeTemplate, isOrderConfirmationMessage, statesOrderAddition } from '@/lib/inbox/assist-prompt'
import { askForPinClarification, askForPinLocality } from '@/lib/whatsapp/delivery-pin'
import { hasCancellationClaim } from '@/lib/inbox/cancellation-review'
import { words } from '@/lib/inbox/reply-audit'
import { localContactDigits } from '@/lib/orders/quick-order'
import { MAX_REPLY_CHARS, type AgentChannel, type BusinessCode, type HoldReason, type OrderPlan } from './contract'
import { reviewMatches } from '@/lib/inbox/address-review'
import type { AssistResponse } from './client'

/**
 * The open order a NEW item rides with, as the panel's "Add to open order"
 * computes it (primaryOpenOrder: the oldest live root in this business, still
 * ahead). `sameProduct` = the item is already on a live open order, so "one
 * more" is a quantity change for the team, not a second row.
 */
export type AddOnTarget = { id: string; deliveryDate: string | null; sameProduct: boolean; locality?: string | null }

export type GateInput = {
  channel: AgentChannel
  business: BusinessCode
  ordersEnabled: boolean
  assist: AssistResponse
  thread: { outsideWindow: boolean; canSend?: boolean; adId: string | null }
  /** Live open orders (amendable window) on the order's phone; consulted only when the reply confirms an order. */
  openOrders: number
  /** Where an addition rides; null when nothing open can take one. Only read when the reply adds an item. */
  addOn?: AddOnTarget | null
  /** Our previous message on the thread, to refuse repeating ourselves. */
  previousOutbound: string | null
  /** YYYY-MM-DD in Mauritius: a confirmation may only promise today or later. */
  today: string
}

export type GateVerdict =
  | { kind: 'send'; reply: string; order: OrderPlan | null }
  | { kind: 'hold'; reason: HoldReason; detail: string | null; reply: string | null }

const hold = (reason: HoldReason, detail: string | null = null, reply: string | null = null): GateVerdict => ({ kind: 'hold', reason, detail, reply })

/** `[product]`, `[name]`, `[date]` - a template slot the model left unfilled. */
const PLACEHOLDER = /\[[^\]\n]{1,40}\]|\{\{[^}]{1,40}\}\}/

/**
 * A message that arrived while the model was drafting is not a verdict: the
 * route says so in words (WhatsAppDraftBlocked carries no code), and the next
 * pass answers the newer message instead.
 */
export function assistContextChanged(assist: Pick<AssistResponse, 'success' | 'error' | 'code'>): boolean {
  if (assist.success) return false
  if (assist.code === 'CONTEXT_CHANGED') return true
  return /conversation changed|changed this conversation/i.test(assist.error ?? '')
}

/** The route refused to read the thread: media or a voice note the AI cannot open, or WhatsApp context it cannot read. */
export function assistUnreadable(assist: Pick<AssistResponse, 'success' | 'error' | 'code'>): boolean {
  if (assist.success) return false
  if (assist.code === 'ATTACHMENT_UNREAD' || assist.code === 'CONTEXT_INCOMPLETE') return true
  return /cannot be read by the AI|could not be opened by the AI|cannot read/i.test(assist.error ?? '')
}

export function decide(input: GateInput): GateVerdict {
  const { assist } = input
  if (!assist.success) {
    if (assistUnreadable(assist)) return hold('attachment_unread', assist.error ?? null)
    return hold('no_draft', assist.error ?? 'The draft route answered without a reply.')
  }
  const reply = (assist.reply ?? '').trim()
  if (assist.salesScope?.kind === 'offer' && assist.salesScope.verifiedPriceReply &&
      (reply !== assist.salesScope.verifiedPriceReply || assist.order || assist.readyToOrder || assist.addition)) {
    return hold('sales_offer_unverified', 'The verified price reply was changed or includes an order.', reply)
  }
  // A non-booking reply normally goes straight out. Never let the model
  // report a cancellation as completed or promise one on its own.
  if (hasCancellationClaim(reply)) {
    return hold('complaint_or_after_sales', 'The draft promises a cancellation. Check the order status and any handover with Dispatch before replying.')
  }
  if (assist.pinQuestion) {
    // A server-verified native pin allows one fixed question only. All
    // ordinary delivery, duplicate and sender checks below still apply.
    const landmark = assist.pinQuestion.kind === 'landmark'
    const question = landmark ? askForPinClarification : askForPinLocality
    if (input.channel !== 'whatsapp' || input.thread.outsideWindow || !input.thread.adId ||
        assist.pinQuestion.adId !== input.thread.adId || input.openOrders || input.addOn || input.previousOutbound ||
        assist.salesScope?.kind !== 'support' || assist.intent !== 'other' || assist.readyToOrder !== false ||
        assist.afterSales !== false || assist.order || assist.addition || assist.addressReview || assist.unmatched ||
        assist.notice || assist.error || assist.code || assist.specGap || assist.missing?.length !== 1 ||
        assist.missing[0] !== 'locality' || (landmark ? assist.deliveryPinCheck?.state !== 'review'
          : assist.pinQuestion.kind !== 'area' || assist.deliveryPinCheck?.state !== 'needs_locality') ||
        ![question('English'),question('French'),question('Mauritian Kreol')].includes(reply)) {
      return hold('locality_unmatched', 'Check the WhatsApp location and any previous replies before asking again.', reply)
    }
  } else if (assist.deliveryPinCheck?.state === 'review') return hold('locality_unmatched', assist.deliveryPinCheck.detail, reply || null)
  if (assist.addressReview?.status === 'unresolved' && (!reply || assist.unmatched?.locality || isOrderConfirmationMessage(reply))) {
    return hold('locality_unmatched', assist.addressReview.reason, reply || null)
  }
  if (!reply) return hold('no_draft', assist.notice ?? 'Empty draft.')
  if (assist.notice) {
    if (/no selling price|price not set|unpriced/i.test(assist.notice)) return hold('unpriced', assist.notice, reply)
    if (/standby|fallback|gateway|gemini/i.test(assist.notice)) return hold('standby_model', assist.notice, reply)
    return hold('no_draft', assist.notice, reply)
  }
  if (assist.specGap) return hold('spec_question', 'The customer asked for a specification nothing on file answers.', reply)
  if (assist.unmatched?.product) return hold('product_unmatched', `"${assist.unmatched.product}" matched no catalogue product`, reply)
  if (assist.unmatched?.locality) return hold('locality_unmatched', `"${assist.unmatched.locality}" matched no locality`, reply)
  if (assist.afterSales || assist.intent === 'complaint' || (assist.order && assist.order.salesType !== 'sale') || containsExchangeTemplate(reply)) {
    return hold('complaint_or_after_sales', assist.order && assist.order.salesType !== 'sale' ? `${assist.order.salesType} prefilled` : null, reply)
  }

  if (input.channel === 'whatsapp' && input.thread.canSend !== true) return hold('send_unavailable', 'This business number is not confirmed as able to send.', reply)
  if (input.channel === 'messenger' && input.thread.outsideWindow) return hold('window_closed', 'Only a human may send under the human-agent tag.', reply)

  if (reply.length > MAX_REPLY_CHARS) return hold('reply_rejected', `${reply.length} characters`, reply)
  if (PLACEHOLDER.test(reply)) return hold('reply_rejected', 'unfilled placeholder in the draft', reply)
  if (input.previousOutbound && words(input.previousOutbound).join(' ') === words(reply).join(' ')) return hold('reply_rejected', 'identical to our previous message on this thread', reply)

  if (!isOrderConfirmationMessage(reply)) return { kind: 'send', reply, order: null }

  // The reply confirms an order, so one must exist before it leaves.
  if (assist.deliveryPinCheck?.state === 'needs_locality') return hold('confirmation_incomplete', 'The customer has not named the WhatsApp pin’s delivery area.', reply)
  if (!input.ordersEnabled) return hold('orders_off', null, reply)
  const order = assist.order
  if (!assist.readyToOrder || !order) return hold('confirmation_incomplete', assist.missing?.length ? `${assist.missing.join(', ')} missing` : 'the draft is not ready to order', reply)
  const lacking: string[] = []
  if (!order.productId || !order.productName.trim()) lacking.push('product')
  // A local mobile or a fixed line (the team books orders on both).
  if (!localContactDigits(order.contact1)) lacking.push('phone')
  if (!order.region.trim()) lacking.push('locality')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(order.deliveryDate) || order.deliveryDate < input.today) lacking.push('delivery date')
  if (!(order.amount > 0)) lacking.push('amount')
  if (!(Number.isInteger(order.qty) && order.qty >= 1)) lacking.push('quantity')
  if (lacking.length) return hold('confirmation_incomplete', `${lacking.join(', ')} missing`, reply)

  if (assist.addressReview && !reviewMatches(assist.addressReview, order.region)) {
    return hold('locality_unmatched', 'The reviewed locality no longer matches this order.', reply)
  }

  const plan: OrderPlan = {
    customerName: order.customerName,
    contact1: order.contact1,
    contact2: order.contact2,
    region: order.region,
    productId: order.productId!,
    products: order.productName,
    qty: order.qty,
    amount: order.amount,
    deliveryDate: order.deliveryDate,
    notes: order.notes,
    pageCode: input.business,
    adId: input.thread.adId,
  }

  // "I will add 1 pair to your order" (Manisha, 13 Oct) used to leave as a plain
  // answer with no row behind it. An addition is a second row riding with the
  // open order - the panel's "Add to open order" - on that order's day, which
  // is the day the reply promises ("delivered together on ...").
  const addition = !containsConfirmationTemplate(reply) && statesOrderAddition(reply)
  if (addition) {
    // The route saw the customer ASK for it. Without that, the reply is the
    // model (or our own line on a mis-read text) promising an item nobody
    // ordered: Rajen's thank-you, Vickram's "do you have X also?", Gervais's
    // image - all were answered "added to your order" in one week (12-15 Oct).
    if (!input.assist.addition) return hold('open_order_change', 'the reply adds an item the customer did not ask for - the team decides', reply)
    const target = input.addOn ?? null
    if (!target) return hold('confirmation_incomplete', 'the reply adds to an order, but none is open on this number to ride with', reply)
    if (target.locality !== undefined && (!target.locality || !reviewMatches(assist.addressReview, target.locality))) {
      return hold('open_order_change', 'The added item must travel to the same destination as the original order.', reply)
    }
    if (target.sameProduct) return hold('open_order_change', `${order.productName} is already on the open order - more of it is a quantity change for the team`, reply)
    return { kind: 'send', reply, order: { ...plan, deliveryDate: target.deliveryDate ?? plan.deliveryDate, parentDeliveryId: target.id } }
  }
  if (input.openOrders > 0) return hold('open_order_change', `${input.openOrders} open order${input.openOrders === 1 ? '' : 's'} on this number - additions and changes stay with the team`, reply)

  return { kind: 'send', reply, order: plan }
}
