/**
 * Quick Order rules, ported verbatim from the Chrome extension
 * (public/extension/content.js) so the dashboard and the extension price and
 * schedule an order identically.
 *
 * These were previously only reachable inside a content script that depends on
 * `chrome.storage`, which is why they are re-expressed here as pure functions.
 * Any change to pricing or delivery scheduling must be made in BOTH places or
 * the same basket will quote two different totals depending on where the agent
 * happened to be working.
 */

export const MAX_QUICK_ORDER_QTY = 50

export type QuickOrderProduct = {
  id: string
  name: string
  price: number | string | null
  image_url?: string | null
  /** Map of "quantity" -> bundle price, e.g. { "2": 850, "3": 1200 }. */
  bundle_prices?: Record<string, number | string> | null
  is_b1g1?: boolean | null
  has_variants?: boolean | null
  /**
   * Owner-set "on hand IS zero" - the only trustworthy empty in the schema.
   * A `quantity` of 0 means "nobody has counted it", so stock must never be
   * inferred from a count.
   */
  sold_out?: boolean | null
  variants?: QuickOrderVariant[]
}

export type QuickOrderVariant = {
  id: string
  product_id: string
  attribute_name: string
  attribute_value: string
  /**
   * NOT a stock level you can act on. `product_variants` has no
   * `last_counted_at`, so 0 cannot be distinguished from "never counted" - and
   * 22 of 49 live rows sit at 0 on products that are demonstrably in stock
   * (66W Powerbank: 11 in zone D, all 3 models 0). Only a value > 0 is
   * information; never disable or hide an option because this is 0.
   */
  quantity?: number | null
  price_override?: number | string | null
}

/** Admin-managed closure, inclusive of both ends. */
export type Holiday = { start: string; end: string }

/**
 * Single-unit price as a number.
 *
 * Postgres returns `numeric` columns as strings, so `product.price` is a string
 * at runtime often enough that multiplying it directly silently concatenates.
 */
export function unitPrice(product: QuickOrderProduct | null | undefined): number {
  return Number.parseFloat(String(product?.price ?? 0)) || 0
}

type Tier = { n: number; price: number }

/** The usable qty -> price tiers, as numbers. */
function tiersOf(product: QuickOrderProduct | null | undefined): Tier[] {
  const bundles = product?.bundle_prices
  if (!bundles || typeof bundles !== 'object') return []
  return Object.keys(bundles)
    .map(k => ({ n: Number.parseInt(k, 10), price: Number.parseFloat(String(bundles[k])) }))
    .filter(t => t.n > 0 && t.price > 0)
}

/**
 * Units in one sellable set, or 0 when the product is sold singly.
 *
 * "Sold only in sets" is an EXISTING owner convention, not a new idea: no
 * single price (`price` 0) plus a bundle tier is how 8 products are already
 * set up - Cozy Stool {"4":1075}, Microfiber Towel {"6":475}, Ice Cube Mold
 * {"3":475}. Derived from that rather than stored in a new column, so the rule
 * matches the data that already exists and needs no migration.
 *
 * A SET IS ORTHOGONAL TO A VARIANT, which is why it lives on the product and
 * not in product_variants: Cozy Stool is sold as a set of 4 AND the client
 * picks the colour. The set is the packaging, the variant is the choice inside
 * it. Modelling the set as a variant would collide with the colour axis, and
 * product_variants holds exactly one axis per product today.
 */
export function setSize(product: QuickOrderProduct | null | undefined): number {
  if (unitPrice(product) > 0) return 0
  const tiers = tiersOf(product)
  if (!tiers.length) return 0
  return Math.min(...tiers.map(t => t.n))
}

