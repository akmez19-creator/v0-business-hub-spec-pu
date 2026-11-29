import { fold, isOrderConfirmation, turnsOf, type Turn } from './confirmation-gate'
import { statesOrderAddition } from './assist-prompt'

const completedBooking = (text: string) => isOrderConfirmation(text) || statesOrderAddition(text)

/**
 * What the CURRENT part of a thread is about, read from the transcript the
 * route builds ("Business:" / "Customer:" lines).
 *
 * Adav Ramloul, 9 Oct 2026: he clicked a W23 Car Phone Holder ad on 20 Sep,
 * ordered it, and it was delivered. On 8 Oct he commented on our Sun Protection
 * Sleeve reel; our private reply named that product and his colours ("2 sets in
 * Black and 1 set in Beige"), and he answered with his locality and number. The
 * draft confirmed "3 x Car Phone Holder - Rs 0": the ad that opened the thread
 * three weeks earlier still outranked the model, and its product resolved by
 * name to a Rs 0 twin. The ad has done its job once we confirmed an order on
 * the thread; after that, the product OUR OWN latest replies name is the subject.
 */

export type SubjectProduct = { id: string; name: string; aliases?: string[] }
export type DatedTurn = Turn & { at?: number }

export const ENQUIRY_GAP = 48 * 60 * 60_000
const AD_CLOCK_SKEW = 90_000

export function currentEnquiry<T extends DatedTurn>(turns: readonly T[], clickedAt: string | null) {
  const lastCustomer = turns.findLastIndex((turn) => turn.from === 'customer')
  if (lastCustomer < 0) return { turns: [...turns], restarted: false, freshAd: false }
  const confirmed = turns.findLastIndex((turn, i) => i < lastCustomer && turn.from === 'business' && completedBooking(turn.text))
  let start = confirmed + 1
  let restarted = false
  let lastAt: number | undefined
  for (let i = 0; i <= lastCustomer; i++) {
    const { from, text, at } = turns[i]
    if (from === 'customer' && i >= start) {
      if (at !== undefined && lastAt !== undefined && at - lastAt >= ENQUIRY_GAP) {
        start = i
        restarted = true
      }
      if (isAdClickGreeting(text) && i > start) {
        start = i
        restarted = true
      }
    }
    if (at !== undefined && Number.isFinite(at)) lastAt = at
  }

  const click = clickedAt ? Date.parse(clickedAt) : NaN
  const inboundAt = turns[lastCustomer]?.at ?? NaN
  const confirmedAt = confirmed < 0 ? -Infinity : turns[confirmed].at ?? Infinity
  const clickCanBeCurrent = click > confirmedAt && click <= inboundAt + AD_CLOCK_SKEW
    && (!restarted || click >= (turns[start].at ?? Infinity) - AD_CLOCK_SKEW)
  const clickedTurn = clickCanBeCurrent ? turns.findIndex((turn, i) => i >= start && i <= lastCustomer && turn.from === 'customer'
    && (turn.at ?? -Infinity) >= click - AD_CLOCK_SKEW) : -1
  const freshAd = clickedTurn >= 0 && (turns[clickedTurn].at ?? Infinity) - click < ENQUIRY_GAP
  if (freshAd) {
    if (clickedTurn > start) restarted = true
    start = clickedTurn
  }
  return { turns: turns.slice(start), restarted, freshAd }
}

export function enquiryTranscript(turns: readonly Turn[]): string {
  return turns.map(({ from, text }) => `${from === 'business' ? 'Business' : 'Customer'}: ${text}`).join('\n')
}

/** The team's ORDER / EXCHANGE CONFIRMATION went out on this thread at some point. */
export function confirmedOnThread(transcript: string): boolean {
  return turnsOf(transcript).some((t) => t.from === 'business' && completedBooking(t.text))
}

