/**
 * What a reply changes on an order that already exists - the Quick Order
 * panel's rules (components/inbox/quick-order-panel.tsx, "Changing an order
 * that already exists"), run by the AI agent, which has no hand to tick boxes.
 *
 * Joelle Vencatasamy, 11 Oct: her order was confirmed, she answered "2 black
 * and 1 grey", the AI agent sent "Noted ... 2 Black and 1 Grey" and the order's
 * notes stayed empty. A human pressing Send on the same draft would have had
 * the panel write the notes first, because the reply states them. Same here:
 * what the message states is applied before it is sent; a change it does not
 * state is left alone (the panel leaves it unticked) and reported on the action.
 *
 * Pure: pinned in scripts/check-ai-agent.ts.
 */
import { fold } from '@/lib/inbox/confirmation-gate'
import { normaliseLocality } from '@/lib/inbox/locality-match'
import { amendmentLabel, customerWordsSince, describeAmendments, detectAmendments, type Amendment } from '@/lib/inbox/order-amendment'
import { amendableOrders, rideableOrders, type RideCandidate } from '@/lib/inbox/ride-with'
import type { AssistOrder } from './client'

/** One open order as /api/clients/rating returns it (use-customer-record.ts OpenOrder). */
export type OpenOrderRecord = RideCandidate & {
  id: string
  customerName?: string | null
  products: string | null
  qty: number | null
  amount?: number
  createdAt: string
  locality: string | null
  notes: string | null
  business: string | null
  parentDeliveryId: string | null
}

export type AmendmentPlan = {
  /** The order this reply is about, or null when the chat can mean no single live order. */
  target: OpenOrderRecord | null
  /** Changes the reply states as fact: written before the send. */
  apply: Amendment[]
  /** Changes the AI's read proposes but the reply does not state: left alone, reported. */
  unstated: Amendment[]
}

const NONE: AmendmentPlan = { target: null, apply: [], unstated: [] }

const sameName = (a: string | null | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase()

/** use-customer-record.ts primaryOpenOrder(): the root order a new item would ride with. */
export function primaryOpenOrder<T extends OpenOrderRecord>(open: readonly T[], today: string, business: string | null): T | null {
  const candidates = rideableOrders(open, today, business)
  if (!candidates.length) return null
  const roots = candidates.filter((o) => !o.parentDeliveryId)
  const pool = roots.length ? roots : candidates
  return [...pool].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0] ?? null
}

export function planAmendments(input: {
  openOrders: readonly OpenOrderRecord[]
  /** The AI's read of the order, as the panel would have been filled. */
  order: AssistOrder
  /** The reply about to be sent. */
  reply: string
  business: string
  /** YYYY-MM-DD in Mauritius. */
  today: string
  /** Every locality we deliver to (GET /api/extension regions). */
  regions: readonly string[]
  /** The thread, so the customer's own words since the order was created can state a note (customerWordsSince). */
  customerMessages?: ReadonlyArray<{ fromBusiness: boolean; text: string | null; createdAt: string | null }>
}): AmendmentPlan {
  const { openOrders, order, business, today } = input
  const liveOrders = amendableOrders(openOrders, today)
  if (!liveOrders.length) return NONE
  // The panel's `product` is the catalogue product behind the selected id; an
  // unmatched name is no product there either.
  const productName = order.productId ? order.productName.trim() : ''

  // A different product with a live order to ride with is a SECOND item, not a
  // change of this row: only the shared day and address may move.
  const sameAsOpen = Boolean(productName) && liveOrders.some((o) => sameName(o.products, productName))
  const addOnTarget = primaryOpenOrder(openOrders, today, business)
  const addingTo = addOnTarget && productName && !sameAsOpen ? addOnTarget : null

  const target = (productName ? liveOrders.find((o) => sameName(o.products, productName)) : undefined)
    ?? (() => {
      const roots = liveOrders.filter((o) => !o.parentDeliveryId && (!o.business || o.business === business))
      return roots.length === 1 ? roots[0] : null
    })()
    ?? null
  if (!target) return NONE

  const amendments = detectAmendments({
    open: { deliveryDate: target.deliveryDate, qty: target.qty, locality: target.locality, products: target.products, notes: target.notes },
    next: {
      deliveryDate: order.deliveryDate,
      qty: addingTo ? Number(target.qty ?? 0) : order.qty,
      region: order.region,
      productName: addingTo ? null : productName || null,
      notes: order.notes,
    },
    text: input.reply,
    regions: [...input.regions],
    addingItem: Boolean(addingTo),
    customerText: input.customerMessages ? customerWordsSince(input.customerMessages, target.createdAt) : null,
  })
  return {
    target,
    apply: amendments.filter((a) => a.confirmed),
    unstated: amendments.filter((a) => !a.confirmed),
  }
}

/** quick-order-panel.tsx applyAmendments(): the /api/inbox/order-amendment body, key for key. */
export function amendmentBody(target: { id: string }, contact1: string, picked: readonly Amendment[]): Record<string, unknown> {
  const payload: Record<string, unknown> = { id: target.id, contact1: contact1.trim() }
  for (const a of picked) {
    if (a.field === 'deliveryDate') payload.deliveryDate = a.value
    if (a.field === 'qty') payload.qty = a.value
    if (a.field === 'region') payload.region = a.value
    if (a.field === 'product') payload.products = a.value
    if (a.field === 'notes') payload.notes = a.value
  }
  return payload
}

/** The one line the AI Agent feed shows next to the send (or the watched draft). */
export function describeAmendmentPlan(plan: AmendmentPlan, applied: boolean): string | null {
  const parts: string[] = []
  if (plan.apply.length) parts.push(`${applied ? 'Order updated' : 'Would update the order'}: ${describeAmendments(plan.apply)}`)
  if (plan.unstated.length) {
    parts.push(`Left as is (the reply does not state it): ${plan.unstated.map((a) => `${amendmentLabel(a.field).toLowerCase()} ${a.from} to ${a.to}`).join(', ')}`)
  }
  return parts.length ? parts.join(' · ') : null
}

// A definite "deliver to X instead" can survive an empty or stale order
// lookup. Detect it even without the locality list. These words may stop a
// send but must never create an amendment or choose the order to change.
const DESTINATION = /\b(?:delivery will be|(?:we|i)(?:'ll| will) deliver(?: it| your order| the parcel)?) (?:to|at|in) ([^!?;,]{1,160}?),? instead\b/g
const TIME = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|noon|midday|morning|afternoon|evening|days?|hours?|minutes?)\b|\d *(?:am|pm|h\d*)\b|\d:\d/

export function promisedDestinations(reply: string): string[] {
  const places: string[] = []
  for (const sentence of reply.split(/(?<=[.!?])\s+|\n+/).map(fold)) {
    if (sentence.endsWith('?') || /\b(?:if|whether)\b/.test(sentence)) continue
    for (const [, place] of sentence.matchAll(DESTINATION)) {
      if (TIME.test(place) || !/[a-z]/.test(place)) continue
      places.push(normaliseLocality(place))
    }
  }
  return places
}

export function matchesDestination(places: string[], locality: string | null | undefined): boolean {
  const saved = normaliseLocality(locality ?? '')
  return !!saved && places.length > 0 && places.every(place => place === saved)
}
