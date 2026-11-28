/**
 * "We can deliver next week instead" - changing an order that already exists.
 *
 * Until now the inbox could only CREATE an order. When a customer asked to move
 * the day, change the quantity, deliver somewhere else or swap the item, the
 * agent promised it in the chat and the row in Deliveries kept its old values,
 * so the rider still went on the old day to the old address. (Measured 18 Sep:
 * 179 open future orders across 5 different creators, so this happens on other
 * agents' orders too.)
 *
 * The Quick Order panel already holds what we are about to promise - the AI
 * fills it from the conversation. So an amendment is the DIFFERENCE between the
 * panel and the open order, applied when the message goes out.
 *
 * THE MESSAGE DECIDES, NOT THE PANEL. A field is only applied automatically
 * when the text being sent states the new value as a fact. A real draft on
 * Sungalee Malini's thread reads:
 *
 *   "...we can deliver next week instead. Should we deliver to Rose Hill or do
 *    you prefer another location? Please confirm ... for Monday 21 September."
 *
 * The day is promised, so the date moves. The address is still a QUESTION, and
 * the panel happened to hold a stale "Ebene" - applying that silently would
 * have sent the rider to an address nobody agreed to. Unconfirmed changes are
 * listed for the agent to tick instead of being written behind their back.
 */

import { wantsDifferentItem } from './after-sales'
import { workingHoursLocality } from './locality-match'

/** The order fields a conversation is allowed to change after the fact. */
export type AmendableField = 'deliveryDate' | 'qty' | 'region' | 'product' | 'notes'

export type Amendment = {
  field: AmendableField
  /** What the order says today, for display. */
  from: string
  /** What the panel proposes, for display. */
  to: string
  /** The value to send to the server. */
  value: string | number
  /** The outgoing message states this new value as a fact: safe to apply. */
  confirmed: boolean
  /** Why it was not auto-selected, shown beside the unticked row. */
  hold?: string
}

const LABELS: Record<AmendableField, string> = {
  deliveryDate: 'Delivery date',
  qty: 'Quantity',
  region: 'Locality',
  product: 'Product',
  notes: 'Notes',
}

export function amendmentLabel(field: AmendableField): string {
  return LABELS[field]
}

/** Lowercase, accent-free, straight apostrophes ("d’Hotman" = "d'Hotman"), punctuation kept (sentence ends matter). */
function fold(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019\u02bc`´]/g, "'").toLowerCase()
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The whole phrase, on word boundaries: "quinze cantons no.1" is not inside "quinze cantons no.12". */
function phraseIn(sentence: string, folded: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(folded)}(?=$|[^a-z0-9])`).test(sentence)
}

/**
 * Sentences, so "deliver to Rose Hill?" can be told apart from "deliver to
 * Rose Hill." A newline ends a sentence too: the confirmation template is a
 * list of lines, most of which carry no full stop.
 */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * Does the message ASSERT this value, or only ask about it?
 *
 * A sentence ending in "?" is a question - the customer has not agreed yet, so
 * whatever it mentions is not a promise we can act on.
 */
