/**
 * POSTPONED WITH ANOTHER ITEM (owner, 12 Nov: "if postpone, need to be able to change item also").
 *
 * The client says "come back another day, and bring X instead" (another product, or more / fewer units). The order
 * then carries the NEW item for its new day, and the change is written on it as one note segment:
 *
 *   ITEM CHANGED 2026-11-12 by Ouwais: was 2 x Pest Repellent Rs 950 -> now 3 x Tile Filler Rs 1250
 *
 * The date is the ROUND the change was made on. For that day everything that asks "what was on the van" - the By-day
 * table, the returns list, the reconciliation - still reads the item as it WAS; from the next day on the order is
 * simply the new item. The wording avoids "booked N x" and "-> took" on purpose: those phrases mean a delivery.
 */
export type ItemChange = {
  day: string
  by: string
  was: { qty: number; product: string; amount: number }
  now: { qty: number; product: string; amount: number }
}

const SEGMENT = /^ITEM CHANGED (\d{4}-\d{2}-\d{2}) by (.+?): was (\d+) x (.+?) Rs (-?\d+(?:\.\d+)?) -> now (\d+) x (.+?) Rs (-?\d+(?:\.\d+)?)$/
const segments = (notes: string | null | undefined) => (notes ?? '').split(' | ').map((s) => s.trim()).filter(Boolean)

export function itemChangeNote(c: ItemChange): string {
  return `ITEM CHANGED ${c.day} by ${c.by}: was ${c.was.qty} x ${c.was.product} Rs ${c.was.amount} -> now ${c.now.qty} x ${c.now.product} Rs ${c.now.amount}`
}

/** The change recorded on `day`'s round (or the latest one when no day is given). */
export function readItemChange(notes: string | null | undefined, day?: string): ItemChange | null {
  let found: ItemChange | null = null
  for (const s of segments(notes)) {
    const m = SEGMENT.exec(s)
    if (!m || (day && m[1] !== day)) continue
    found = { day: m[1], by: m[2], was: { qty: Number(m[3]), product: m[4].trim(), amount: Number(m[5]) }, now: { qty: Number(m[6]), product: m[7].trim(), amount: Number(m[8]) } }
  }
  return found
}

export type DeliveryRevision = { bookedQty: number; bookedProduct: string; tookQty: number; tookProduct: string }

/**
 * A DELIVERY'S "CHANGED BY ..: booked N x A Rs .. -> took M x B Rs .." notes, read as ONE change. An order can be
 * changed more than once (Jacques, Hishaam 13 Nov: the rider wrote "booked a sealer -> took 2 Pipe Dredging Agent",
 * then Agent 001 corrected it to "booked a sealer -> took a sealer"). The first note is what was really BOOKED, the
 * last one is what the client finally TOOK; reading only the first made a sealer "come back" that had been delivered.
 */
export function readDeliveryRevision(notes: string | null | undefined): DeliveryRevision | null {
  const all = [...(notes ?? '').matchAll(/booked (\d+) x (.+?) Rs [\d,]+ -> took (\d+) x (.+?) Rs [\d,]+/g)]
  if (!all.length) return null
  const first = all[0], last = all[all.length - 1]
  const revision = { bookedQty: Number(first[1]), bookedProduct: first[2].trim(), tookQty: Number(last[3]), tookProduct: last[4].trim() }
  // The note can still name the item as it was BEFORE a postpone-with-another-item (Sarita, Jeffrey 13 Nov: broom ->
  // floor cleaner on the 12th, delivered the 13th as "booked a broom -> took a floor cleaner"). The sheet printed the
  // NEW item, so that is what was booked; reading the old one invented a broom coming back and a floor cleaner not loaded.
  const change = readItemChange(notes)
  if (change && change.was.product.toLowerCase() === revision.bookedProduct.toLowerCase() && change.now.product.toLowerCase() !== revision.bookedProduct.toLowerCase()) {
    revision.bookedProduct = change.now.product
    revision.bookedQty = change.now.qty
  }
  return revision
}

/** The notes without any item-change segment (what a person typed). */
export function withoutItemChange(notes: string | null | undefined): string {
  return segments(notes).filter((s) => !s.startsWith('ITEM CHANGED ')).join(' | ')
}

/** The hand-back line written for the booked units that come back to the store. */
export const ITEM_CHANGE_LINE = /client wants .+ instead/i