/** The turns after our last confirmation - every turn when there was none. */
export function turnsSinceConfirmation(transcript: string): Turn[] {
  const turns = turnsOf(transcript)
  let since = 0
  turns.forEach((t, i) => {
    if (t.from === 'business' && completedBooking(t.text)) since = i + 1
  })
  return turns.slice(since)
}

/** Words only, single-spaced, so "Sleeve - Set of 3" and "Sleeve Set of 3" read the same. */
function words(text: string): string {
  return fold(text).replace(/[^a-z0-9]+/g, ' ').trim()
}

/**
 * Meta's prefilled click-to-message greeting. The customer did not type it:
 * they tapped an ad, so the line marks a NEW ad click on the thread.
 */
export function isAdClickGreeting(text: string): boolean {
  const t = fold(text).replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim()
  return /^(hello|hi|bonjour|salut)? ?(can i get more info on this|i am interested in this|je suis interessee? par (ceci|cela|ce produit)|j aimerais (avoir )?plus d informations? (sur (ceci|cela|ce produit))?|puis je avoir plus d infos? (sur (ceci|cela|ce produit))?|i d like to know more about this|more info on this please)( please| pls| plz| svp)?$/.test(t)
}

/**
 * The turns of the CURRENT enquiry: after our last confirmation, and after the
 * customer's latest ad-click greeting when one came later. Vijaylaxmee (21
 * Oct): Make Up Pen quoted on 1 Oct, then she tapped the Eyebrow Trimmer ad
 * and Meta sent "Hello! Can I get more info on this?" - the pen is history.
 */
export function turnsOfCurrentEnquiry(transcript: string): Turn[] {
  const turns = turnsSinceConfirmation(transcript)
  let since = 0
  turns.forEach((t, i) => {
    if (t.from === 'customer' && isAdClickGreeting(t.text)) since = i
  })
  return turns.slice(since)
}

/**
 * The catalogue products OUR OWN replies named in the current enquiry (since
 * the last confirmation and the latest ad-click greeting), by exact catalogue
 * name or by an alias of two or more words, as a whole phrase. When one
 * matched name sits inside another ("Car Phone Holder" inside "Sendem Car
 * Phone Holder") only the longer one counts.
 */
export function pitchedProducts<T extends SubjectProduct>(transcript: string, catalogue: T[]): T[] {
  const said = ` ${turnsOfCurrentEnquiry(transcript)
    .filter((t) => t.from === 'business')
    .map((t) => words(t.text))
    .join(' ')} `
  if (!said.trim()) return []
  const hits: Array<{ p: T; label: string; byName: boolean }> = []
  for (const p of catalogue) {
    const labels = [p.name, ...(p.aliases ?? []).filter((a) => words(a).split(' ').length >= 2)]
    let best = ''
    for (const label of labels) {
      const w = words(label)
      if (w && said.includes(` ${w} `) && w.length > best.length) best = w
    }
    if (best) hits.push({ p, label: best, byName: best === words(p.name) })
  }
  return hits
    .filter((h) => !hits.some((o) => o !== h && o.label !== h.label && o.label.includes(h.label)))
    // Cot (29 Nov): "Sweeping Robot" carries the alias "Automatic Sweeping Robot" (PO import), so
    // our quote of the Automatic Sweeping Robot named BOTH rows with the same label and the
    // consent never matched one product. A row named exactly what we wrote beats a row that
    // only has it as an alias.
    .filter((h) => h.byName || !hits.some((o) => o !== h && o.label === h.label && o.byName))
    .map((h) => h.p)
}

const COUNT_WORD: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, dix: 10, enn: 1, trwa: 3, kat: 4, sink: 5,
}

/**
 * How many SETS the text counts: "2 sets in Black and 1 set in Beige" -> 3,
 * "3 sets" -> 3, "a set" / "the set" / "Set of 3" -> null (a name or a bare
 * noun, not a count). Only numbers BEFORE the word count.
 */