function assertedIn(text: string, matches: (sentence: string) => boolean): { stated: boolean; askedOnly: boolean } {
  const hits = sentences(text).filter((s) => matches(fold(s)))
  if (!hits.length) return { stated: false, askedOnly: false }
  const asserted = hits.filter((s) => !s.trimEnd().endsWith('?'))
  return { stated: asserted.length > 0, askedOnly: asserted.length === 0 }
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

/**
 * Does the sentence name this date?
 *
 * Accepts "Monday 21 September", "21 Sept", "21/09", "2026-09-21" and a bare
 * weekday when the sentence carries no competing day number. A bare day number
 * alone is NOT enough: "Rs 375" and "12 tablets" are digits too.
 */
function namesDate(sentence: string, ymd: string): boolean {
  const [y, m, d] = ymd.split('-').map(Number)
  if (!y || !m || !d) return false
  const weekday = WEEKDAYS[new Date(y, m - 1, d).getDay()]
  const month = MONTHS[m - 1]
  const monthShort = month.slice(0, 3)

  const numeric = new RegExp(`\\b${d}\\s*[/-]\\s*0?${m}\\b|\\b${y}-0?${m}-0?${d}\\b`)
  if (numeric.test(sentence)) return true

  const dayNumber = new RegExp(`\\b${d}(?:st|nd|rd|th)?\\b`)
  const hasDay = dayNumber.test(sentence)
  const hasMonth = new RegExp(`\\b${monthShort}[a-z]*\\b`).test(sentence)
  const hasWeekday = new RegExp(`\\b${weekday}\\b`).test(sentence)

  if (hasDay && (hasMonth || hasWeekday)) return true
  // "We'll come Monday" - trustworthy only when no other number could be the day.
  return hasWeekday && !/\b\d{1,2}\b/.test(sentence.replace(/rs\.?\s*\d[\d,.]*/g, ''))
}

/** Quantities the sentence actually states: "2 x", "x2", "3 pcs", "qty 2". */
function statedQuantities(sentence: string): number[] {
  const found: number[] = []
  const patterns = [
    /\b(\d{1,3})\s*(?:x|×)\b/g,
    /\b(?:x|×)\s*(\d{1,3})\b/g,
    /\b(\d{1,3})\s*(?:pcs|pieces?|units?|nos)\b/g,
    /\bqty\s*:?\s*(\d{1,3})\b/g,
    /\b(?:quantity|quantite)\s*(?:to|:)?\s*(\d{1,3})\b/g,
  ]
  for (const re of patterns) {
    for (const match of sentence.matchAll(re)) found.push(Number(match[1]))
  }
  return found
}

/**
 * Quantities stated about the ORDER, with the product's own name blanked
 * first. "the 3Pcs Baking Set does not have colour options" states no count
 * - yet it moved Yushi's order to qty 3 on 7 Oct (#505). A pack size glued to
 * the next word ("3 pcs baking set") is a name too; "updated to 2 pcs" is not.
 */
function quantitiesStated(sentence: string, productName: string | null): number[] {
  let text = sentence
  const name = productName ? fold(productName).trim() : ''
  if (name) text = text.split(name).join(' ')
  text = text.replace(/\b\d{1,3}\s*(?:pcs|pieces?|pc)\s+(?=[a-z])/g, ' ')
  return statedQuantities(text)
}

/** Words worth matching on: drops sizes, counts and filler from a product name. */
function distinctiveWords(name: string): string[] {
  return fold(name)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !['the', 'and', 'for', 'with', 'pcs', 'set', 'pack'].includes(w))
}

/**
 * Does the sentence name this product or locality? The full phrase counts, and
 * so do two or more distinctive words - "EMS massager" for "EMS Foot Massager",
 * the same "touch" rule the ad-product override already uses.
 */
function namesThing(sentence: string, value: string): boolean {
  const folded = fold(value).trim()
  if (!folded) return false
  if (sentence.includes(folded)) return true
  const words = distinctiveWords(value)
  if (words.length < 2) return false
  const present = words.filter((w) => new RegExp(`\\b${w}\\b`).test(sentence))
  return present.length >= Math.min(2, words.length)
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
}

/** Words that make an outgoing sentence a promise about where the parcel goes. */
const SENDING = /\b(deliver\w*|deliveries|send\w*|sent|bring\w*|drop\w*|ship\w*|come|coming|arrive\w*|reach\w*|livr\w*|apport\w*|amenn?\w*|depoz\w*)\b/i

/**
 * Which of the known localities a (folded) sentence names.
 *
 * Full names first: "Quinze Cantons No.1" shares its two distinctive words
 * with "Quinze Cantons No.2", "Saint Julien d'Hotman" with "Saint Julien
 * Village" - and on 7 Oct both orders were "promised" to the wrong twin
 * (#796, #643), because the two-word rule matched the sibling while the real
 * name was skipped as the current address. When any locality is named in
 * full only full names count (the longest when one contains another: "Ebene
 * Cybercity" over "Ebene"); the two-word rule is a fallback for when none is.
 */
