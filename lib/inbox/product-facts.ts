/**
 * What the inbox AI may state about a product beyond its name and price.
 *
 * The prompt used to carry only "3Pcs Baking Set: Rs 799" plus the ad
 * caption, so "Size of pastry mat" (Naseemah, 8 Oct) was answered with the
 * caption's adjectives ("large non-stick silicone mat with measurement
 * guides") and no size. Three sources hold real answers, in this order of
 * trust: what the team saved on the product, the supplier's own 1688 listing
 * (the exact item we bought - 411 of 889 active products are linked), and
 * what our own replies already told other customers about it (57 numeric
 * answers in 30 days on WhatsApp alone). The open web is deliberately NOT a
 * source: a search finds a similar-looking mat, not ours, and a wrong size
 * stated as fact is a refused delivery.
 */

export type SpecTopic = 'size' | 'capacity' | 'material' | 'power' | 'weight' | 'battery'

export type SpecAsk = { topic: SpecTopic; phrase: string }

export type ToldFact = { text: string; times: number; lastAt: string; channel: string }

export type ProductFacts = {
  productId: string
  productName: string
  /** Lines the team saved on the product (composer "Save fact" or the catalogue description). */
  catalogue: string[]
  /** Attributes of the supplier's 1688 listing, fetched once per product. Mostly Chinese. */
  listing: string[]
  /** Measurements a person on our team already gave customers on this product's threads. */
  told: ToldFact[]
  /** Measurements unedited AI drafts already sent to customers - a warning for the agent, never a source. */
  unverified: ToldFact[]
  /** Sentences of OUR OWN ad text for this product that state a material or a measurement - the owner's words, not adjectives. */
  ads: string[]
  /** A 1688 listing is linked through a purchase order and its attributes were never fetched. */
  canLookup: boolean
}

/** One line the model proposes from the product's own name, ad text, listing or photo, for the agent to save or ignore. */
export type SpecSuggestion = {
  topic: SpecTopic | 'other'
  /** As the team would tell a customer: "Material: carbon steel with a non-stick coating". */
  fact: string
  basis: 'photo' | 'ad text' | 'name' | 'listing'
  /** The words of ours it comes from, verbatim, when the basis is text. */
  quote: string | null
  /** Written in our own text (true) or read off the photo (false, a likelihood the agent must check). */
  stated: boolean
}

const MATERIAL_WORD = /\b(silicone|silicon|stainless(?: steel)?|steel|carbon steel|cast iron|iron|aluminium|aluminum|alloy|plastic|abs|pp|pvc|tpu|pu leather|leather|cotton|polyester|nylon|spandex|lycra|microfib(?:er|re)|wool|linen|bamboo|wood(?:en)?|glass|ceramic|porcelain|rubber|foam|eva|inox|acier|bois|verre|plastique|tissu|coton|ice silk|food[- ]grade|non[- ]stick|bpa[- ]free)\b/i

/**
 * The sentences of our own ad text that state a material or a measurement.
 * The caption's adjectives ("large", "premium") are marketing and stay out;
 * "made of food-grade silicone" and "Size: 40 x 60 cm" are the owner's own
 * statements about the item we sell, and the model may answer from them.
 * Price and delivery lines are never specifications.
 */
export function adFactSentences(captions: Array<string | null | undefined>, limit = 6): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const caption of captions) {
    if (!caption) continue
    for (const raw of caption.split(/\n+|(?<=[.!?])\s+|\s\|\s/)) {
      const s = raw
        .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
        .replace(/^[\s\-•*✅✔☑→>]+/, '')
        .replace(/\s+/g, ' ')
        .trim()
      if (s.length < 8 || s.length > 200) continue
      if (/\brs\.?\s?\d|\bdelivery\b|\blivraison\b|\bbuy\s?1\b|\bb1g1\b|\bsale\b|\bclearance\b|\border\b/i.test(s)) continue
      if (!MATERIAL_WORD.test(s) && !UNIT_MEASURE.test(s) && !PAIR_MEASURE.test(s)) continue
      const key = s.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(s)
      if (out.length >= limit) return out
    }
  }
  return out
}