/**
 * Cheapest way to buy `qty` units, allowing bundle tiers to be combined.
 *
 * A greedy "use the biggest bundle first" pass is wrong: with tiers of 2 for
 * Rs850 and 3 for Rs1200, five units is 1200+850 = Rs2050, which greedy finds,
 * but for four units greedy would take 3+1 (1200+unit) when 2+2 (Rs1700) can be
 * cheaper. So this is a small unbounded-knapsack over the tiers.
 *
 * B1G1 deliberately does NOT reduce the price - the free unit is bonus stock
 * that ships with the order, and the customer still pays the full unit price.
 *
 * SET-ONLY PRODUCTS TOOK A DIFFERENT PATH AND IT PAID RS 0. With `price` 0 the
 * single-unit step below is `cost[i-1] + 0`, which is cheaper than ANY tier, so
 * the knapsack "bought" singles at no cost and every quantity came back free -
 * measured on all 8 products, including at the correct set size (Cozy Stool
 * qty 4 -> Rs 0, not Rs 1075). 12 live orders are already booked at Rs 0.
 * So when there is no single price, singles are not a purchasable option:
 * price the smallest combination of whole SETS that covers the quantity.
 */
export function priceFor(product: QuickOrderProduct | null | undefined, qty: number): number {
  const q = Math.max(0, Number.parseInt(String(qty), 10) || 0)
  if (q === 0 || !product) return 0

  const unit = unitPrice(product)
  const tiers = tiersOf(product)
  const set = setSize(product)

  if (set > 0) {
    // Set-only. Overshoot is allowed and required: asking for 1 of a set of 4
    // must charge for the whole set, so search up to one extra full set past q
    // and take the cheapest way to cover AT LEAST q.
    const biggest = Math.max(...tiers.map(t => t.n))
    const cap = q + biggest
    const cost = new Array<number>(cap + 1).fill(Number.POSITIVE_INFINITY)
    cost[0] = 0
    for (let i = 1; i <= cap; i++) {
      for (const t of tiers) {
        if (t.n <= i && cost[i - t.n] + t.price < cost[i]) cost[i] = cost[i - t.n] + t.price
      }
    }
    let best = Number.POSITIVE_INFINITY
    for (let i = q; i <= cap; i++) if (cost[i] < best) best = cost[i]
    // Unreachable in practice (one set always covers), but never return 0 for
    // something that is genuinely for sale.
    return Number.isFinite(best) ? best : 0
  }

  if (tiers.length) {
    const cost = new Array<number>(q + 1).fill(Number.POSITIVE_INFINITY)
    cost[0] = 0
    for (let i = 1; i <= q; i++) {
      cost[i] = cost[i - 1] + unit
      for (const t of tiers) {
        if (t.n <= i && cost[i - t.n] + t.price < cost[i]) cost[i] = cost[i - t.n] + t.price
      }
    }
    if (Number.isFinite(cost[q])) return cost[q]
  }
  return unit * q
}

/**
 * Which packs actually make up `qty`, biggest first - e.g. [10] or [10, 5].
 *
 * WHY THIS EXISTS: `setSize()` returns the SMALLEST tier, so a product sold as
 * both a 5-pack and a 10-pack always labelled itself "Set of 5" even when the
 * customer bought the 10 - the price was already right (the knapsack picks the
 * 10-pack), only the text lied. Owner's rule is that a product can be sold by
 * sets regardless of the number, so the label has to name the pack that was
 * really used.
 *
 * Deliberately the SAME dynamic program as priceFor(), including how ties are
 * broken, so the text can never describe a different combination from the one
 * that was charged. If priceFor changes, this must change with it.
 *
 * Every product live today has exactly one tier, and with one tier this can
 * only ever return that tier - so the label is unchanged for all of them.
 */
export function setsUsedFor(
  product: QuickOrderProduct | null | undefined,
  qty: number,
): number[] {
  if (setSize(product) <= 0) return []
  const tiers = tiersOf(product)
  if (!tiers.length) return []
  const q = Math.max(0, Number.parseInt(String(qty), 10) || 0)
  if (q === 0) return []

  const biggest = Math.max(...tiers.map(t => t.n))
  const cap = q + biggest
  const cost = new Array<number>(cap + 1).fill(Number.POSITIVE_INFINITY)
  const pick = new Array<number>(cap + 1).fill(0)
  cost[0] = 0
  for (let i = 1; i <= cap; i++) {
    for (const t of tiers) {
      if (t.n <= i && cost[i - t.n] + t.price < cost[i]) {
        cost[i] = cost[i - t.n] + t.price
        pick[i] = t.n
      }
    }
  }
  let bestAt = -1
  let best = Number.POSITIVE_INFINITY
  for (let i = q; i <= cap; i++) {
    if (cost[i] < best) {
      best = cost[i]
      bestAt = i
    }
  }
  if (bestAt < 0) return []

  const out: number[] = []
  for (let i = bestAt; i > 0 && pick[i] > 0; i -= pick[i]) out.push(pick[i])
  return out.sort((a, b) => b - a)
}