function regionsNamedIn(sentence: string, regions: string[]): string[] {
  const exact = regions.filter((r) => r && phraseIn(sentence, fold(r).trim()))
  if (exact.length) {
    return exact.filter((r) => !exact.some((other) => other !== r && fold(other).includes(fold(r))))
  }
  return regions.filter((r) => r && namesThing(sentence, r))
}

/** Does the sentence name THIS locality - and not merely share words with it? */
function namesRegionIn(sentence: string, value: string, regions: string[]): boolean {
  if (!regions.length) return namesThing(sentence, value)
  return regionsNamedIn(sentence, regions).some((r) => sameText(r, value))
}

/**
 * A locality WE promised in this message that is not the one on the order.
 *
 * Only read from a sentence that also talks about sending the order, because
 * the agent's own words mention places for other reasons ("our Rose Hill team
 * packs it"). The panel path needs no such verb - a human picked it there on
 * purpose; here the message is the only evidence, so it has to be explicit.
 *
 * And it has to be the ONLY place under discussion. Two real drafts, 7 Oct:
 * "we can deliver to Roches Noires as well ... or should we keep it scheduled
 * for Pereybere?" moved the order to Roches Noires (#969); "deliver before
 * 12pm at Grand Bay, as you have an appointment in Rose Hill" moved it to Rose
 * Hill (#412). A message that names the current address, asks about a place,
 * or names two candidates is an open question, never a silent move.
 */
function promisedRegion(text: string, regions: string[], current: string | null): string | null {
  const promised = new Set<string>()
  const asked = new Set<string>()
  let namesCurrent = false
  for (const sentence of sentences(text)) {
    const folded = fold(sentence)
    const named = regionsNamedIn(folded, regions)
    if (current && named.some((r) => sameText(r, current))) namesCurrent = true
    // A question is an offer, not a promise: "Rose Hill or another location?"
    // leaves the address where it is. assertedIn re-checks this for the tick.
    if (sentence.trimEnd().endsWith('?')) {
      for (const r of named) asked.add(r)
      continue
    }
    if (!SENDING.test(folded)) continue
    for (const r of named) if (!sameText(r, current)) promised.add(r)
  }
  if (namesCurrent) return null
  const candidates = [...promised].filter((r) => !asked.has(r))
  if (candidates.length === 1) return candidates[0]
  // "deliver to Forest Side during working hours, and Eau Coulee after" names
  // two places on purpose: the rider comes in the day, so the working-hours
  // one is the address (S@b, 22 Oct - the order stayed on Curepipe).
  if (candidates.length > 1) {
    const byHours = workingHoursLocality(text, regions)
    if (byHours && candidates.includes(byHours)) return byHours
  }
  return null
}

/**
 * The one locality this outgoing text promises delivery to, when the panel has
 * none to compare with - same reading, no current address to protect.
 */
export function regionStatedIn(text: string, regions: string[]): string | null {
  return promisedRegion(text, regions, null)
}

/**
 * The one delivery day the text names, out of the days we actually deliver on
 * (null when none or several). The reply is what the customer reads, so the
 * order must say the same day - Salonee, 7 Oct: the draft said "Saturday 10
 * October" from DELIVERY DAYS AVAILABLE while the panel kept Friday (#931).
 */
export function dateStatedIn(text: string, options: string[]): string | null {
  const lines = sentences(text).map(fold)
  const named = options.filter((ymd) => lines.some((s) => namesDate(s, ymd)))
  return named.length === 1 ? named[0] : null
}

/** Words that make an outgoing sentence a promise about the order's contents. */
const ORDERING = /\b(order\w*|updat\w*|chang\w*|amend\w*|confirm\w*|reserv\w*|book\w*|put|total|komand\w*|chanj\w*)\b/i