/** Returned to the composer when the customer asks for a specification nothing on file answers. */
export type SpecGap = {
  productId: string
  productName: string
  topic: SpecTopic
  phrase: string
  canLookup: boolean
  /** Numbers AI drafts already sent to customers about this product, e.g. "50cm x 40cm (8 Oct)". */
  unverified: string[]
}

const TOPICS: Array<{ topic: SpecTopic; re: RegExp }> = [
  // "how long" is a length only when it is not a duration ("how long does delivery take").
  { topic: 'size', re: /\b(sizes?|dimensions?|dimansions?|mesures?|measurements?|measure|grandeur|taille|longueur|largeur|hauteur|length|width|height|diamet(?:er|re)|diam[eè]tre|thickness|[eé]paisseur|how (?:big|tall|wide|thick|large|small)|how long(?!\s+(?:does|do|did|will|would|to|before|for|take|until|till|ago|is the (?:delivery|wait)))|ki (?:size|grandeur|longueur|largeur|dimension)|(?:will|does|would) (?:it|this|that) fit|fit (?:my|a|an|the|in)\b)/i },
  { topic: 'capacity', re: /\b(capacity|capacit[eé]|how many (?:litres?|liters?|ml|cups?|pieces|pcs)|combien de (?:litres?|pi[eè]ces|pcs)|litres?|liters?|ml)\b/i },
  { topic: 'material', re: /\b(materials?|mati[eè]re|fabric|tissu|made (?:of|from|in)|en quoi|ki mati[eè]re)\b/i },
  { topic: 'power', re: /\b(watts?|wattage|volts?|voltage|ki voltage|puissance|amp(?:ere)?s?|how many watts)\b/i },
  { topic: 'weight', re: /\b(weight|poids|how heavy|ki poids|kilos?|kg)\b/i },
  { topic: 'battery', re: /\b(battery|batterie|batri|mah|autonomie|battery life)\b/i },
]

const QUESTION_CUE = /\?|\b(what|which|how|wat|wot|wt|ki|kot|kouma|komien|combien|quel|quelle|quelles|quels|is it|are they|does it|do (?:u|you|they)|can (?:it|u|you)|eski|est[- ]ce|c'est quoi|please|pls|plz|svp|stp|tell me|dir mwa|size of|dimensions? of|taille d)\b/i

/** "Size M", "taille 40": the customer is choosing a variant, not asking a measurement. */
const VARIANT_PICK = /\b(size|taille)\s*:?\s*(xs|s|m|l|xl|xxl|xxxl|\d{1,3})\b/i

const UNIT_MEASURE = /\b\d+(?:[.,]\d+)?\s?(?:cm|mm|inch(?:es)?|ml|cl|litres?|liters?|kg|grams?|gr|watts?|w|volts?|v|mah|hz|lumens?)\b/i
const PAIR_MEASURE = /\b\d{2,}(?:[.,]\d+)?\s?[x×*]\s?\d{2,}(?:[.,]\d+)?(?:\s?[x×*]\s?\d+(?:[.,]\d+)?)?\s?(?:cm|mm|inch(?:es)?)?\b/i

/**
 * Is the customer asking for a specification (size, capacity, material, power,
 * weight, battery)? A spec noun plus a question cue, or a short noun phrase on
 * its own ("Size of pastry mat", "Ki voltage", "Dimensions pls"). A measurement
 * they state without asking ("I want the 145 x 36 cm") is a choice, not a
 * question, and so is a variant pick ("size M").
 */
export function specQuestion(text: string | null | undefined): SpecAsk | null {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!t || VARIANT_PICK.test(t)) return null
  const hit = TOPICS.map((x) => ({ topic: x.topic, m: x.re.exec(t) })).find((x) => x.m)
  if (!hit?.m) return null
  const asks = QUESTION_CUE.test(t)
  if (!asks && (UNIT_MEASURE.test(t) || PAIR_MEASURE.test(t))) return null
  if (!asks && t.split(' ').length > 6) return null
  return { topic: hit.topic, phrase: hit.m[0] }
}

const CONFIRMATION = /order confirmation|commande confirm|^\s*\d+\s*x\s+[^\n]+-\s*rs\b/im