/**
 * The " - Set of N" marker for a set-only product at this quantity, or '' when
 * the product is not sold in sets.
 *
 * Set-only ONLY. offerLabel() must not be used for order text: it also returns
 * multi-buy wording like "2 for Rs850" for products that have a unit price, and
 * appending that to an order line would rewrite the text of every tiered
 * product and break the name matching against deliveries.
 */
export function setTextFor(
  product: QuickOrderProduct | null | undefined,
  qty?: number,
): string {
  const set = setSize(product)
  if (set <= 0) return ''
  const sets = qty === undefined ? [] : setsUsedFor(product, qty)
  return sets.length ? setsLabel(sets) : `Set of ${set}`
}

/**
 * "Set of 10", "2 x Set of 10" when a pack repeats, "Set of 10 & 5" when packs
 * are mixed.
 *
 * The repeat count matters on a picking slip: two 10-packs and one 10-pack are
 * different things to load, and collapsing both to "Set of 10" is the quiet
 * ambiguity that causes a short delivery.
 *
 * FORMAT IS CONSTRAINED BY THE WIRE FORMAT, not by taste - stripSetSuffix() has
 * the matching reader:
 *  - separator is "&", never "+", because splitParts() splits products on "+"
 *  - the count is a PREFIX ("2 x Set of 10"), because a trailing "xN" is how
 *    quantity is encoded.
 */
function setsLabel(sets: number[]): string {
  if (!sets.length) return ''
  const counts = new Map<number, number>()
  for (const n of sets) counts.set(n, (counts.get(n) ?? 0) + 1)
  const parts = [...counts.entries()].map(([n, c], i) =>
    // "Set of" is written once, so a mixed label reads "Set of 10 & 5".
    i === 0 ? (c > 1 ? `${c} x Set of ${n}` : `Set of ${n}`) : c > 1 ? `${c} x ${n}` : `${n}`,
  )
  return parts.join(' & ')
}

/**
 * Short badge describing the active offer, e.g. "B1G1", "Set of 4" or
 * "2 for Rs850".
 *
 * A set is packaging, not a discount: "4 for Rs1075" reads as an optional deal
 * on a product you could also buy singly, which is exactly what these cannot
 * be sold as.
 */
export function offerLabel(
  product: QuickOrderProduct | null | undefined,
  qty?: number,
): string {
  if (!product) return ''
  if (product.is_b1g1) return 'B1G1'
  const set = setSize(product)
  // With a quantity in hand, name the pack actually used; without one there is
  // nothing to infer from, so fall back to the smallest.
  if (set > 0) {
    const sets = qty === undefined ? [] : setsUsedFor(product, qty)
    return sets.length ? setsLabel(sets) : `Set of ${set}`
  }
  const tiers = tiersOf(product).sort((a, b) => a.n - b.n)
  if (tiers.length) return `${tiers[0].n} for Rs${Math.round(tiers[0].price)}`
  return ''
}

/**
 * Order text for a product. The set size is written ONLY when the product has
 * no variant:
 *
 *   variants    -> "Cozy Stool - Blue"        (set omitted)
 *   no variants -> "Mirror Film - Set of 4"
 *
 * The variant is the more useful suffix - it is what the client chose and what
 * has to be picked off the shelf - so the set becomes noise next to it. With no
 * variant there is nothing else to say, and the marker is what distinguishes a
 * set from a single unit.
 *
 * This is what the live data already does, unanimously: Cozy Stool (variants)
 * is 0 of 20 orders carrying "Set of", while Welding Rod is 100/100, USB Light
 * 19/19 and Mirror Film 20/27.
 *
 * The 9 products with the set baked into products.name emit it as part of the
 * name either way. stripSetSuffix() keeps parsing every form, so this governs
 * what we WRITE, never what we can READ.
 *
 * B1G1 is deliberately NOT appended for variant products - see itemText in
 * inventory-content.tsx; the flag is re-derived when the line is stored.
 */