/**
 * A quantity WE promised in this message that is not the one on the order.
 *
 * The twin of promisedRegion, and it exists for the same reason: the panel is
 * prefilled FROM the open order, so when the customer says "2 for me" and the
 * draft answers "I've updated your order to 2 x Magnetic Window Cleaner", the
 * panel still holds 1 and the plain diff is empty. The promise would go out
 * with the order still showing one unit, leaving the agent to fix the quantity
 * by hand - which is exactly what happened to Disha Sewdine on 23 Sep.
 *
 * Read only from a sentence that is about the order itself or names the
 * product, because our messages carry numbers for other reasons ("2 year
 * warranty", "open 7 days"). Prices are stripped first so "Rs 775 x 2" cannot
 * be mistaken for the count. Conflicting counts in one message return null:
 * "2 x this and 1 x that" is an add-on, not a change to this row.
 */
function promisedQuantity(text: string, current: number, productName: string | null): number | null {
  const found = new Set<number>()
  for (const sentence of sentences(text)) {
    // A question offers, it does not promise: "would you like 2 instead?"
    if (sentence.trimEnd().endsWith('?')) continue
    const folded = fold(sentence).replace(/rs\.?\s*\d[\d,.]*/g, ' ')
    const relevant = ORDERING.test(folded) || (productName ? namesThing(folded, productName) : false)
    if (!relevant) continue
    for (const q of quantitiesStated(folded, productName)) if (q > 0) found.add(q)
  }
  if (found.size !== 1) return null
  const only = [...found][0]
  return only === current ? null : only
}

export type OpenOrderSnapshot = {
  deliveryDate: string | null
  qty: number | null
  locality: string | null
  products: string | null
  notes?: string | null
}

export type ProposedOrder = {
  deliveryDate: string
  qty: number
  region: string
  productName: string | null
  notes?: string | null
}

/**
 * Colour words the way the model writes a note (English), so a French reply
 * or customer states an English note: "c'est noté pour les couleurs Beige,
 * Gris et Blanc" states "Colours: Beige, Grey, White" (Josie, 11 Oct - held
 * until then). Run AFTER the localities are scrubbed: Montagne Blanche, Terre
 * Rouge, Roches Noires and Black River are places, not colours. "rose" is
 * left alone for the same reason (Rose Hill, Rose Belle).
 */
function englishColours(folded: string): string {
  return folded
    .replace(/\bnoir(?:es?|s)?\b/g, 'black')
    .replace(/\bblanc(?:hes?|s)?\b/g, 'white')
    .replace(/\bgris(?:es?)?\b|\bgray\b/g, 'grey')
    .replace(/\bbleu(?:es?|s)?\b/g, 'blue')
    .replace(/\bcremes?\b/g, 'cream')
    .replace(/\bdore(?:es?|s)?\b/g, 'gold')
    .replace(/\brouges?\b/g, 'red')
    .replace(/\bvert(?:es?|s)?\b/g, 'green')
    .replace(/\bjaunes?\b/g, 'yellow')
    .replace(/\b(?:violet(?:tes?|s)?|mauves?)\b/g, 'purple')
    .replace(/\b(?:marrons?|brun(?:es?|s)?)\b/g, 'brown')
    .replace(/\bcolou?rs?\b|\bcouleurs?\b/g, 'colour')
}

const localityScrubs = new WeakMap<readonly string[], RegExp | null>()

/** One pattern for every locality we deliver to, longest first so "Rose Hill" goes before "Rose". */
function localityScrub(regions: readonly string[]): RegExp | null {
  if (!regions.length) return null
  const cached = localityScrubs.get(regions)
  if (cached !== undefined) return cached
  const names = [...new Set(regions.map((r) => fold(r).trim()).filter((r) => r.length > 2))].sort((a, b) => b.length - a.length)
  const re = names.length ? new RegExp(`(^|[^a-z0-9])(?:${names.map(escapeRegExp).join('|')})(?=$|[^a-z0-9])`, 'g') : null
  localityScrubs.set(regions, re)
  return re
}