export function setsCounted(text: string | null | undefined): number | null {
  if (!text) return null
  const re = new RegExp(`\\b(\\d{1,2}|${Object.keys(COUNT_WORD).join('|')})\\s*(?:x\\s*)?sets?\\b`, 'g')
  let total = 0
  let found = false
  // "x2 sets" / "3sets": a digit glued to a letter still counts.
  const spaced = words(text).replace(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/g, ' ')
  for (const m of spaced.matchAll(re)) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : COUNT_WORD[m[1]]
    if (!n) continue
    // "pair of three set" / "box of 3 sets" describes the pack, not a count of packs.
    if (/\bof\s+$/.test(spaced.slice(0, m.index))) continue
    // "Not 4set only 4 piece" / "pa 2 set" denies the count.
    if (/\b(?:not|no|non|pa|pas|ni|never|jamais)\s+(?:[a-z]+\s+)?$/.test(spaced.slice(0, m.index))) continue
    total += n
    found = true
  }
  // "1 set with black, white and grey and another set with ..." - the second set has no number.
  for (const _ of spaced.matchAll(/\b(?:another|one more|1 more|a second|un autre|une autre|encore un|encore une|enn lot|en lot)\s+sets?\b/g)) {
    total += 1
    found = true
  }
  return found ? total : null
}

/** Nouns a small number counts: pieces, pairs and colours. "2black" and "une paire" are counts; "un numero" is not. */
const COUNTED_NOUN = '(?:pairs?|paires?|pcs|pieces?|pi[eè]ces?|black|white|beige|grey|gray|blue|pink|cream|purple|green|red|brown|orange|yellow|navy|nude|noir[es]?|blanc?[hs]?|gris|bleu|rose|mauve|vert|rouge|couleurs?|colou?rs?|kouler)\\b'
/** "4 me", "2 u" are text-speak; "17 oct", "3 pm", "5 h" are dates and times; "Quatre Bornes", "Trois Boutiques" are places. */
const NOT_A_COUNT_BEFORE = '(?!\\s*(?:me|u|you|moi|mwa|the|him|her|us|them|day|morrow|nite|night|h|hr|hrs|am|pm|heures?|oclock|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|january|february|march|april|june|july|august|september|october|november|december|bornes|cocos|soeurs|boutiques|cascades|mamelles|bras|ilots)\\b)'
const COUNT_WORDS_WRITTEN = Object.keys(COUNT_WORD).filter((w) => w !== 'sink')

/**
 * The small counts the customer wrote, as pieces: "3 pairs" -> [3], "2 black,
 * 1 cream" -> [2, 1], "trois couleur" -> [3], "2black" -> [2]. Not counts: a
 * two-digit number unless a counted noun follows ("Apt 45", "17 oct", "12
 * pairs" counts), 3+ digits (phones, prices), parts of a longer number ("1
 * 425", "1,425", "9.30", "10:30", "12/10"), a digit glued to a word
 * ("4bornes", "5pm", "a7"), text-speak and dates ("4 me", "17 oct"), a
 * number that counts sets ("2 sets" belongs to setsCounted), a one-word
 * article ("un numero", "one of them") and a distribution ("one pair each
 * colour", "1 of each").
 */
export function countsWritten(text: string | null | undefined): number[] {
  if (!text) return []
  const t = fold(text)
  const before = '(?<![a-z0-9])(?<!\\d[.,:/])'
  const number = `(\\d(?!\\d)|\\d{2}(?=\\s*${COUNTED_NOUN})|${COUNT_WORDS_WRITTEN.join('|')})`
  const after = `(?:(?![a-z0-9])|(?=${COUNTED_NOUN}))(?![.,:/]\\d)(?!\\s\\d)(?!\\s*(?:x\\s*)?sets?\\b)${NOT_A_COUNT_BEFORE}`
  const re = new RegExp(`${before}${number}${after}`, 'g')
  const oneWord = /^(?:one|un|une|enn)$/
  const out: number[] = []
  for (const m of t.matchAll(re)) {
    const word = m[1]
    const n = /^\d+$/.test(word) ? Number(word) : COUNT_WORD[word]
    if (!n) continue
    const rest = t.slice((m.index ?? 0) + word.length)
    if (oneWord.test(word) && !new RegExp(`^\\s*${COUNTED_NOUN}`).test(rest)) continue
    if (/^\s*(?:[a-z,]+\s+){0,2}(?:each|chaque|sak|sakenn)\b/.test(rest)) continue
    out.push(n)
  }
  return out
}