export function orderTextFor(
  product: QuickOrderProduct | null | undefined,
  variantValue?: string | null,
  qty?: number,
): string {
  if (!product) return ''
  if (variantValue) return `${product.name} - ${variantValue}`
  const set = setSize(product)
  if (set <= 0) return product.name
  // Name the pack that was really sold. Omitting qty keeps the old smallest-tier
  // text, which is what every single-tier product produces anyway.
  const sets = qty === undefined ? [] : setsUsedFor(product, qty)
  return `${product.name} - ${sets.length ? setsLabel(sets) : `Set of ${set}`}`
}

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Sundays and admin-configured closures are never delivery days. */
export function isNonWorkingDay(d: Date, holidays: Holiday[]): boolean {
  if (d.getDay() === 0) return true
  const s = ymd(d)
  return holidays.some((h) => h.start && s >= h.start && s <= (h.end || h.start))
}

function addWorkingDays(from: Date, n: number, holidays: Holiday[]): Date {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  let added = 0
  let guard = 0
  while (added < n && guard < 60) {
    d.setDate(d.getDate() + 1)
    if (!isNonWorkingDay(d, holidays)) added++
    guard++
  }
  return d
}

/**
 * The next day the vans actually run after `from`.
 *
 * Reuses the SAME closure list the extension and quick-order already obey, so
 * a day the admin has closed can never be offered as the day to move work TO.
 * `from` is a plain YYYY-MM-DD; parsed field-by-field because `new Date(s)`
 * treats a bare date as UTC and shifts it a day backwards in Mauritius.
 */
export function nextWorkingDay(from: string, holidays: Holiday[]): string {
  const [y, m, d] = from.split('-').map(Number)
  if (!y || !m || !d) return from
  return ymd(addWorkingDays(new Date(y, m - 1, d), 1, holidays))
}

/**
 * First date strictly after `from` landing on `target` weekday. When that day
 * is closed (holiday), the vans run on the next working day after it - NOT a
 * week later. On Sat 31 Oct 2026 the "Saturday -> Monday" scheme hit the
 * 2 Nov holiday and jumped to Monday 9 Nov; 44 customers were promised it.
 */
function nextDateForWeekday(from: Date, target: number, holidays: Holiday[]): Date {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  for (let i = 0; i < 7; i++) {
    d.setDate(d.getDate() + 1)
    if (d.getDay() === target) return isNonWorkingDay(d, holidays) ? addWorkingDays(d, 1, holidays) : d
  }
  return addWorkingDays(from, 1, holidays)
}

/** Weekday (0-6) the admin mapped today's orders to, or null when today has no mapping. */
function schemeTargetFor(now: Date, scheme: Record<string, string | number | null | undefined>): number | null {
  const target = scheme?.[String(now.getDay())]
  if (target === undefined || target === null || target === '') return null
  const t = Number.parseInt(String(target), 10)
  return t >= 0 && t <= 6 ? t : null
}

function isAfterCutoff(now: Date, cutoff: string): boolean {
  const [ch, cm] = (cutoff || '20:00').split(':').map(Number)
  return now.getHours() > ch || (now.getHours() === ch && now.getMinutes() >= cm)
}

export type DeliveryDate = {
  /** YYYY-MM-DD, safe to send straight to the order API. */
  date: string
  /** True when the order missed today's cut-off and slipped an extra day. */
  afterCutoff: boolean
  /** True when an admin weekday scheme decided the date instead of the cut-off. */
  fromScheme: boolean
}

/**
 * The default delivery date for an order placed now.
 *
 * Two independent rules, and the scheme wins:
 *  - if the admin mapped today's weekday to a target weekday, deliver on the
 *    next occurrence of that weekday (or the working day after it when it is a
 *    holiday) and ignore the cut-off entirely - a Saturday evening order still
 *    makes the Monday run; else
 *  - next working day, or the one after when we are past the cut-off.
 */