/** The folded text with the places we deliver to blanked, then colours in English. */
function noteView(text: string, regions: readonly string[]): string {
  const scrub = localityScrub(regions)
  const folded = fold(text)
  return englishColours(scrub ? folded.replace(scrub, '$1 ') : folded)
}

/**
 * Does the sentence state what a LABELLED note records? "Colours: Black,
 * White": its values (after the label, split on commas) must all appear -
 * "Black and White noted for your set" states both, "Black or White?" is a
 * question and assertedIn holds it. Both sides are seen through noteView.
 */
function statesNote(sentence: string, note: string, regions: readonly string[]): boolean {
  const body = note.includes(':') ? note.slice(note.indexOf(':') + 1) : note
  const values = body.split(/[,;/]|\band\b|\bet\b/i).map((v) => noteView(v, regions).trim()).filter((v) => v.length > 1)
  if (!values.length) return false
  return values.every((v) => sentence.includes(v))
}

/** "Colours: Black" - a short label, a colon, a value. A sentence with a colon in it is not. */
const LABELLED_NOTE = /^[^:\n]{2,30}:\s*\S/

/**
 * Words a note shares with almost any reply without meaning the same thing:
 * grammar, politeness, and the parties - a note says "customer", the reply
 * says "you"; every reply names the rider and the delivery.
 */
const NOTE_FILLER = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'you', 'our', 'will', 'would', 'please', 'plz', 'can', 'could',
  'customer', 'client', 'she', 'her', 'his', 'him', 'they', 'them', 'are', 'was', 'were', 'been', 'has', 'have', 'had', 'not',
  'but', 'also', 'very', 'just', 'any', 'all', 'some', 'its', 'into', 'than', 'then', 'when', 'what', 'which', 'who', 'noted',
  'delivery', 'deliveries', 'deliver', 'rider', 'order', 'pour', 'avec', 'dans', 'les', 'des', 'une', 'est', 'sont', 'nous',
  'vous', 'elle', 'ils', 'que', 'qui', 'pas', 'svp', 'livraison', 'commande',
])

/**
 * The words that carry a free-text note, in a shape a paraphrase still hits:
 * folded, places blanked, colours in English, times glued ("2 pm" = "2pm",
 * "12.00" = "12:00", "1 hour" = "1hr"), filler dropped, plurals trimmed
 * ("calls" = "call", "exams" = "exam").
 */
