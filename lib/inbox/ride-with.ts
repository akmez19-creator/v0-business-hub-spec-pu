/**
 * When may a new item ride with an order that is already open on the same
 * phone (one drop, one rider, one total)?
 *
 * Only when that order is still AHEAD: its delivery day is today or later in
 * Mauritius. A pending order dated in the past was missed or is being
 * rescheduled; promising "delivered together" on it would be a false promise
 * (Kamla, 15 Sep: pending orders of 4 and 12 Sept offered as the drop for a
 * new 16 Sept order).
 *
 * And only within the same business: MBM and DBM run separate vans and
 * separate totals, so an MBM order is never the drop for a DBM item.
 *
 * Pure; every caller (Quick order panel, AI prompt, order-creation server)
 * must use this one rule so they cannot disagree.
 */
export type RideCandidate = {
  deliveryDate: string | null
  requestedDeliveryDate?: string | null
  awaitingDateValidation?: boolean
  business?: string | null
  parentDeliveryId?: string | null
}

// An undecided or missing date protects the order from duplicate sales,
// even when its original dispatch predates the ordinary amendment window.
export function needsOrderDateReview(order: RideCandidate): boolean {
  return !order.deliveryDate || Boolean(order.requestedDeliveryDate || order.awaitingDateValidation)
}

export function normalizeBusiness(code: string | null | undefined): string {
  return (code ?? '').trim().toUpperCase()
}

/**
 * @param today   'YYYY-MM-DD' in Mauritius (see lib/business-date todayInMauritius)
 * @param business the business the new item is for; when unknown the business
 *                 check is skipped and only the date decides.
 */
export function canRideWith(order: RideCandidate, today: string, business?: string | null): boolean {
  const day = order.deliveryDate?.slice(0, 10)
  if (!day || needsOrderDateReview(order) || day < today) return false
  const wanted = normalizeBusiness(business)
  if (wanted && normalizeBusiness(order.business) && normalizeBusiness(order.business) !== wanted) return false
  return true
}

/** Orders a new item may ride with, roots first (add-ons all point at one root). */
export function rideableOrders<T extends RideCandidate>(orders: readonly T[] | undefined, today: string, business?: string | null): T[] {
  return (orders ?? []).filter((o) => canRideWith(o, today, business))
}

/**
 * How far back a pending order can still be THE order a conversation is about.
 *
 * "We missed you yesterday, can you come Saturday?" reschedules a row dated a
 * few days ago - that is what amendments are for. Weeks ago is history: the
 * parcel went out and the rider never marked it (measured 9 Oct: 4,963
 * pending rows more than a week past their day, 1,315 within the week).
 * Marie-Ange, 9 Oct: ordering Sun Protection Sleeves while her 31 Aug Spatula
 * Tongs, delivered and unmarked, was offered as the order this reply "updates".
 */
export const AMEND_WINDOW_DAYS = 7

/** YYYY-MM-DD moved by whole days, field-by-field so a bare date never drifts through UTC. */
export function shiftYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  if (!y || !m || !d) return ymd
  const moved = new Date(y, m - 1, d + days)
  return `${moved.getFullYear()}-${String(moved.getMonth() + 1).padStart(2, '0')}-${String(moved.getDate()).padStart(2, '0')}`
}

/**
 * May this open order be rewritten by what the conversation now says? Ahead,
 * today, or missed within the last AMEND_WINDOW_DAYS. Older pending rows are
 * left alone and the panel starts a new order instead.
 */
export function isAmendable(order: RideCandidate, today: string): boolean {
  const day = order.deliveryDate?.slice(0, 10)
  if (!day || needsOrderDateReview(order)) return false
  return day >= shiftYmd(today, -AMEND_WINDOW_DAYS)
}

/** The open orders a conversation can still be about, in the order given. */
export function amendableOrders<T extends RideCandidate>(orders: readonly T[] | undefined, today: string): T[] {
  return (orders ?? []).filter((o) => isAmendable(o, today))
}

/** A family can share a phone. Two conflicting full names are a reason to
 * stop automatic linking. A match is never proof to book, amend or dispatch.
 * Preserve the ordinary checks for partial names and missing profiles. */
export function differentRecipients(first: unknown, second: unknown): boolean {
  const parts = (value: unknown) => {
    if (typeof value !== 'string') return []
    const words = value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/^(?:mrs?|miss|ms|mme|mlle|monsieur|madame)\.?\s+/,'').trim()
    if (!words || /^(?:facebook user|whatsapp user|unknown customer|no name)$/.test(words) || /\d/.test(words)) return []
    return words.split(/[^\p{L}]+/u).filter(word=>word.length>1)
  }
  const a = parts(first), b = parts(second)
  return a.length >= 2 && b.length >= 2 && a.some(word=>!b.includes(word)) && b.some(word=>!a.includes(word))
}
