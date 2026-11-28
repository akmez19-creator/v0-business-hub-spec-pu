import { generateText, Output } from 'ai'
import { z } from 'zod'
import { isStandbyWorthy, withStandbyModel } from '@/lib/ai/standby'
import { AMBIGUOUS_LOCALITIES, LOCALITY_SHORTHAND, matchLocality, normaliseLocality } from '@/lib/inbox/locality-match'

/** The model that answers when the matcher found nothing - the same one "What do we do?" uses. */
const STRONGEST_MODEL = 'gpt-5.5'

/**
 * The best region for an address, chosen ONLY among the predefined localities.
 *
 * Order of trust:
 *  1. Hints - phrases the team taught us, and corrections riders/staff made
 *     on booked orders ("reunion maurel" was booked Reunion, moved to Petit
 *     Raffray). A correction applies again when a new address shares its
 *     distinctive words.
 *  2. The model - given the address and the whole catalogue (name + district),
 *     it reasons from the street, landmark, neighbouring village or shop and
 *     must answer with one catalogue name or nothing. Its answer is checked
 *     against the catalogue; a name that is not ours is dropped.
 *
 * Anything short of `high` is a question for the customer, never a booking.
 */

export type LocalityRow = { name: string; district?: string | null }
export type LocalityHint = { id?: string; phrase: string; locality: string; wrong_locality?: string | null; source: 'manual' | 'correction' | string; hits?: number }
export type Confidence = 'high' | 'medium' | 'low'
export type LocalityResolution = {
  locality: string | null
  confidence: Confidence
  why: string
  alternatives: string[]
  source: 'hint' | 'correction' | 'model' | 'none'
  hintId?: string
}