function noteWords(text: string, regions: readonly string[]): string[] {
  return noteView(text, regions)
    .replace(/(\d{1,2})\s*(am|pm)\b/g, '$1$2')
    .replace(/(\d{1,2})\s*[h.:]\s*(\d{2})\b/g, '$1:$2')
    .replace(/(\d{1,2})\s*(?:hrs?|hours?|heures?|h)\b/g, '$1hr')
    .split(/[^a-z0-9:]+/)
    .filter((w) => w.length > 2 && !NOTE_FILLER.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
}

/**
 * Does this text carry the substance of a free-text note? "Rider to call after
 * 2pm as customer is busy with exams" is carried by "We'll make sure the rider
 * calls after 2pm since you're busy with exams" - most of its words, in other
 * grammar - and not by "Our rider will call you". A time or count in the note
 * must be there: "call before 4pm" is not carried by "the rider will call
 * before coming".
 *
 * Gina Sonoo, 11 Oct: the AI agent replied exactly that and the note was left
 * unwritten because the reply did not repeat the phrase verbatim - the rider
 * would never have known.
 */
function carriesNote(text: string, note: string, regions: readonly string[]): boolean {
  const wanted = [...new Set(noteWords(note, regions))]
  if (!wanted.length) return false
  const have = new Set(noteWords(text, regions))
  if (wanted.some((w) => /\d/.test(w) && !have.has(w))) return false
  const hits = wanted.filter((w) => have.has(w)).length
  const need = wanted.length <= 2 ? wanted.length : Math.ceil(wanted.length * 0.6)
  return hits >= need
}

/** The text with its questions removed - what it asserts. */
function assertedPart(text: string): string {
  return sentences(text).filter((s) => !s.trimEnd().endsWith('?')).join(' ')
}

/**
 * Is a note stated - by the reply, or by the customer's own words since the
 * order was created? A note records what the customer asked for ("call after
 * 2pm, exams"); when they said it, or we acknowledged it, it belongs on the
 * order. A reply that only asks ("Black or White?") holds it; so does a note
 * neither side has said - the model's guess stays unticked for a human to
 * decide. A labelled note whose values are not all in one sentence ("Colours:
 * Beige, Blue, Grey. Payment on delivery.") is read for its substance instead.
 */
function noteStated(reply: string, note: string, customerText: string | null | undefined, regions: readonly string[]): { stated: boolean; askedOnly: boolean } {
  const labelled = LABELLED_NOTE.test(note)
  const carries = (s: string) => (labelled && statesNote(noteView(s, regions), note, regions)) || carriesNote(s, note, regions)
  // A labelled value sits in one sentence; the substance of a free-text note
  // can spread over two ("The rider will call after 2pm. Good luck with your exams!").
  const byReply = labelled && assertedIn(reply, carries).stated
    ? { stated: true, askedOnly: false }
    : carries(assertedPart(reply))
      ? { stated: true, askedOnly: false }
      : { stated: false, askedOnly: carries(reply) }
  if (byReply.stated) return byReply
  const customerSaid = assertedPart(customerText ?? '')
  if (customerSaid && carries(customerSaid)) return { stated: true, askedOnly: false }
  return byReply
}

/**
 * What the customer wrote since this order was created - the words a note on
 * it may come from. An instruction given before the confirmation was saved
 * with the order; what they said since is what a reply may still add (Jeveetta,
 * 11 Oct: "before 4pm" two messages before the colours). Without a creation
 * time, the burst since our last message.
 */
export function customerWordsSince(
  messages: ReadonlyArray<{ fromBusiness: boolean; text: string | null; createdAt: string | null }>,
  createdAt: string | null | undefined,
): string {
  const since = createdAt ? Date.parse(createdAt) - 60_000 : NaN
  let start = 0
  if (Number.isFinite(since)) {
    start = messages.findIndex((m) => m.createdAt && Date.parse(m.createdAt) >= since)
    if (start < 0) start = messages.length
  } else {
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].fromBusiness) { start = i + 1; break }
  }
  return messages.slice(start).filter((m) => !m.fromBusiness).map((m) => (m.text ?? '').trim()).filter(Boolean).join('\n')
}

/**
 * What the notes become when the conversation adds to them. The panel is
 * prefilled FROM the open order, and the AI's notes then replace that field
 * with what the conversation says - so the proposal is merged onto what the
 * order already carries, never a silent overwrite of a rider instruction.
 */
export function mergeNotes(current: string | null | undefined, incoming: string | null | undefined): string | null {
  const open = (current ?? '').trim()
  const next = (incoming ?? '').trim()
  if (!next || sameText(next, open) || fold(open).includes(fold(next))) return null
  if (fold(next).includes(fold(open))) return next
  return open ? `${open} | ${next}` : next
}

/**
 * What this message changes on an order that already exists.
 *
 * Returns [] when nothing differs - the normal case, because the panel is
 * prefilled FROM the open order.
 */
