/**
 * One definition of "this order already exists", shared by the guard that
 * refuses a second copy at creation time and the review that lists the copies
 * already in the system. Both must agree, or the review would show rows the
 * guard would have allowed.
 *
 * Measured 23 Sep: 164 groups / 170 extra rows, every one created in the last
 * 30 days and still pending. The recent ones were created 2-14 SECONDS apart by
 * DIFFERENT agents - two people answering the same thread, neither able to see
 * the other's order. A client-side warning cannot fix that (both panels were
 * drawn before either order existed), so the check has to run on the server at
 * the moment of insert.
 */

/** Mauritian mobile, comparable across the 230 prefix and any spacing. */
export function orderPhone(raw: string | null | undefined): string {
  return String(raw || '').replace(/\D/g, '').replace(/^230(?=\d{8}$)/, '')
}

/** Product names differing only by case, spacing or trailing punctuation are one product. */
export function orderProduct(raw: string | null | undefined): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Only a day, never a time: two orders for the same drop must collide. */
export function orderDay(raw: string | null | undefined): string {
  const s = String(raw || '')
  return s ? s.slice(0, 10) : ''
}

/**
 * Statuses where a second copy would really go out twice. A cancelled order is
 * not in the way, and a delivered one means the customer is genuinely ordering
 * the same thing again - refusing that would block a repeat sale.
 */
export const LIVE_ORDER_STATUSES = ['pending', 'assigned'] as const

export type ExistingOrder = {
  id: string
  contact_1: string | null
  products: string | null
  delivery_date: string | null
  status: string | null
  cancelled_at?: string | null
  qty?: number | null
  order_code?: string | null
  customer_name?: string | null
  created_by?: string | null
  created_at?: string | null
}

export type NewLine = { products: string | null; contact1: string | null; deliveryDate: string | null }

/**
 * The live order a new line would duplicate, or null.
 *
 * Same person, same product, same day. Quantity is deliberately NOT part of the
 * key: "1 more of the same for that day" is a quantity change on the existing
 * order, not a second delivery, and treating a differing quantity as a distinct
 * order is exactly how the 170 rows accumulated.
 */
export function findDuplicate(line: NewLine, existing: ExistingOrder[]): ExistingOrder | null {
  const phone = orderPhone(line.contact1)
  const product = orderProduct(line.products)
  const day = orderDay(line.deliveryDate)
  if (!phone || !product || !day) return null

  return existing.find((e) =>
    !e.cancelled_at &&
    LIVE_ORDER_STATUSES.includes(String(e.status || '') as (typeof LIVE_ORDER_STATUSES)[number]) &&
    orderPhone(e.contact_1) === phone &&
    orderProduct(e.products) === product &&
    // The day the order is actually due (a postponed order counts on its new day), falling back to the booking date.
    orderDay(((e as { active_date?: string | null }).active_date ?? e.delivery_date) as string) === day,
  ) ?? null
}

/** What the agent is told when a duplicate is refused: name the order, then the way forward. */
export function duplicateMessage(existing: ExistingOrder, productName: string): string {
  const who = existing.customer_name?.trim()
  const code = existing.order_code?.trim()
  const qty = Number(existing.qty || 0)
  const label = code ? `order ${code}` : 'an order'
  const day = orderDay(existing.delivery_date)
  return (
    `${productName} is already on ${label}${who ? ` for ${who}` : ''}` +
    `${qty > 0 ? ` (${qty} \u00d7)` : ''} for delivery on ${day}. ` +
    'Creating this would send the same item twice. ' +
    'To send more, raise the quantity on the existing order instead; ' +
    'to send it on another day, change the delivery date here.'
  )
}