const ADDRESS_WORDS =
  /\b(road|rd|street|str|st|lane|ave|avenue|morcellement|morc|cite|camp|near|pres|pre|kot|lakaz|residence|res|apt|appartement|appt|batiment|bloc|block|route|royal|coastal|lot|impasse|allee|ruelle|chemin|village|quartier|no|n°|#|adress|adresse|address|deliver|livraison|livrer|reste|habite|habiter|mo\s+res)\b/i

/** Enough of an address to reason on: a place word, a landmark, or three words with a number. */
export function hasAddressSignal(text: string | null | undefined): boolean {
  const t = (text ?? '').trim()
  if (t.length < 4) return false
  if (ADDRESS_WORDS.test(t)) return true
  const words = normaliseLocality(t).split(' ').filter(Boolean)
  // "Riverside" on its own IS the customer giving their address - a namesake
  // one, which the resolver must turn into a question rather than a booking.
  if (words.some((w) => AMBIGUOUS_LOCALITIES[w])) return true
  // "How can I order 1 please?", "I need 6", "Pipe dredging 4 pcs", "mo pran 3
  // li 875" (21 Oct) all carried a digit and three words, and the AI was held
  // for "locality unmatched" on messages with no address in them. A number
  // only counts when it is not a quantity or a price.
  return words.length >= 3 && /\d/.test(withoutQuantitiesAndPrices(t))
}

const QUANTITY_OR_PRICE =
  /(?:\b(?:order|need|want|take|buy|get|pran|prend|prendre|pou|for|x|qty|quantity|commande|commander|acheter|li|rs|rupees?|total|price|prix|how much|combien)\s*[:=]?\s*\d+(?:[.,]\d+)?)|(?:\b\d+(?:[.,]\d+)?\s*(?:pcs?|pieces?|pi[eè]ces?|units?|sets?|pairs?|paires?|boxes?|boites?|x|rs|rupees?|roupies?|%|for|pou|li)\b)|(?:\b\d{3,}(?:[.,]\d{3})*\b)/gi

function withoutQuantitiesAndPrices(text: string): string {
  return text.replace(QUANTITY_OR_PRICE, ' ')
}

const FILLER = new Set(['the', 'and', 'des', 'les', 'de', 'la', 'le', 'du', 'near', 'pres', 'road', 'rd', 'street', 'lane', 'morcellement', 'cite', 'camp', 'royal', 'route', 'address', 'adresse', 'adress', 'deliver', 'livraison', 'please', 'svp', 'mo', 'mwa', 'for', 'pou', 'kot', 'lakaz', 'house', 'lakay', 'no', 'apt'])

function keyTokens(text: string, exclude: string[] = []): string[] {
  const ex = new Set(exclude.flatMap((e) => normaliseLocality(e).split(' ')))
  return normaliseLocality(text)
    .split(' ')
    .filter((w) => w.length >= 4 && !/\d/.test(w) && !FILLER.has(w) && !ex.has(w))
}

function sharesRun(a: string[], b: string[], minRun: number): boolean {
  for (let i = 0; i + minRun <= a.length; i++) {
    const run = a.slice(i, i + minRun).join(' ')
    for (let j = 0; j + minRun <= b.length; j++) if (b.slice(j, j + minRun).join(' ') === run) return true
  }
  return false
}

/** The catalogue row a hint's locality points at, or null when the hint is stale (row renamed/deactivated). */
function rowFor(name: string, rows: readonly LocalityRow[]): LocalityRow | null {
  return matchLocality(name, rows, (r) => r.name, { allowAmbiguous: true })?.row ?? null
}

/**
 * A taught phrase ("reunion maurel" -> Petit Raffray) applies when the text
 * contains it. A correction (the whole address of a moved order) applies when
 * the new address shares two consecutive distinctive words with it, or one
 * word that is itself the wrongly-booked locality's namesake.
 */
export function applyLocalityHints(text: string, hints: readonly LocalityHint[], rows: readonly LocalityRow[]): LocalityResolution | null {
  const norm = ` ${normaliseLocality(text)} `
  if (norm.trim().length < 3) return null
  const textTokens = keyTokens(text)
  let best: { hint: LocalityHint; row: LocalityRow; score: number } | null = null
  for (const h of hints) {
    const row = rowFor(h.locality, rows)
    if (!row) continue
    let score = 0
    if (h.source === 'correction') {
      const hintTokens = keyTokens(h.phrase, [h.locality])
      if (hintTokens.length && sharesRun(textTokens, hintTokens, 2)) score = 2
      else if (h.wrong_locality) {
        // "Reunion" was wrong once for an address with these words; a new
        // address naming Reunion AND one of those words is the same place.
        const wrong = normaliseLocality(h.wrong_locality)
        const nearWrong = hintTokens.filter((t) => !wrong.split(' ').includes(t))
        if (norm.includes(` ${wrong} `) && nearWrong.some((t) => textTokens.includes(t))) score = 1.5
      }
    } else {
      const phrase = normaliseLocality(h.phrase)
      if (phrase.length >= 3 && norm.includes(` ${phrase} `)) score = 3 + phrase.length / 100
    }
    if (score > 0 && (!best || score > best.score)) best = { hint: h, row, score }
  }
  if (!best) return null
  return {
    locality: best.row.name,
    confidence: 'high',
    why: best.hint.source === 'correction' ? `a rider corrected the same address to ${best.row.name} before` : `taught: "${best.hint.phrase}" is ${best.row.name}`,
    alternatives: [],
    source: best.hint.source === 'correction' ? 'correction' : 'hint',
    hintId: best.hint.id,
  }
}

const schema = z.object({
  locality: z.string().nullable().describe('EXACTLY one name from the LOCALITIES list, or null when the address does not point to one'),
  confidence: z.enum(['high', 'medium', 'low']),
  why: z.string().describe('one short sentence: which word(s) of the address decided it'),
  alternatives: z.array(z.string()).describe('other LOCALITIES names the address could mean, when confidence is not high; [] otherwise'),
})

/**
 * Ask the model which catalogue locality an address belongs to. Grounded on
 * the list; validated against it; `high` only when the address itself says so.
 */
export async function resolveLocalityWithModel(text: string, rows: readonly LocalityRow[], opts: { timeoutMs?: number } = {}): Promise<LocalityResolution> {
  const list = rows.map((r) => (r.district ? `${r.name} (${r.district})` : r.name)).join('\n')
  const namesakes = Object.entries(AMBIGUOUS_LOCALITIES)
    .map(([k, v]) => `"${k}" alone is ambiguous: ${v.options.join(' / ')}`)
    .join('\n')
  const system = `You place a Mauritian delivery address into ONE of our predefined delivery localities.

Rules:
- Answer with a name copied EXACTLY from LOCALITIES, or null. Never invent a place, never answer with a street, district or region name that is not in the list.
- Reason from every clue: the village or town named, the street (e.g. "Reunion Road, Sadally" is in Vacoas), the landmark or shop ("near Winners Sadally", "SSS boy"), the neighbouring village ("Trois Bras" is beside Petit Raffray in the north), the district. Mauritian Creole and French spellings and typos are normal ("rafrait" = Raffray, "moral" = Maurel, "3 bras" = Trois Bras).
- Initials and abbreviations are common: "G.R.N.W", "G.R.West", "GR West" = GRNW (Grand River North West); "P.Louis", "PL" = Port Louis; "QB" = Quatre Bornes; "RH" = Rose Hill; "Cpe" = Curepipe. Expand them before deciding.
- A locality name that exists in several places (see NAMESAKES) is decided by the words around it; with nothing around it, answer null with the options as alternatives.
- confidence "high" ONLY when the address itself names the place (or its initials) or an unmistakable landmark/street of it, and your "why" must quote those exact words from the address. If the address only gives a street name you are not certain of, answer "medium" or "low" - a wrong "high" sends a rider to the wrong town.
- A phone number, product or colour is not an address clue.

NAMESAKES:
${namesakes}

LOCALITIES:
${list}`
  const ask = (model: Parameters<typeof generateText>[0]['model']) => generateText({
    model,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
    system,
    messages: [{ role: 'user', content: `Address written by the customer:\n"""${text.slice(0, 600)}"""\n\nWhich locality?` }],
    experimental_output: Output.object({ schema }),
  })
  // The matcher has already failed when this runs (rare, a few per day), so the
  // strongest model is worth it here; the usual tiers stand by behind it.
  const value = await strongestModel().then((m) => ask(m)).catch(async (error) => {
    if (!isStandbyWorthy(error)) throw error
    return (await withStandbyModel((model) => ask(model))).value
  })
  const out = value.experimental_output
  // The model must name OUR row, but one letter off ("Pointe Aux Cannoniers" for
  // Canonniers, 28 Nov) is still our row: the same typo-tolerant lookup the hints use.
  const exact = (name: string | null) => (name ? rows.find((r) => normaliseLocality(r.name) === normaliseLocality(name))?.name ?? rowFor(name, rows)?.name ?? null : null)
  const locality = exact(out.locality)
  const alternatives = Array.from(new Set(out.alternatives.map(exact).filter((n): n is string => Boolean(n) && n !== locality)))
  // "36 route Paille G.R.West" came back Quatre Bornes with "high" (28 Nov). A
  // "high" that the customer's own words do not support is a guess: it becomes
  // "medium", which the draft turns into a question to the customer.
  const grounded = locality ? namedInText(text, locality) : false
  const confidence: Confidence = out.confidence === 'high' && !grounded ? 'medium' : out.confidence
  // A name we do not have, or a bare namesake, is not an answer.
  const bare = locality && AMBIGUOUS_LOCALITIES[normaliseLocality(locality)] && !/\b(vacoas|maurel|phoenix|pamplemousses|rempart)\b/i.test(text)
  if (!locality || bare) {
    // The model declined (or named the bare namesake): the question to the
    // customer still needs the options, taken from the namesake the text names.
    const named = normaliseLocality(text).split(' ').find((w) => AMBIGUOUS_LOCALITIES[w])
    const options = bare && locality ? AMBIGUOUS_LOCALITIES[normaliseLocality(locality)].options : named ? AMBIGUOUS_LOCALITIES[named].options : alternatives
    return { locality: null, confidence: 'low', why: out.why, alternatives: options, source: 'model' }
  }
  return { locality, confidence, why: grounded ? out.why : `${out.why} (not named in the address - to confirm with the customer)`, alternatives, source: 'model' }
}

/**
 * Does the customer's text itself name this locality? A word of the name (4+
 * letters, not a generic word), its known shorthand, or - for an initials row
 * such as GRNW - dotted/spaced initials in the same order ("G.R.West", "g r n w").
 */
export function namedInText(text: string, locality: string): boolean {
  const norm = ` ${normaliseLocality(text)} `
  const name = normaliseLocality(locality)
  if (norm.includes(` ${name} `)) return true
  for (const [short, full] of Object.entries(LOCALITY_SHORTHAND)) if (full === name && norm.includes(` ${short} `)) return true
  const generic = new Set(['road', 'route', 'camp', 'cite', 'petit', 'petite', 'grand', 'grande', 'riviere', 'river', 'nord', 'north', 'sud', 'south', 'ouest', 'west', 'est', 'east', 'mall', 'hospital', 'village', 'saint', 'st', 'belle', 'beau', 'bois', 'pointe', 'baie', 'bay', 'trou', 'plaine', 'morcellement', 'new', 'old', 'haut', 'bas', 'rose', 'hill', 'ville', 'mont', 'pont', 'vieux', 'nouvelle', 'fond', 'terre', 'eau', 'mare', 'port', 'quatre', 'bornes'])
  const words = name.split(' ').filter((w) => w.length >= 4 && !generic.has(w))
  if (words.some((w) => norm.includes(` ${w} `))) return true
  // "Canonniers" for Cannoniers: one letter off on a long word is the same word.
  const textWords = norm.trim().split(' ')
  if (words.some((w) => w.length >= 6 && textWords.some((t) => Math.abs(t.length - w.length) <= 1 && oneEditApart(t, w)))) return true
  // Initials row: every letter of the row name appears as the first letter of consecutive short tokens / dotted initials.
  if (/^[a-z]{3,5}$/.test(name) && !name.includes(' ')) {
    const initials = norm.trim().split(' ').filter((t) => t.length <= 5).map((t) => t[0]).join('')
    return initials.includes(name) || norm.replace(/ /g, '').includes(name)
  }
  return false
}

/** True when b is a with one letter changed, added, removed, or two neighbours swapped ("canonniers" / "cannoniers"). */
function oneEditApart(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  if (a.length === b.length) {
    const diff: number[] = []
    for (let k = 0; k < a.length && diff.length <= 2; k++) if (a[k] !== b[k]) diff.push(k)
    if (diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]) return true
  }
  let i = 0, j = 0, edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++edits > 1) return false
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else { i++; j++ }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}

async function strongestModel() {
  const key = process.env.OPENAI_API_KEY
  if (!key) throw new Error('OPENAI_API_KEY is not configured.')
  const { createOpenAI } = await import('@ai-sdk/openai')
  return createOpenAI({ apiKey: key })(STRONGEST_MODEL)
}

/** Hints first, the model second. Never throws: a provider failure is "unknown", not a crash of the draft. */
export async function resolveLocality(text: string, rows: readonly LocalityRow[], hints: readonly LocalityHint[]): Promise<LocalityResolution> {
  const hinted = applyLocalityHints(text, hints, rows)
  if (hinted) return hinted
  if (!hasAddressSignal(text)) return { locality: null, confidence: 'low', why: 'no address in the text', alternatives: [], source: 'none' }
  try {
    return await resolveLocalityWithModel(text, rows)
  } catch (err) {
    console.warn('[locality-resolve] model unavailable', (err as Error)?.message)
    return { locality: null, confidence: 'low', why: 'resolver unavailable', alternatives: [], source: 'none' }
  }
}