export function computeDefaultDeliveryDate(
  now: Date,
  cutoff: string,
  scheme: Record<string, string | number | null | undefined>,
  holidays: Holiday[],
): DeliveryDate {
  const t = schemeTargetFor(now, scheme)
  if (t !== null) return { date: ymd(nextDateForWeekday(now, t, holidays)), afterCutoff: false, fromScheme: true }

  const afterCutoff = isAfterCutoff(now, cutoff)
  return {
    date: ymd(addWorkingDays(now, afterCutoff ? 2 : 1, holidays)),
    afterCutoff,
    fromScheme: false,
  }
}

/**
 * An admin-pinned "general delivery date" (extension_settings.pinned_delivery_date)
 * overrides the cut-off/scheme rule while it is still today or later; once the
 * day has passed it is ignored, so a forgotten pin can never promise the past.
 */
export function activePinnedDeliveryDate(pinned: string | null | undefined, now: Date, holidays: Holiday[] = []): string | null {
  if (!pinned) return null
  // Postgres `date` can arrive as an ISO timestamp; keep the calendar day only.
  const day = pinned.slice(0, 10)
  // A pin on TODAY has expired: today's sheets are printed and the vans are out. 11 Nov: the pin still read 11 Nov that
  // morning, so seven orders booked from 07:36 were dated the same day and came back "not on delivery list".
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day <= ymd(now)) return null
  const [y, m, d] = day.split('-').map(Number)
  // A pin on a Sunday or a holiday is never offered - the vans do not run.
  return isNonWorkingDay(new Date(y, m - 1, d), holidays) ? null : day
}

/**
 * The first day an order placed now will be delivered: the pin when there is
 * one, else the scheme/cut-off rule. The pin names the NEXT run, so an order
 * past the cut-off has missed it and slips to the working day after - unless
 * the pin is already further out than the next run (stock arriving later),
 * in which case nothing is missed and the pin stands. Days with a scheme
 * mapping have no cut-off (see computeDefaultDeliveryDate), so neither does
 * the pin on those days.
 */
export function firstDeliveryDate(
  now: Date,
  cutoff: string,
  scheme: Record<string, string | number | null | undefined>,
  holidays: Holiday[],
  pinned?: string | null,
): string {
  const pin = activePinnedDeliveryDate(pinned, now, holidays)
  if (!pin) return computeDefaultDeliveryDate(now, cutoff, scheme, holidays).date
  if (schemeTargetFor(now, scheme) !== null || !isAfterCutoff(now, cutoff)) return pin
  const nextRun = ymd(addWorkingDays(now, 1, holidays))
  return pin <= nextRun ? nextWorkingDay(pin, holidays) : pin
}

/**
 * The delivery days that can honestly be offered to a customer right now: the
 * default date first, then the following working days. One source for both
 * the Quick Order chips and the facts handed to the AI, so the agent and the
 * draft can never propose different days.
 */
export function upcomingDeliveryDates(
  now: Date,
  cutoff: string,
  scheme: Record<string, string | number | null | undefined>,
  holidays: Holiday[],
  count = 4,
  pinned?: string | null,
): string[] {
  const first = firstDeliveryDate(now, cutoff, scheme, holidays, pinned)
  const out = [first]
  let cursor = first
  while (out.length < count) {
    cursor = nextWorkingDay(cursor, holidays)
    if (cursor === out[out.length - 1]) break
    out.push(cursor)
  }
  return out
}

/** "Tue 16 Sep" for a YYYY-MM-DD, parsed field-by-field to avoid the UTC day shift. */
export function deliveryDayLabel(ymdDate: string, locale = 'en-GB'): string {
  const [y, m, d] = ymdDate.split('-').map(Number)
  if (!y || !m || !d) return ymdDate
  return new Date(y, m - 1, d).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })
}

/**
 * Best-effort Mauritian mobile number found in free text.
 *
 * Local mobiles are 8 digits starting with 5, and customers write them with
 * spaces, dashes or a +230 prefix. Returns the normalised 8 digits.
 */
export function extractPhone(text: string): string | null {
  return extractPhones(text)[0] ?? null
}

/**
 * Every distinct mobile in the text, in order of appearance. A thread often
 * carries more than one: "59528577/ 57547825" then "mo mal met number ... la
 * 59428577" (Mamzelle Da, 11 Oct) - the order lived under the corrected third
 * number while the first one read as her phone.
 */