/**
 * Do the counts in ONE customer message fit inside one set of `setSize`?
 * null when the message counts nothing. "3", "2 black 1 cream", "3 pairs: 1
 * black 1 cream 1 pink" (the set total, then its breakdown) fit; "6", "2
 * black 2 cream", "2 black 3 nude 1 white", "3 black 3 cream" do not.
 */
export function fitsOneSet(text: string, setSize: number): boolean | null {
  const counts = countsWritten(text)
  if (!counts.length) return null
  const sum = counts.reduce((a, b) => a + b, 0)
  if (sum <= setSize) return true
  const breakdown = (total: number, parts: number[]) => total === setSize && parts.length >= 2 && parts.reduce((a, b) => a + b, 0) === setSize
  return breakdown(counts[0], counts.slice(1)) || breakdown(counts[counts.length - 1], counts.slice(0, -1))
}

/**
 * Units to book for a set-only product, read from the CUSTOMER's own words,
 * message by message (a customer repeats "3 pairs" in three messages; the
 * sum across messages is not a count). Sun Protection Sleeve, 14 days to 11
 * Oct: 1,259 sends, the model booked 9 or more units on 72 of them and the
 * customers answered "Its not 3 pairs for rs 475", "475 pou 3", "3 pairs only
 * for 475rs".
 *   - the customer counted sets: that many sets, in units. The LATEST
 *     message that counts sets is the ask - "No 1 set only" then "1 set of
 *     3" is one set, not two; "Not 4set only 4 piece" then "One set" is one.
 *   - the model wrote more than one set and no message counts past one set
 *     ("3", "2 + 1", "3: 2 black 1 cream", or no count at all): one set
 *   - any message counts past a set ("6", "2 black 2 cream"): the model stands
 * Returns null when nothing needs to change.
 */
export function setUnits(input: { modelQty: number; setSize: number; customerTexts: string[] }): number | null {
  const { modelQty, setSize } = input
  if (setSize <= 1) return null
  const texts = input.customerTexts.filter((t) => t && t.trim())
  let sets: number | null = null
  for (let i = texts.length - 1; i >= 0 && sets === null; i--) sets = setsCounted(texts[i])
  if (sets) return modelQty === sets * setSize ? null : sets * setSize
  if (modelQty <= setSize) return null
  const fits = texts.map((t) => fitsOneSet(t, setSize))
  return fits.some((f) => f === false) ? null : setSize
}

/**
 * The model's prose after the code changed the set count: "3 x Sun Protection
 * Sleeve - Set of 3 - Rs 1,425" / "3 sets ... Rs 1425" becomes the one-set
 * wording, so the message and the order agree. Only the old count and the old
 * total are touched.
 */
export function restateSetCount(reply: string, input: { productName: string; setSize: number; fromQty: number; toQty: number; fromAmount: number; toAmount: number }): string {
  const fromSets = Math.max(1, Math.ceil(input.fromQty / input.setSize))
  const toSets = Math.max(1, Math.ceil(input.toQty / input.setSize))
  if (fromSets === toSets && input.fromAmount === input.toAmount) return reply
  const amount = (n: number) => n.toLocaleString('en-GB')
  const oldAmount = new RegExp(`\\b${input.fromAmount.toLocaleString('en-GB').replace(',', ',?')}\\b`, 'g')
  const name = input.productName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let out = reply.replace(oldAmount, amount(input.toAmount))
  out = out.replace(new RegExp(`\\b(?:${fromSets}|${input.fromQty})\\s*[x×]\\s*(?=${name})`, 'gi'), `${toSets} x `)
  out = out.replace(new RegExp(`\\b${fromSets}\\s+sets\\b`, 'gi'), toSets === 1 ? '1 set' : `${toSets} sets`)
  if (toSets === 1) out = out.replace(new RegExp(`\\b${fromSets}\\s*[x×]\\s*(?=Set of ${input.setSize})`, 'gi'), '1 x ')
  return out
}

