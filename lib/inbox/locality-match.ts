/**
 * Resolve what a customer typed to a real row of `localities`.
 *
 * Customers write "Vallee des pretres" for "Vallee Des Pretes", "Cpe" for
 * Curepipe, "troux aux biches" for "Trou Aux Biches". Exact/prefix/contains
 * matching sent all of those to the agent as "does not match the catalogue"
 * and made the AI ask questions it should not ask.
 *
 * Order: exact -> shorthand -> unique prefix/contains (a base name wins over
 * its own extensions, "Ebene" over "Ebene Cybercity") -> one-typo fuzzy with a
 * UNIQUE best -> full-address pass (see matchLocality). Anything ambiguous
 * still returns null: a confidently wrong locality routes the parcel to the
 * wrong contractor, an empty one gets fixed.
 */

export function normaliseLocality(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    // "Trou d'Eau Douce" and the customer's "Trou deau douce" must land on the same string.
    .replace(/[''`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    // "no.1vacoas", "48loretto", "no2": a house number glued to a word is two tokens.
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .trim()
    // "Saint Pierre", "Sainte Croix", "Ste Croix" and "St Croix" are one word to a
    // customer; the catalogue spells it both ways ("Saint Pierre", "St Paul").
    .replace(/\b(saint|sainte|ste)\b/g, 'st')
}

/**
 * Road words. English order puts the name BEFORE them ("Labourdonnais
 * street", "Geoffroy road", "Jhugroo lane"), French order AFTER ("rue Velore",
 * "route des Pamplemousses", "chemin Bassin", "ecole Notre Dame"); avenue goes
 * both ways ("Wellington Avenue Rose Hill" vs "Avenue Telfair") and is read
 * from what precedes it. A name on the street side of one of these is a
 * street, never the locality: Avenue Telfair is in Quatre Bornes, Telfair the
 * locality is in Moka (another contractor); Labourdonnais Street is in Port
 * Louis, Labourdonnais the locality is in the north; Pamplemousses Street is
 * in Port Louis.
 */
const ROAD_AFTER_NAME = new Set(['road', 'rd', 'street', 'str', 'lane', 'ln'])
const ROAD_BEFORE_NAME = new Set(['rue', 'route', 'rte', 'chemin', 'impasse', 'allee', 'boulevard', 'bd', 'ecole', 'eglise', 'lycee'])
const ROAD_EITHER_SIDE = new Set(['avenue', 'ave', 'av'])
/** Articles between a French road word and its name: "route des Pamplemousses", "rue la Reine", "route vers Pointe aux Piments". */
const ARTICLES = new Set(['de', 'des', 'du', 'd', 'la', 'le', 'les', 'l', 'vers'])
/**
 * The name BEFORE these is a landmark. Landmarks are usually named after the
 * place they stand in ("Candos hospital", "Cascavelle Mall", "Mont Ida school
 * lane", "cite martial market") so the name still counts - just below a plain
 * locality written next to it: "near Plaisance Shopping mall (Gros Billot)" is
 * Gros Billot. Some landmarks are locality rows themselves ("Victoria
 * Hospital", "Bagatelle Mall") and match as a whole run before this applies.
 */
const LANDMARK_AFTER_NAME = new Set(['school', 'college', 'hospital', 'clinic', 'church', 'temple', 'mosque', 'kovil', 'mall', 'shopping', 'market', 'bazaar', 'station', 'supermarket', 'garage', 'pharmacy', 'hotel', 'stadium', 'cemetery'])
/**
 * Words that are never a locality on their own: an address window made only
 * of these (or of numbers) gets no typo search. They may still sit INSIDE a
 * row name ("Couvent De Lorette Road", "Morcellement St Andre", "Cite La
 * Cure", "S.S.R.N.Hospital"), so they are not stripped from the text and exact
 * windows still see them.
 */
const FILLER = new Set([
  ...ROAD_AFTER_NAME, ...ROAD_BEFORE_NAME, ...ROAD_EITHER_SIDE, ...ARTICLES, ...LANDMARK_AFTER_NAME,
  'at', 'a', 'in', 'on', 'dans', 'lor', 'kot', 'cot', 'pres', 'near', 'nr', 'opp', 'opposite', 'behind', 'next', 'to', 'the', 'and', 'or', 'ou',
  'no', 'num', 'lot', 'plot', 'bk', 'blk', 'block', 'apt', 'appt', 'flat', 'house', 'add', 'address', 'adresse', 'cite', 'morcellement', 'morc', 'mrc', 'residence', 'res', 'camp',
])

/**
 * Towns and large villages that customers append as the CONTAINER of the place
 * they actually live in: "Glen Park Vacoas", "Palma Quatre Bornes", "Riche
 * Mare Flacq", "Port Louis - Tranquebar", "Flacq Bramsthan". When an address
 * names one of these next to another known locality, the other one is where
 * the rider goes; alone, the town is the answer as before. Normalised names
 * (so "st pierre", "lescalier").
 */
export const CONTAINER_TOWNS = new Set([
  'port louis', 'beau bassin', 'rose hill', 'quatre bornes', 'vacoas', 'phoenix', 'curepipe', 'ebene', 'flacq', 'central flacq', 'centre de flacq',
  'mahebourg', 'pamplemousses', 'triolet', 'goodlands', 'riviere du rempart', 'grand bay', 'terre rouge', 'baie du tombeau', 'moka', 'st pierre',
  'rose belle', 'new grove', 'plaine magnien', 'chemin grenier', 'souillac', 'surinam', 'riviere des anguilles', 'bel ombre', 'bambous',
  'quartier militaire', 'black river', 'tamarin', 'flic en flac', 'albion', 'petite riviere', 'pointe aux sables', 'bel air', 'bel air riviere seche',
  'lescalier', 'camp de masque pave', 'lalmatie', 'bon accueil', 'brisee verdiere',
])

/**
 * Towns so large that the bare name leaves the rider guessing. "Curepipe"
 * alone was booked on 198 orders in 30 days (22 Oct) and only 10 carried a
 * note saying where; S@b (22 Oct) said "Curepipe", was confirmed, then wrote
 * "working hours - Forest Side". The AI asks ONCE where exactly; an answer
 * that is one of these areas becomes the locality, anything else keeps the
 * town and goes to notes. Keys normalised, values are catalogue row names.
 */
export const BROAD_TOWN_AREAS: Record<string, string[]> = {
  curepipe: ['Forest Side', 'Eau Coulee', 'Floreal', 'Wooton', 'Camp Fouquereaux', 'Malherbes', 'Cite Malherbes', 'Les Casernes Curepipe'],
}

const foldText = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const wholePhrase = (haystack: string, needle: string) => new RegExp(`(?:^| )${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: |$)`).test(haystack)

/** "Where exactly in Curepipe?", "Ou exactement a Curepipe?", "Ki kote dan Curepipe?" - our own area question. */
const AREA_QUESTION = /\b(?:where|which (?:part|area|side)|ou|quel(?:le)? (?:partie|quartier|zone|cote)|ki (?:kote|landrwa|zone))\b[^?\n]{0,40}?\b(?:exactly|exactement|precisement|in|dans|a|dan)\b/

/**
 * The customer's locality is a broad town: the areas to ask about, and whether
 * we already asked (one of OUR lines named the town with an area question, or
 * listed two of its areas). Null for any other locality.
 */
export function broadTownAsk<T>(input: { named: T | null | undefined; nameOf: (r: T) => string; businessTexts: readonly string[] }): { name: string; options: string[]; asked: boolean } | null {
  if (!input.named) return null
  const name = input.nameOf(input.named)
  const key = normaliseLocality(name)
  const options = BROAD_TOWN_AREAS[key]
  if (!options) return null
  const asked = input.businessTexts.some((t) => {
    const f = foldText(t)
    if (!wholePhrase(f, key)) return false
    const listed = options.filter((o) => wholePhrase(f, foldText(o))).length
    return AREA_QUESTION.test(f) || listed >= 2
  })
  return { name, options, asked }
}

const WORK_HOURS = /\b(?:(?:working|work|office|business) ?(?:hours?|time|days?)|daytime|during the day|in the day|heures? de (?:travail|bureau)|ler travay|lor travay|at work|au travail|la journee)\b/
const AFTER_HOURS = /\b(?:after(?: the)? (?:work|working ?hours?|office|job|\d{1,2}(?:[:.h]\d{2})? ?(?:pm|h|hrs)?)|after$|evening|soir|apres(?: le| les)? (?:travail|boulot|heures)|apre travay|week ?end|night|lanwit)\b/

/**
 * Two places, one for the day and one for the evening: "Working hours - Forest
 * Side / After working hours - Eau Coulee" (S@b, 22 Oct). Riders deliver in
 * the day, so the working-hours place is where the parcel goes; the other is
 * a note. Returns that one row name, or null when the text does not split its
 * places by hours (a single place, or no hours at all, is for the normal path).
 */
export function workingHoursLocality(text: string | null | undefined, names: readonly string[]): string | null {
  if (!text) return null
  const byLength = [...names].filter(Boolean).sort((a, b) => b.length - a.length)
  const named = (segment: string) => {
    const hits: string[] = []
    for (const n of byLength) {
      const f = foldText(n)
      if (f && wholePhrase(segment, f) && !hits.some((h) => foldText(h).includes(f))) hits.push(n)
    }
    return hits
  }
  const work = new Set<string>()
  const all = new Set<string>()
  for (const raw of text.split(/\n+|[|;,]|(?<=[.!?])\s+/)) {
    const segment = foldText(raw)
    if (!segment) continue
    const places = named(segment)
    for (const p of places) all.add(p)
    if (!places.length || AFTER_HOURS.test(segment) || !WORK_HOURS.test(segment)) continue
    for (const p of places) work.add(p)
  }
  if (all.size < 2 || work.size !== 1) return null
  return [...work][0]
}

/** Mauritian shorthand -> full name, all in normalised form. */
export const LOCALITY_SHORTHAND: Record<string, string> = {
  cpe: 'curepipe',
  crp: 'curepipe',
  qb: 'quatre bornes',
  'q bornes': 'quatre bornes',
  qbornes: 'quatre bornes',
  '4 bornes': 'quatre bornes',
  rh: 'rose hill',
  'r hill': 'rose hill',
  rhill: 'rose hill',
  pl: 'port louis',
  'p louis': 'port louis',
  plouis: 'port louis',
  'port lwi': 'port louis',
  // The mall is spelt Tribeca; the row is "Tribecca Mall". 31 texts in 60 days
  // wrote one of these, 10 of them "tribeca" alone - typo search is off for
  // whole messages, so the spelling is an alias, not a near-miss.
  tribeca: 'tribecca mall',
  'tribeca mall': 'tribecca mall',
  bb: 'beau bassin',
  'b bassin': 'beau bassin',
  // "Bbassin" is an abbreviation. Do not let one-edit matching remove the
  // initial B and route it to Bassin, a different place near Quatre Bornes.
  bbassin: 'beau bassin',
  bbasssin: 'beau bassin',
  bbasin: 'beau bassin',
  'b basin': 'beau bassin',
  'b basssin': 'beau bassin',
  'b bassinn': 'beau bassin',
  beaubassin: 'beau bassin',
  'beau basin': 'beau bassin',
  'beau basssin': 'beau bassin',
  grandbassin: 'grand bassin',
  'grand basin': 'grand bassin',
  'grand basssin': 'grand bassin',
  gb: 'grand bay',
  'g bay': 'grand bay',
  'grand baie': 'grand bay',
  vcs: 'vacoas',
  mhbg: 'mahebourg',
  mbg: 'mahebourg',
  pmpl: 'pamplemousses',
  pamplemousse: 'pamplemousses',
  tdd: "trou d'eau douce",
  fef: 'flic en flac',
  'flic n flac': 'flic en flac',
  'flic-en-flac': 'flic en flac',
  ebe: 'ebene',
  tab: 'trou aux biches',
  rdr: 'riviere du rempart',
  'r du rempart': 'riviere du rempart',
  gdl: 'goodlands',
  'st julien': 'st julien village',
  'riviere noire': 'black river',
  fs: 'forest side',
  'f side': 'forest side',
  'petit riviere': 'petite riviere',
  // "Pointe" starts several unrelated places. A partial name must not
  // outrank the rest of the customer's words ("Pointe aux Pimeny").
  'pointe aux piment': 'pointe aux piments',
  'pointe aux pimeny': 'pointe aux piments',
  'pointe o piment': 'pointe aux piments',
  'pointe o piments': 'pointe aux piments',
  'pointe aux sable': 'pointe aux sables',
  'pointe aux canonniers': 'pointe aux cannoniers',
  // Jin Fei as customers type it (60 days: jinfei, jinfet, jin feui) - the typo pass is off for whole messages.
  jinfet: 'jin fei',
  'jin feui': 'jin fei',
  'jin fey': 'jin fei',
  jinfey: 'jin fei',
  // Grand River North West is written as initials; "36 route Paille G.R.West"
  // (28 Nov) matched nothing and the model booked Quatre Bornes.
  'g r n w': 'grnw',
  'g r west': 'grnw',
  'gr west': 'grnw',
  'g r n west': 'grnw',
  'grn west': 'grnw',
  'grand river north west': 'grnw',
  'grand river nw': 'grnw',
  'grande riviere nord ouest': 'grnw',
  'grand riviere nord ouest': 'grnw',
  // Names of several places (see AMBIGUOUS_LOCALITIES): written WITH their
  // area they are that area's row; written alone they resolve to nothing.
  'reunion maurel': 'petit raffray',
  'reunion moral': 'petit raffray',
  'reunion vacoas': 'reunion',
  'riverside phoenix': 'phoenix',
  'riverside riviere du rempart': 'riverside',
  'bois cheri sud': 'bois cheri south',
  'bois cheri du sud': 'bois cheri south',
  'bois cheri dans le sud': 'bois cheri south',
  'bois cheri in the south': 'bois cheri south',
  'bois cheri dan sid': 'bois cheri south',
  'bois cheri de moka': 'bois cheri moka',
  'bois cheri a moka': 'bois cheri moka',
  'bois cheri dans moka': 'bois cheri moka',
  'bois cheri dan moka': 'bois cheri moka',
  'bois cheri in moka': 'bois cheri moka',
  'moka bois cheri': 'bois cheri moka',
  'sud bois cheri': 'bois cheri south',
  'south bois cheri': 'bois cheri south',
}

/**
 * One name, several places. The catalogue has ONE "Reunion" row, on the
 * Vacoas route (VAC09), but Reunion Maurel is near Petit Raffray in the north;
 * ONE "Riverside" row (Riviere du Rempart) but customers write "Riverside
 * Phoenix" and "Riverside Lane, Pamplemousses". Riders found Petit Raffray
 * parcels on the Vacoas route (Reunion Maurel, 16 Oct). Written alone, these
 * names match no row: the AI asks which one (`options`, shown to the customer)
 * and never confirms an order on them. Written next to an area, `via` sends
 * the parcel to that area's row. Keys and `via` names are normalised.
 */
export const AMBIGUOUS_LOCALITIES: Record<string, { options: string[]; via: Record<string, string> }> = {
  'bois cheri': {
    options: ['Bois Cheri Moka', 'Bois Cheri South'],
    via: { moka: 'bois cheri moka', sud: 'bois cheri south', south: 'bois cheri south' },
  },
  reunion: {
    options: ['Reunion Maurel (Petit Raffray)', 'Reunion Vacoas'],
    via: { vacoas: 'reunion', 'petit raffray': 'petit raffray', 'trois bras': 'petit raffray', 'belle vue maurel': 'petit raffray' },
  },
  riverside: {
    options: ['Riverside (Riviere du Rempart)', 'Riverside Phoenix', 'Riverside Lane, Pamplemousses'],
    via: { 'riviere du rempart': 'riverside', phoenix: 'phoenix', pamplemousses: 'pamplemousses' },
  },
}

/** A customer's own words about easily confused localities. No catalogue,
 * past order, model or approximate geographic inference is used here. */
export type LocalityEvidence = {
  family: 'bassin' | 'bois-cheri' | 'pointe'
  locality: string | null
  options: string[]
}

const COLLISION_GROUPS: Record<LocalityEvidence['family'], string[]> = {
  bassin: ['Beau Bassin', 'Bassin', 'Grand Bassin'],
  'bois-cheri': AMBIGUOUS_LOCALITIES['bois cheri'].options,
  pointe: ['Pointe Aux Piments', 'Pointe Aux Sables', 'Pointe Aux Cannoniers', 'Pointe Aux Biches'],
}

const collisionNames = new Map<string, Pick<LocalityEvidence, 'family' | 'locality'>>()
for (const family of Object.keys(COLLISION_GROUPS) as LocalityEvidence['family'][]) {
  for (const locality of COLLISION_GROUPS[family]) collisionNames.set(normaliseLocality(locality), { family, locality })
}
for (const [short, full] of Object.entries(LOCALITY_SHORTHAND)) {
  const place = collisionNames.get(full)
  if (place) collisionNames.set(short, place)
}
collisionNames.set('bois cheri', { family: 'bois-cheri', locality: null })
const longestCollision = Math.max(...Array.from(collisionNames.keys(), (key) => key.split(' ').length))
const collisionWords = new Set(Array.from(collisionNames.keys(), (key) => key.split(' ')[0]))

// Use the same convention for French and English street names in the raw
// evidence guard and the address matcher, including names with several words.
function roadOwners(tokens: string[], stIsStreet: (i: number) => boolean) {
  const streetBy = tokens.map(() => -1)
  tokens.forEach((t, i) => {
    const prev = i > 0 ? tokens[i - 1] : null
    const prevIsName = prev !== null && prev.length > 1 && !FILLER.has(prev) && !/^\d/.test(prev)
    if (ROAD_AFTER_NAME.has(t) || (ROAD_EITHER_SIDE.has(t) && prevIsName) || (t === 'st' && prevIsName && stIsStreet(i))) {
      if (prev !== null) streetBy[i - 1] = i
    } else if (ROAD_BEFORE_NAME.has(t) || ROAD_EITHER_SIDE.has(t)) {
      let j = i + 1
      while (j < tokens.length && ARTICLES.has(tokens[j])) j++
      if (j < tokens.length) streetBy[j] = i
    }
  })
  return streetBy
}

/**
 * Read the longest complete phrase first. "Beau Bassin" never supplies
 * evidence for "Bassin", including when it is a street. Explicit alternatives
 * stay unresolved; a subsequent standalone answer can settle the question.
 */
export function localityEvidence(text: string | null | undefined): LocalityEvidence | null {
  const tokens = normaliseLocality(text ?? '').split(' ')
  if (!tokens.some((word) => collisionWords.has(word))) return null
  const streetBy = roadOwners(tokens, (i) => !tokens[i + 1] || FILLER.has(tokens[i + 1]) || /^\d/.test(tokens[i + 1]) || CONTAINER_TOWNS.has(tokens.slice(i + 1, i + 3).join(' ')))
  let evidence: LocalityEvidence | null = null
  for (let i = 0; i < tokens.length; i++) {
    if (!collisionWords.has(tokens[i])) continue
    for (let k = Math.min(longestCollision, tokens.length - i); k > 0; k--) {
      const phrase = tokens.slice(i, i + k).join(' ')
      const place = collisionNames.get(phrase)
      if (!place || (phrase === 'bb' && tokens.length > 1)) continue
      const last = i + k - 1
      const street = streetBy[i] >= 0 || streetBy[last] >= 0
      const alternative = /^(or|ou|ouswa|and|et)$/.test(tokens[i - 1]) || /\s\/\s/.test(text ?? '')
      const rejected = /\b(?:not|dont|don t|never|pas|pa)(?: (?:deliver|send|livre|livrer|to|at|in|a|au|dans|dan|kot|it)){0,4}$/.test(tokens.slice(Math.max(0, i - 6), i).join(' '))
      const nextBranch = /^(or|ou|ouswa)$/.test(tokens[last + 1]) ? last + 2 : last + 1
      const eitherBranch = place.family === 'bois-cheri' && /^(moka|sud|south)$/.test(tokens[nextBranch]) &&
        (tokens[nextBranch] === 'moka' ? place.locality === 'Bois Cheri South' : place.locality === 'Bois Cheri Moka')
      i = last
      if (street) break
      if (rejected || eitherBranch || (alternative && evidence && place.family === evidence.family && place.locality !== evidence.locality)) {
        evidence = { family: place.family, locality: null, options: [...COLLISION_GROUPS[place.family]] }
      } else {
        evidence = { ...place, options: [...COLLISION_GROUPS[place.family]] }
      }
      break
    }
  }
  // A separate unambiguous answer can come after a phone number or another
  // short message. Never interpret a free-standing "South" without a question.
  if (evidence?.family === 'bois-cheri' && !evidence.locality && text?.includes('\n')) {
    for (const raw of text.split('\n').reverse()) {
      const line = normaliseLocality(raw)
      if (wholePhrase(line, 'bois cheri')) break
      const choice = /^(moka|sud|south)(?: please| svp)?$/.exec(line)?.[1]
      if (!choice) continue
      evidence.locality = choice === 'moka' ? 'Bois Cheri Moka' : 'Bois Cheri South'
      break
    }
  }
  return evidence
}

/** Compare only actual competitors. A qualified suburb such as Chebel in
 * Beau Bassin is allowed, even though its catalogue name differs from town. */
export function localityConflict(text: string | null | undefined, chosen: string | null | undefined): boolean {
  const selected = collisionNames.get(normaliseLocality(chosen ?? ''))
  if (!selected) return false
  const evidence = localityEvidence(text)
  return Boolean(evidence && evidence.family === selected.family && (!evidence.locality || evidence.locality !== selected.locality))
}

/** A match that landed on a bare ambiguous name ("Reunion" alone), not on a qualified one ("Reunion Vacoas" = shorthand). */
function isBareAmbiguous<T>(m: LocalityMatch<T> | null, nameOf: (r: T) => string): boolean {
  return Boolean(m && m.how !== 'shorthand' && AMBIGUOUS_LOCALITIES[normaliseLocality(nameOf(m.row))])
}

/**
 * The customer named a place that has several namesakes and nothing in the
 * text says which: the options to ask about. Null when the text resolves to
 * a row (or names no such place).
 */
export function ambiguousLocalityIn<T>(text: string | null | undefined, rows: readonly T[], nameOf: (r: T) => string): { name: string; options: string[] } | null {
  // Unlike Reunion, "Bois Cheri" has no bare catalogue row to find.
  const evidence = localityEvidence(text)
  if (evidence && !evidence.locality) {
    const name = evidence.family === 'bois-cheri' ? 'Bois Cheri' : evidence.family === 'bassin' ? 'Bassin' : 'Pointe'
    return { name, options: evidence.options }
  }
  const norm = normaliseLocality(text ?? '')
  if (!Object.keys(AMBIGUOUS_LOCALITIES).some((name) => wholePhrase(norm, name))) return null
  if (matchAddress(text, rows, nameOf, { fuzzy: false })) return null
  const loose = matchAddress(text, rows, nameOf, { fuzzy: false, allowAmbiguous: true })
  if (!loose) return null
  const key = normaliseLocality(nameOf(loose.row))
  const entry = AMBIGUOUS_LOCALITIES[key]
  return entry ? { name: nameOf(loose.row), options: entry.options } : null
}

/** Human-readable list for the AI prompt, so the reply spells the full name. */
export const LOCALITY_SHORTHAND_HINT =
  'Cpe = Curepipe, QB = Quatre Bornes, RH = Rose Hill, PL = Port Louis, BB / B. Bassin / Bbassin / Bbasssin = Beau Bassin, Bassin and Grand Bassin are separate places, GB / Grand Baie = Grand Bay, Vcs = Vacoas, Mhbg = Mahebourg, Pmpl = Pamplemousses, TdD = Trou d\'Eau Douce, FeF = Flic en Flac, Ebe = Ebene, RdR = Riviere du Rempart, FS = Forest Side'

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/** Typo budget: 1 for short names, 2 from 12 characters, never more. */
function typoBudget(len: number): number {
  return len >= 12 ? 2 : len >= 5 ? 1 : 0
}

export type LocalityMatch<T> = { row: T; how: 'exact' | 'shorthand' | 'prefix' | 'contains' | 'fuzzy' | 'address' }

/**
 * `allowAmbiguous` only for an address an order ALREADY carries (the open
 * order, the delivered one being exchanged): re-reading it must not lose it.
 */
export function matchLocality<T>(
  guess: string | null | undefined,
  rows: readonly T[],
  nameOf: (r: T) => string,
  { allowAmbiguous = false }: { allowAmbiguous?: boolean } = {},
): LocalityMatch<T> | null {
  const direct = matchLocalityText(guess, rows, nameOf)
  if (direct && (allowAmbiguous || !isBareAmbiguous(direct, nameOf))) return direct
  return matchAddress(guess, rows, nameOf, { allowAmbiguous })
}

/** What a place named in an address turned out to be. Lower wins; a street is never returned. */
const PLAIN = 0
const LANDMARK = 1
const TOWN = 2
/** "Reunion" alone: loses to any other place written beside it, and alone resolves to nothing. */
const AMBIGUOUS = 2.5
const STREET = 3

/**
 * A full address, often naming more than one known place: "7 cascades
 * Henrietta Vacoas", "Am in Port Louis, Les Salines", "Labourdonnais street
 * Port Louis", "Rte des Pamplemousses, St Croix". Measured over 30 days of
 * customer messages (8 Oct), three rules decide which one the rider needs:
 *
 * 1. Exact runs before fuzzy ones. "Donatella Cassia ... ville noire" is
 *    Ville Noire; a surname one typo from Cassis is not an address. Fuzzy
 *    runs are only consulted when no exact run is usable.
 * 2. A name on the street side of a road word is a street, never the
 *    locality: "Avenue Telfair, Quatre Bornes" is Quatre Bornes, "Geoffroy
 *    road, Bambous" is Bambous, "route Bassin ... Ste Croix" is St Croix.
 *    Alone ("Palma rd", "Route Bois Cheri") it yields nothing and the agent
 *    picks - Port Louis names its streets after half the island's towns.
 * 3. The village or suburb beats the town it sits in, in EITHER order: "Glen
 *    Park Vacoas" and "Vacoas Glen Park" are both Glen Park (CONTAINER_TOWNS);
 *    a landmark's namesake sits between the two. Same rank: the first one
 *    written (Mauritians write small to large).
 *
 * Anjita, 8 Oct: "7 cascades Henrietta vacoas" was read as Vacoas because
 * only the first and last runs were tried and the town sat last.
 */
export function matchAddress<T>(
  guess: string | null | undefined,
  rows: readonly T[],
  nameOf: (r: T) => string,
  // `fuzzy: false` for a whole message rather than an address the model
  // extracted: over 14 days of customer texts (11 Oct) the typo pass read
  // "let me the amount" as The Mount. A place the customer actually typed is
  // spelled closely enough to match exactly after normalisation.
  { fuzzy = true, allowAmbiguous = false }: { fuzzy?: boolean; allowAmbiguous?: boolean } = {},
): LocalityMatch<T> | null {
  const tokens = normaliseLocality(guess ?? '').split(' ').filter(Boolean)
  // One word is still an address when it is a row ("Trianon", "Tribeca"):
  // the single window below gets the exact and shorthand passes only.
  if (tokens.length < 1) return null
  const evidence = localityEvidence(guess)
  if (evidence && !evidence.locality && !allowAmbiguous) return null

  // Windows of filler, numbers and initials are not worth a typo search; they
  // can still match a row exactly ("s,s,r,n hospital" is S.S.R.N.Hospital).
  const isFillerOnly = (from: number, to: number) => tokens.slice(from, to).every((w) => FILLER.has(w) || /^\d/.test(w) || w.length === 1)
  const rowStartsAt = (p: number) => {
    for (let k = tokens.length - p; k >= 1; k--) {
      if (matchLocalityText(tokens.slice(p, p + k).join(' '), rows, nameOf, { strict: true, fuzzy: false })) return true
    }
    return false
  }
  // "st" is Saint in "Balgobin lane st paul" and Street in "Labourdonnais st
  // Port Louis". It is Street when no row starts with it and what follows is a
  // town, a number, filler or nothing; an unknown word after it ("st luis") is
  // read as a saint, the far more common Mauritian use.
  const stIsStreet = (i: number) => !rowStartsAt(i) && (i + 1 >= tokens.length || /^\d/.test(tokens[i + 1]) || FILLER.has(tokens[i + 1]) || rowStartsAt(i + 1))

  const streetBy = roadOwners(tokens, stIsStreet)

  const scan = (fuzzy: boolean) => {
    const found: { row: T; start: number; rank: number }[] = []
    for (let start = 0; start < tokens.length; ) {
      let hit: { row: T; len: number; bare: boolean } | null = null
      for (let k = tokens.length - start; k >= 1 && !hit; k--) {
        if (fuzzy && isFillerOnly(start, start + k)) continue
        const run = matchLocalityText(tokens.slice(start, start + k).join(' '), rows, nameOf, { strict: true, fuzzy })
        if (run) hit = { row: run.row, len: k, bare: isBareAmbiguous(run, nameOf) }
      }
      if (!hit) {
        start++
        continue
      }
      const last = start + hit.len - 1
      // A road word INSIDE the matched run is part of the row's own name
      // ("Chemin Grenier", "Allee Brillant", "Couvent De Lorette Road").
      const streetFrom = (p: number) => streetBy[p] >= 0 && (streetBy[p] < start || streetBy[p] > last)
      const rank = streetFrom(start) || streetFrom(last) ? STREET : hit.bare ? AMBIGUOUS : CONTAINER_TOWNS.has(normaliseLocality(nameOf(hit.row))) ? TOWN : LANDMARK_AFTER_NAME.has(tokens[last + 1]) ? LANDMARK : PLAIN
      found.push({ row: hit.row, start, rank })
      start += hit.len
    }
    return found.filter((f) => f.rank !== STREET)
  }

  const exactRuns = scan(false)
  const found = exactRuns.length ? exactRuns : fuzzy ? scan(true) : []
  // A standalone answer to "Bois Cheri Moka or Bois Cheri South?" can
  // otherwise be interpreted as Moka town or missed entirely ("Sud").
  if (evidence?.family === 'bois-cheri' && evidence.locality && !found.some((f) => f.rank === PLAIN)) {
    const target = normaliseLocality(evidence.locality)
    const qualified = normalisedCatalogue(rows, nameOf).find((s) => s.n === target)
    if (qualified) return { row: qualified.row, how: 'address' }
  }
  if (!found.length) return null
  // "Reunion ... Vacoas" is Reunion Vacoas, "Reunion ... Trois Bras" is the
  // north: an area written beside an ambiguous name decides which namesake.
  const ambiguous = found.find((f) => f.rank === AMBIGUOUS)
  if (ambiguous) {
    const via = AMBIGUOUS_LOCALITIES[normaliseLocality(nameOf(ambiguous.row))].via
    for (const f of found) {
      const target = f !== ambiguous ? via[normaliseLocality(nameOf(f.row))] : undefined
      const row = target ? normalisedCatalogue(rows, nameOf).find((s) => s.n === target)?.row : undefined
      if (row) return { row, how: 'address' }
    }
  }
  const best = found.reduce((a, b) => (b.rank < a.rank || (b.rank === a.rank && b.start < a.start) ? b : a))
  if (best.rank === AMBIGUOUS && !allowAmbiguous) return null
  // A correction ("Bassin" then "No, Beau Bassin") outranks the old
  // locality even if the older name is a suburb and the new one is a town.
  if (evidence?.locality && localityConflict(guess, nameOf(best.row))) {
    const target = normaliseLocality(evidence.locality)
    const corrected = found.find((f) => normaliseLocality(nameOf(f.row)) === target)
    return corrected ? { row: corrected.row, how: 'address' } : null
  }
  return { row: best.row, how: 'address' }
}

// The address pass tries every window of a text against the catalogue;
// normalising ~2,000 names once per rows array instead of once per window.
const catalogueCache = new WeakMap<readonly unknown[], { row: unknown; n: string }[]>()
/**
 * A landmark row answers to its name without the landmark word: customers
 * write "Tribecca", "Jeetoo", "Hilton", never "Tribecca Mall" (31 Tribeca
 * texts in 60 days, 0 matched). The head is an alias only when no plain row
 * owns it ("Bagatelle" exists beside "Bagatelle Mall", so the plain row keeps
 * it) and no other row uses any of its words ("Victoria Hospital" must not
 * swallow every Victoria). A long last word stands alone too: "jeetoo" for
 * "Dr. A. G. Jeetoo Hospital". Aliases sit AFTER the real rows so an exact
 * search finds the row first; a tie in the typo search is one row, not two.
 */
export function landmarkAliases<T>(entries: readonly { row: T; n: string }[]): { row: T; n: string }[] {
  const names = new Set(entries.map((e) => e.n))
  const rowsUsing = new Map<string, number>()
  for (const e of entries) for (const t of new Set(e.n.split(' '))) rowsUsing.set(t, (rowsUsing.get(t) ?? 0) + 1)
  const unique = (t: string) => (rowsUsing.get(t) ?? 0) === 1
  const out: { row: T; n: string }[] = []
  for (const e of entries) {
    const toks = e.n.split(' ')
    let end = toks.length
    while (end > 1 && LANDMARK_AFTER_NAME.has(toks[end - 1])) end--
    if (end === toks.length) continue
    const head = toks.slice(0, end)
    const headText = head.join(' ')
    if (headText.replace(/ /g, '').length >= 5 && !names.has(headText) && head.every(unique)) out.push({ row: e.row, n: headText })
    const last = head[head.length - 1]
    if (head.length > 1 && last.length >= 6 && !names.has(last) && unique(last)) out.push({ row: e.row, n: last })
  }
  return out
}

function normalisedCatalogue<T>(rows: readonly T[], nameOf: (r: T) => string): { row: T; n: string }[] {
  const hit = catalogueCache.get(rows)
  if (hit) return hit as { row: T; n: string }[]
  const real = rows.map((r) => ({ row: r, n: normaliseLocality(nameOf(r)) })).filter((s) => s.n)
  const scored = [...real, ...landmarkAliases(real)]
  catalogueCache.set(rows, scored)
  return scored
}

/**
 * One string against the catalogue. `strict` (address windows) skips the
 * prefix/contains passes: a two-word window like "douce beline" must not pick
 * a locality just because it shares a fragment with one. `fuzzy: false` keeps
 * the typo pass out of the way while exact runs are being collected.
 */
function matchLocalityText<T>(
  guess: string | null | undefined,
  rows: readonly T[],
  nameOf: (r: T) => string,
  { strict = false, fuzzy = true }: { strict?: boolean; fuzzy?: boolean } = {},
): LocalityMatch<T> | null {
  if (!guess?.trim()) return null
  let g = normaliseLocality(guess)
  if (!g) return null

  const scored = normalisedCatalogue(rows, nameOf)
  const exactOf = (needle: string) => scored.find((s) => s.n === needle)

  const exact = exactOf(g)
  if (exact) return { row: exact.row, how: 'exact' }
  // A partial catalogue must never turn a shared name into a unique prefix.
  if (g === 'bois cheri' || g === 'pointe' || g === 'pointe aux') return null

  // "Glenpark vacoas" (28 Nov) read as Vacoas: a multi-word row written as one
  // word is still that row. Only whole single tokens of 7+ letters, so "quatre"
  // or a typo never glues onto something. NOT for the big towns: a glued
  // "Portlouis" / "rosehill" became an exact run and silenced the typo pass that
  // found the suburb beside it ("vallée des prêtres Portlouis" went from Vallee
  // Des Pretes to Port Louis in the 30-day replay). The town is the fallback
  // anyway; the suburb is what the rider needs.
  // 6 letters when both halves are real words of 3+ ("jinfei" = Jin Fei, Vanishah 29 Nov: 7 customers in 60
  // days wrote it glued); 7+ otherwise.
  if (!g.includes(' ') && g.length >= 6) {
    const glued = scored.find((s) => s.n.includes(' ') && !CONTAINER_TOWNS.has(s.n) && s.n.replace(/ /g, '') === g
      && (g.length >= 7 || s.n.split(' ').every((w) => w.length >= 3)))
    if (glued) return { row: glued.row, how: 'exact' }
  }

  // Inside a sentence (strict) a two-letter shorthand is more often a word:
  // "2 pl" is "2 please", not Port Louis; "1 tab" is a tablet.
  const short = strict && (g.length <= 2 || g === 'tab') ? undefined : LOCALITY_SHORTHAND[g]
  if (short) {
    const hit = exactOf(short)
    if (hit) return { row: hit.row, how: 'shorthand' }
    g = short
  }

  // A base locality wins over its own extensions: "ebene" -> Ebene, not Ebene Cybercity.
  const pickBase = (cands: typeof scored) => {
    if (cands.length === 1) return cands[0]
    const shortest = [...cands].sort((a, b) => a.n.length - b.n.length)[0]
    return cands.every((c) => c.n.startsWith(shortest.n)) ? shortest : null
  }

  // Only the "text is a fragment of a name" direction lives here ("quatre" ->
  // Quatre Bornes, "aux biches" -> Trou Aux Biches), on whole words: "in beau
  // bassin" is not a fragment of "st martIN BEAU BASSIN". Text LONGER than a
  // name is an address and goes through matchAddress, which weighs every place
  // it names.
  if (g.length >= 3 && !strict) {
    const prefix = pickBase(scored.filter((s) => s.n.startsWith(g)))
    if (prefix) return { row: prefix.row, how: 'prefix' }
  }
  if (g.length >= 4 && !strict) {
    const contains = pickBase(scored.filter((s) => ` ${s.n} `.includes(` ${g} `)))
    if (contains) return { row: contains.row, how: 'contains' }
  }

  if (!fuzzy) return null
  const budget = typoBudget(g.length)
  if (budget > 0) {
    let best: { row: T; d: number }[] = []
    for (const s of scored) {
      if (Math.abs(s.n.length - g.length) > budget) continue
      const d = levenshtein(g, s.n)
      if (d > budget) continue
      if (!best.length || d < best[0].d) best = [{ row: s.row, d }]
      else if (d === best[0].d && !best.some((b) => b.row === s.row)) best.push({ row: s.row, d })
    }
    if (best.length === 1) return { row: best[0].row, how: 'fuzzy' }
  }

  return null
}