export function detectAmendments(input: {
  open: OpenOrderSnapshot
  next: ProposedOrder
  /** The message about to be sent. */
  text: string
  /** Every locality we deliver to, so a promise in the message can be recognised. */
  regions?: string[]
  /** True while a SECOND item is being added: its quantity is not this row's. */
  addingItem?: boolean
  /** What the customer wrote since the order was created (customerWordsSince): a note they asked for is stated even when the reply only says "Noted". */
  customerText?: string | null
}): Amendment[] {
  const { open, next, text } = input
  const out: Amendment[] = []

  const add = (
    field: AmendableField,
    from: string,
    to: string,
    value: string | number,
    check: { stated: boolean; askedOnly: boolean },
  ) => {
    out.push({
      field,
      from,
      to,
      value,
      confirmed: check.stated,
      hold: check.stated
        ? undefined
        : check.askedOnly
          ? 'the message only asks about it'
          : 'the message does not state it',
    })
  }

  const openDate = open.deliveryDate?.slice(0, 10) || ''
  if (next.deliveryDate && openDate && next.deliveryDate !== openDate) {
    add('deliveryDate', openDate, next.deliveryDate, next.deliveryDate,
      assertedIn(text, (s) => namesDate(s, next.deliveryDate)))
  }

  // Quantity moves the same two ways the address does: the agent sets it in the
  // panel, or the draft alone promises it while the panel still mirrors the
  // open order. Skipped while adding a second item, where the quantity belongs
  // to the new row and must not be written onto the existing one.
  const openQty = Number(open.qty ?? 0)
  const promisedQty = input.addingItem ? null : promisedQuantity(text, openQty, next.productName ?? open.products)
  const nextQty = next.qty > 0 && next.qty !== openQty ? next.qty : promisedQty ?? next.qty
  if (nextQty > 0 && openQty > 0 && nextQty !== openQty) {
    add('qty', String(openQty), String(nextQty), nextQty,
      assertedIn(text, (s) => quantitiesStated(s, next.productName ?? open.products).includes(nextQty)))
  }

  // The address can move two ways. Normally the agent picks it in the panel and
  // the message has to back it up. But the message can also be the only place it
  // changes: when the draft promises "we'll deliver to Rose Hill instead" while
  // the panel still holds Ebene, the diff is empty and the promise would be sent
  // with the rider still going to Ebene. Whatever we TELL the customer is what
  // the order must do, so the promised locality is proposed on its own.
  // The customer's own words can carry the split too ("Working hours - forest
  // side / After working hours - eau coulee"): their working-hours place is
  // the address when the reply names it as well.
  const customerByHours = input.customerText ? workingHoursLocality(input.customerText, input.regions ?? []) : null
  const promised = next.region && open.locality && !sameText(next.region, open.locality)
    ? next.region
    : promisedRegion(text, input.regions ?? [], open.locality)
      ?? (customerByHours && regionsNamedIn(fold(text), input.regions ?? []).some((r) => sameText(r, customerByHours)) ? customerByHours : null)
  if (promised && open.locality && !sameText(promised, open.locality)) {
    add('region', open.locality.trim(), promised, promised,
      assertedIn(text, (s) => namesRegionIn(s, promised, input.regions ?? [])))
  }

  // A DIFFERENT product is normally a second item riding with the open order -
  // the add-on path, which already works and must not be turned into a swap.
  // Only an explicit "instead of / change it to" makes it a change of THIS row.
  if (next.productName && open.products && !sameText(next.productName, open.products) && wantsDifferentItem(text)) {
    add('product', open.products.trim(), next.productName, next.productName,
      assertedIn(text, (s) => namesThing(s, next.productName!)))
  }

  // Notes grow after the confirmation: the colour chosen for a set, a rider
  // instruction. Poonam (7 Oct) was confirmed before choosing her sleeve
  // colours, so her answer arrives on an order that already exists - this is
  // how it reaches the row. Skipped while adding a second item: that new row
  // carries the notes itself.
  const merged = input.addingItem ? null : mergeNotes(open.notes, next.notes)
  if (merged) {
    const incoming = (next.notes ?? '').trim()
    add('notes', (open.notes ?? '').trim() || '(none)', merged, merged, noteStated(text, incoming, input.customerText, input.regions ?? []))
  }

  return out
}

/** One line for the toast / activity note: "delivery date 2026-09-19 to 2026-09-21". */
export function describeAmendments(applied: Amendment[]): string {
  return applied.map((a) => `${amendmentLabel(a.field).toLowerCase()} ${a.from} to ${a.to}`).join(', ')
}