/**
 * Units to book for a set-only product when the model counted SETS: the text
 * since our last confirmation says "2 sets ... 1 set" (3) and the model wrote
 * qty 3, so it meant sets - book 3 x setSize units. A qty of 1 (the schema's
 * floor) with sets counted is read the same way. Any other qty is left alone:
 * the model may already have counted units (9), or a quantity of singles.
 */
export function unitsForSets(input: { modelQty: number; setSize: number; textSinceConfirmation: string }): number | null {
  if (input.setSize <= 1) return null
  const sets = setsCounted(input.textSinceConfirmation)
  if (!sets) return null
  if (input.modelQty !== sets && input.modelQty !== 1) return null
  return sets * input.setSize
}

export type ProductSource = 'model' | 'pitched' | 'ad' | 'none'

/**
 * Which catalogue row the order is about, from strongest evidence down.
 *
 *  - After-sales: the model's read of what the customer holds, never the ad.
 *  - ONE product pitched in our own replies since the last confirmation beats a
 *    model pick the customer never named in their own words.
 *  - The clicked ad beats a model pick the customer never named, bought before
 *    or was pitched - but only while the ad is live: once an order was
 *    confirmed on the thread (or the customer already holds the ad's product)
 *    the ad is history and never overrides the model or fills an empty pick.
 */
export function decideProduct<T extends SubjectProduct>(input: {
  modelProduct: T | null
  adProduct: T | null
  adConverted: boolean
  pitched: T[]
  afterSales: boolean
  /**
   * The current enquiry opened with Meta's ad-click greeting: the customer
   * came for THIS ad. A product we pitched since then that they never named
   * is our own mistake (Peace And Love, 21 Oct: HeadBand click, our reply
   * pitched the Grip Tape, the Grip Tape then locked the thread) and does not
   * beat the ad.
   */
  adGreeted?: boolean
  customerNamesIt: (p: T) => boolean
  heldBefore: (p: T) => boolean
}): { product: T | null; source: ProductSource } {
  const { modelProduct, adProduct, pitched } = input
  if (input.afterSales) return { product: modelProduct, source: modelProduct ? 'model' : 'none' }
  const pitchedOne = pitched.length === 1 ? pitched[0] : null
  const liveAd = adProduct && !input.adConverted ? adProduct : null
  const adBeatsPitch = (p: T) => Boolean(input.adGreeted && liveAd && liveAd.id !== p.id && !input.customerNamesIt(p))
  if (modelProduct) {
    const named = input.customerNamesIt(modelProduct)
    if (pitchedOne && pitchedOne.id !== modelProduct.id && !named && !adBeatsPitch(pitchedOne)) return { product: pitchedOne, source: 'pitched' }
    const wasPitched = pitched.some((p) => p.id === modelProduct.id)
    if (liveAd && liveAd.id !== modelProduct.id && !named && (!wasPitched || adBeatsPitch(modelProduct)) && !input.heldBefore(modelProduct)) {
      return { product: liveAd, source: 'ad' }
    }
    return { product: modelProduct, source: 'model' }
  }
  if (pitchedOne && !adBeatsPitch(pitchedOne)) return { product: pitchedOne, source: 'pitched' }
  if (liveAd) return { product: liveAd, source: 'ad' }
  return { product: null, source: 'none' }
}

/** True when the current enquiry (since the last confirmation) opens with Meta's ad-click greeting. */
export function enquiryOpenedByAdClick(transcript: string): boolean {
  return turnsSinceConfirmation(transcript).some((t) => t.from === 'customer' && isAdClickGreeting(t.text))
}