/**
 * The sentences of one of our outbound messages that carry a measurement
 * ("Le baking mat mesure 40cm x 60cm"). Order confirmations are skipped whole:
 * their "1 x Product - Rs 799" and dates are not specifications.
 */
export function extractFactSentences(body: string | null | undefined): string[] {
  if (!body || CONFIRMATION.test(body)) return []
  return body
    .split(/\n+|(?<=[.!?])\s+|\s\|\s/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 4 && s.length <= 220 && (UNIT_MEASURE.test(s) || PAIR_MEASURE.test(s)) && !/^\d+\s*x\s+\D/.test(s) && !/^rs\s?\d/i.test(s))
}

export type ToldRow = { channel: string; body: string | null; created_at: string; origin?: string | null; ai_draft?: string | null }

const measurementTokens = (text: string) => (text.match(new RegExp(`${UNIT_MEASURE.source}|${PAIR_MEASURE.source}`, 'gi')) ?? []).map((m) => m.toLowerCase().replace(/\s+/g, ''))

/**
 * Did a person write this number? The reply audit (since 7 Oct) says who
 * produced each send: a typed or replaced reply is the team's knowledge; an
 * edited AI draft counts only when the edit changed the number; an unedited
 * AI draft is the model's guess, and a send with no audit row is of unknown
 * origin - the model was drafting long before the audit existed. MEASURED
 * 9 Oct: "50cm x 40cm" (Vanida) and "40cm x 60cm" for the same pastry mat.
 */
export function humanWrote(row: Pick<ToldRow, 'origin' | 'ai_draft'>, sentence: string): boolean {
  if (row.origin === 'manual' || row.origin === 'ai_replaced' || row.origin === 'order_link') return true
  if (row.origin === 'ai_edited') {
    const draft = measurementTokens(row.ai_draft ?? '')
    return measurementTokens(sentence).some((token) => !draft.includes(token))
  }
  return false
}

/**
 * The team's past measurement sentences, grouped by wording; most repeated
 * first, then newest. `told` is what a human wrote and the model may use;
 * `unverified` is what unedited AI drafts (or unaudited sends) already told
 * customers - shown to the agent as a warning, never to the model.
 */
export function toldFacts(rows: ToldRow[], limit = 5): { told: ToldFact[]; unverified: ToldFact[] } {
  const told = new Map<string, ToldFact>()
  const unverified = new Map<string, ToldFact>()
  for (const row of rows) {
    for (const text of extractFactSentences(row.body)) {
      const groups = humanWrote(row, text) ? told : unverified
      const key = text.toLowerCase().replace(/\s*[x×*]\s*/g, 'x').replace(/[^\p{L}\p{N}x.,]+/gu, ' ').replace(/\s+/g, ' ').trim()
      const prev = groups.get(key)
      if (prev) {
        prev.times += 1
        if (row.created_at > prev.lastAt) Object.assign(prev, { lastAt: row.created_at, text, channel: row.channel })
      } else {
        groups.set(key, { text, times: 1, lastAt: row.created_at, channel: row.channel })
      }
    }
  }
  const rank = (groups: Map<string, ToldFact>) => [...groups.values()].sort((a, b) => b.times - a.times || b.lastAt.localeCompare(a.lastAt)).slice(0, limit)
  return { told: rank(told), unverified: rank(unverified) }
}

/** The 1688 offer id in a purchase-order link, or null when the link is a title or another site. */
export function offerIdFromLink(link: string | null | undefined): string | null {
  const m = /(?:detail\.1688\.com\/offer\/|[?&]offerId=)(\d{6,})/.exec(link ?? '')
  return m ? m[1] : null
}

// Listing attributes a customer could care about; the rest (item numbers,
// cross-border flags, sales channels, MOQ) only confuses the model.
const KEEP_PROP = /尺寸|规格|大小|长度|宽度|高度|厚度|直径|材质|材料|面料|成分|重量|毛重|净重|容量|功率|电压|电池|颜色|适用|数量|件数|型号|功能|尺码|size|dimension|material|capacity|weight|power|voltage|colou?r|model/i
const DROP_PROP = /货号|跨境|下游|渠道|是否|专供|加印|定制|加工|起订|包装|供货|库存|发货|品牌|产地|主图|代发|批发|厂家|类目|价格|认证|执行标准|产品类别|电商/