export function extractPhones(text: string): string[] {
  if (!text) return []
  const found: string[] = []
  for (const digits of allMobiles(text)) {
    if (!isOurBusinessLine(digits) && !found.includes(digits)) found.push(digits)
  }
  return found
}

/**
 * Our own WhatsApp business lines (Destockage By Moris, Made By Moris). They
 * sit in every WhatsApp thread header and the AI quotes them ("Our contact
 * number is +23052500684"), so a transcript scan used to read OUR number as
 * the customer's: Sunita (AK-1006169, 23 Sep) was booked on 52500684 and the
 * rider had nobody to call. A customer can never be reached on these.
 */
export const OUR_BUSINESS_LINES = ['52500684', '59406784'] as const

export function isOurBusinessLine(raw: string): boolean {
  const digits = localContactDigits(raw) ?? raw.replace(/\D/g, '')
  return (OUR_BUSINESS_LINES as readonly string[]).includes(digits)
}

function allMobiles(text: string): string[] {
  // Links carry long digit ids (Meta's "Learn More" notice ends in .../564030381383143,
  // which used to read as 5640 3038): drop them before looking for a number.
  const withoutLinks = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
  // Keep digits, '+' and the separators customers actually type between groups.
  const cleaned = withoutLinks.replace(/[^\d+\s.\-]/g, ' ')
  // A candidate is a run of exactly 8 digits (optionally split 4/4, optionally
  // prefixed +230). Digits glued on either side mean it is part of a longer id.
  const re = /(?:\+?230[\s.\-]*)?(5\d{3})[\s.\-]*(\d{4})(?![\d])/g
  const found: string[] = []
  for (const match of cleaned.matchAll(re)) {
    const start = match.index ?? 0
    const before = cleaned[start - 1]
    if (before && /\d/.test(before)) continue
    const digits = match[1] + match[2]
    // "2305xxxxxxx" written without a separator: the group itself is a valid mobile.
    if (/^5\d{7}$/.test(digits) && !found.includes(digits)) found.push(digits)
  }
  return found
}

/** A Mauritian fixed line: 7 digits starting 2 / 4 / 6 (the island's exchanges) or 8 (Rodrigues). */
export const isLandline = (digits: string): boolean => /^[2468]\d{6}$/.test(digits)

/**
 * The digits of a number the rider can be given - a local mobile or a fixed
 * line, with a +230 prefix removed - or null when the text is neither.
 */
export function localContactDigits(raw: string): string | null {
  let digits = raw.replace(/\D/g, '')
  if ((digits.length === 10 || digits.length === 11) && digits.startsWith('230')) digits = digits.slice(3)
  return /^5\d{7}$/.test(digits) || isLandline(digits) ? digits : null
}

/**
 * Every distinct fixed line (landline) in the text, in order of appearance.
 *
 * "6868850 Floreal" (Geraldine Loumeau Raffray, 12 Oct) was answered "Contact
 * number please" twice: only mobiles were read, yet the team books orders on
 * fixed lines - 46 of 9,532 orders in 90 days carry one as the main contact.
 * A landline is 7 digits written "686 8850", "686-8850" or glued, optionally
 * after +230. The shape is short enough to appear by accident, so the run has
 * to stand on its own: not right after "Rs" (a price), not the tail of a
 * longer number ("5 8017304" is a mobile with a stray space, "+230 5903 7804"
 * starts with 230) and not followed by more digits ("2613560 59495601" keeps
 * only the mobile - the landline beside it is a second number at most).
 */
export function extractLandlines(text: string): string[] {
  if (!text) return []
  const withoutLinks = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
  const re = /(?<!\d[\s.\-]?)(?<!\brs\.?\s{0,2})(?:\+?230[\s.\-]?)?([2468]\d{2})[\s.\-]?(\d{4})(?![\s.\-]?\d)/gi
  const found: string[] = []
  for (const match of withoutLinks.matchAll(re)) {
    const digits = match[1] + match[2]
    if (!found.includes(digits)) found.push(digits)
  }
  return found
}