/** The listing's title and customer-relevant attributes as "name: value" lines (title first, 15 max). */
export function listingFactLines(listing: { title: string; productProps: Array<{ name: string; value: string }> }): string[] {
  const props = listing.productProps.filter((p) => KEEP_PROP.test(p.name) && !DROP_PROP.test(p.name)).slice(0, 14).map((p) => `${p.name}: ${p.value}`)
  const title = listing.title.trim()
  return title ? [`Listing title: ${title.slice(0, 160)}`, ...props] : props
}

const COVERS: Record<SpecTopic, RegExp> = {
  size: /\d\s?(cm|mm|inch|")|\d{2,}\s?[x×*]\s?\d{2,}|尺寸|规格|大小|长|宽|高|直径|厚|size|dimension|length|width|height/i,
  capacity: /\d\s?(ml|cl|l|litre|liter)\b|容量|capacity|litre|liter/i,
  material: /材质|材料|面料|成分|material|silicone|stainless|steel|plastic|cotton|polyester|wood|glass|ceramic|aluminium|aluminum|rubber|leather|nylon|fabric|inox|acier|bois|verre|plastique/i,
  power: /\d\s?(w|v|watt|volt)s?\b|功率|电压|watt|volt|puissance/i,
  weight: /\d\s?(kg|g|gram)s?\b|重量|毛重|净重|weight|poids/i,
  battery: /\d\s?mah\b|电池|battery|batterie|autonomie/i,
}

export function hasFacts(facts: ProductFacts | null): boolean {
  return Boolean(facts && (facts.catalogue.length || facts.listing.length || facts.told.length || facts.ads?.length))
}

/** Does anything on file speak to the topic the customer asked about? */
export function coversTopic(facts: ProductFacts | null, topic: SpecTopic): boolean {
  if (!facts) return false
  const re = COVERS[topic]
  return [...facts.catalogue, ...facts.listing, ...facts.told.map((t) => t.text), ...(facts.ads ?? [])].some((line) => re.test(line))
}

/**
 * The PRODUCT FACTS block for the system prompt. Empty when the thread has no
 * subject product, or when nothing is on file and nothing was asked.
 */
export function productFactsPrompt(input: { productName: string | null; facts: ProductFacts | null; ask: SpecAsk | null }): string {
  const { productName, facts, ask } = input
  if (!productName) return ''
  const has = hasFacts(facts)
  if (!has && !ask) return ''
  const header = `\n\nPRODUCT FACTS - ${productName}. The ONLY measurements, materials, capacities, power ratings and other specifications you may state about this product are listed below. The ad text is marketing copy, not a specification. Never estimate or invent a number.`
  if (!has || !facts) {
    return `${header}\n- Nothing is on file about the ${ask!.topic} of this product. The customer is asking for it ("${ask!.phrase}"): say in one sentence that the team will check the exact ${ask!.topic} and come back to them, then continue naturally. Do not repeat the ad description as if it answered.`
  }
  const lines: string[] = []
  for (const f of facts.catalogue) lines.push(`- On file (team): ${f}`)
  if (facts.listing.length) lines.push(`- Supplier listing (translate for the customer; give sizes in cm): ${facts.listing.join(' | ')}`)
  for (const t of facts.told) lines.push(`- Already told to customers by our team${t.times > 1 ? ` (${t.times} times)` : ''}: "${t.text}"`)
  for (const a of facts.ads ?? []) lines.push(`- Our own ad text states: "${a}"`)
  const tail = ask
    ? `\nThe customer asks about the ${ask.topic} ("${ask.phrase}"): answer from these lines, in their language. If these lines do not cover the ${ask.topic}, say the team will check the exact ${ask.topic} and come back to them.`
    : ''
  return `${header}\n${lines.join('\n')}${tail}`
}

export const SPEC_TOPIC_LABEL: Record<SpecTopic, string> = {
  size: 'size',
  capacity: 'capacity',
  material: 'material',
  power: 'power rating',
  weight: 'weight',
  battery: 'battery',
}
