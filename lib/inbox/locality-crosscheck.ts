import { CONTAINER_TOWNS, LOCALITY_SHORTHAND, localityConflict, localityEvidence, matchAddress, normaliseLocality } from './locality-match'

/**
 * A second look at the locality an order is about to be booked on, whoever
 * picked it (agent from the list, AI draft, last delivery prefill).
 *
 * Cedric, AK-1019334 (3 Dec): he wrote "Cite la chaux Mahébourg", the AI read
 * Mahebourg, the agent picked Mare La Chaux from the list (Flacq, another
 * contractor) and the rider had to move it the next day. Over 30 days, 35
 * orders had the AI's locality replaced by the agent: 21 were refinements in
 * the same district (Vacoas -> Solferino 2), the real mistakes - human and AI
 * alike - all jumped district on a street / neighbourhood / landmark that
 * shares a word with another village ("Bassin Road Quatre-Bornes" -> Bassin,
 * "College St Joseph / Curepipe" -> St Joseph, "Cite la chaux" -> Mare La
 * Chaux). The general check only questions a district change. Explicitly
 * competing names are checked first, even inside the same district.
 */

export type CheckRow = { name: string; district: string | null }

export type LocalityConflict = {
  source: 'customer' | 'ai' | 'history'
  locality: string
  district: string | null
  /** The customer's own words, for 'customer'. */
  quote?: string
  /** Day of the last delivery, for 'history'. */
  when?: string | null
}

export type LocalityCheck = {
  chosen: string
  chosenDistrict: string | null
  conflicts: LocalityConflict[]
  /** The place the evidence agrees on, offered as one click. */
  suggestion: string | null
  /**
   * The customer's own words name another district: the agent must look before
   * booking. The AI's pick and the last delivery only inform - replayed on the
   * 35 overrides of Nov, every AI-only disagreement was the AI being wrong
   * (a map pin, "M st andre", "Royal Road Lallmatie"), and people move.
   */
  blocking: boolean
}

// Same road words as the matcher: a name on the street side of one is a street
// ("Bassin Road Quatre-Bornes", "rue Bassin"), never the place the customer means.
const ROAD_AFTER = new Set(['road', 'rd', 'street', 'str', 'lane', 'ln', 'avenue', 'ave', 'av'])
const ROAD_BEFORE = new Set(['rue', 'route', 'rte', 'chemin', 'impasse', 'allee', 'boulevard', 'bd', 'avenue', 'ave', 'av'])
const ARTICLES = new Set(['de', 'des', 'du', 'd', 'la', 'le', 'les', 'l'])

/** `needle` appears in `haystack` as a place, not as a street name. */
function namesPlace(haystack: string, needle: string): boolean {
  if (!needle) return false
  const hay = haystack.split(' ')
  const ned = needle.split(' ')
  for (let i = 0; i + ned.length <= hay.length; i++) {
    if (hay.slice(i, i + ned.length).join(' ') !== needle) continue
    const after = hay[i + ned.length]
    let b = i - 1
    while (b >= 0 && ARTICLES.has(hay[b])) b--
    if ((after && ROAD_AFTER.has(after)) || (b >= 0 && ROAD_BEFORE.has(hay[b]))) continue
    return true
  }
  return false
}

/** The customer wrote this locality itself: its full name, its shorthand, or (initials rows like GRNW / GRSE) its initials. */
export function writtenInFull(texts: readonly string[], locality: string, { genericShorthand = true }: { genericShorthand?: boolean } = {}): boolean {
  const name = normaliseLocality(locality)
  if (!name) return false
  const shorts = Object.entries(LOCALITY_SHORTHAND).filter(([s, full]) => full === name && (genericShorthand || !GENERIC.has(s))).map(([s]) => s)
  return texts.some((t) => {
    const norm = normaliseLocality(t)
    // "Bassin" is also the last word of both Beau Bassin and Grand Bassin.
    // In particular, "route de Beau Bassin" names no destination at all.
    if (['bassin', 'beau bassin', 'grand bassin'].includes(name)) return normaliseLocality(localityEvidence(t)?.locality ?? '') === name
    if (localityConflict(t, name)) return false
    if (namesPlace(norm, name) || shorts.some((s) => namesPlace(norm, s))) return true
    if (/^[a-z]{3,5}$/.test(name)) {
      const initials = norm.split(' ').filter((w) => w.length === 1).join('')
      return initials.includes(name) || norm.replace(/ /g, '').includes(name)
    }
    return false
  })
}

// Words shared by many place names: they say nothing about which one.
const GENERIC = new Set(['pointe', 'riviere', 'river', 'grand', 'grande', 'petit', 'petite', 'mare', 'port', 'baie', 'bay', 'trou', 'plaine', 'plaines', 'mont', 'morne', 'camp', 'cite', 'village', 'route', 'road', 'belle', 'beau', 'bois', 'quatre', 'bornes', 'saint', 'sainte', 'nord', 'north', 'sud', 'south', 'ouest', 'west', 'est', 'east', 'haut', 'bas', 'fond', 'terre', 'ville', 'pont', 'morcellement', 'mall', 'hospital', 'college', 'school'])

function nearlySame(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 2) return false
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = up
    }
  }
  return prev[b.length] <= (b.length >= 8 ? 2 : 1)
}

/**
 * A distinctive word of the chosen name is in the customer's text, typos
 * allowed: "Pointe aux piment" / "Pimeny" / "canonniers" are the row the agent
 * chose, even though the bare "pointe" in them reads as Pointe aux Sables.
 */
function echoesChosen(texts: readonly string[], locality: string): boolean {
  const words = normaliseLocality(locality).split(' ').filter((w) => w.length >= 5 && !GENERIC.has(w))
  if (!words.length) return false
  const textWords = texts.flatMap((t) => normaliseLocality(t).split(' '))
  return words.some((w) => textWords.some((t) => t.length >= 4 && nearlySame(t, w)))
}

export function crossCheckLocality(input: {
  chosen: string | null | undefined
  rows: readonly CheckRow[]
  /** The customer's messages, oldest first. */
  customerTexts: readonly string[]
  aiRegion?: string | null
  lastDelivered?: { locality: string | null; when?: string | null } | null
}): LocalityCheck | null {
  const chosen = input.chosen?.trim()
  if (!chosen) return null
  const byName = new Map(input.rows.map((r) => [normaliseLocality(r.name), r]))
  const chosenRow = byName.get(normaliseLocality(chosen))
  const chosenDistrict = chosenRow?.district ?? null
  if (!chosenRow) return null
  const texts = input.customerTexts.map((t) => t?.trim()).filter((t): t is string => Boolean(t))
  // Check before the shared-word and "written in full" shortcuts. A specific
  // district is not evidence that two distinct catalogue rows are equivalent.
  // An unresolved question has no safe one-click answer to recommend.
  if (localityConflict(texts.join('\n'), chosen)) {
    for (let i = texts.length - 1; i >= 0; i--) {
      const evidence = localityEvidence(texts[i])
      if (!evidence && !matchAddress(texts[i], input.rows, (r) => r.name, { fuzzy: false })) continue
      if (!evidence?.locality || !localityConflict(texts[i], chosen)) break
      const target = byName.get(normaliseLocality(evidence.locality))
      if (!target) break
      const quote = texts[i].replace(/\s+/g, ' ').slice(0, 120)
      return {
        chosen: chosenRow.name, chosenDistrict, blocking: true, suggestion: target.name,
        conflicts: [{ source: 'customer', locality: target.name, district: target.district, quote }],
      }
    }
  }
  if (!chosenDistrict) return null
  if (writtenInFull(texts, chosen)) return null

  const other = (name: string | null | undefined) => {
    const row = name ? byName.get(normaliseLocality(name)) : undefined
    return row && row.district && row.district !== chosenDistrict ? row : null
  }
  const conflicts: LocalityConflict[] = []

  // Newest message naming a place decides what the customer said. When they
  // also wrote a word of the chosen name, only a TOWN of another district still
  // counts against it ("cite la CHAUX MAHEBOURG", "BASSIN Road QUATRE-BORNES").
  const echoed = echoesChosen(texts, chosen)
  for (let i = texts.length - 1; i >= 0; i--) {
    const hit = matchAddress(texts[i], input.rows, (r) => r.name, { fuzzy: false })
    if (!hit) continue
    const row = other(hit.row.name)
    // "pointe" alone is shorthand for Pointe aux Sables, but in "Pointe aux
    // piment" it is the start of the chosen name: the other place must be
    // written out (or by a non-generic shorthand such as "mhbg").
    const otherWritten = row ? writtenInFull([texts[i]], row.name, { genericShorthand: false }) : false
    if (row && otherWritten && (!echoed || CONTAINER_TOWNS.has(normaliseLocality(row.name)))) {
      conflicts.push({ source: 'customer', locality: row.name, district: row.district, quote: texts[i].replace(/\s+/g, ' ').slice(0, 120) })
    }
    break
  }
  const ai = other(input.aiRegion)
  if (ai) conflicts.push({ source: 'ai', locality: ai.name, district: ai.district })
  const past = other(input.lastDelivered?.locality)
  if (past) conflicts.push({ source: 'history', locality: past.name, district: past.district, when: input.lastDelivered?.when ?? null })

  if (!conflicts.length) return null
  const blocking = conflicts.some((c) => c.source === 'customer')
  const suggestion = (conflicts.find((c) => c.source === 'customer') ?? conflicts.find((c) => c.source === 'ai') ?? conflicts[0]).locality
  return { chosen: chosenRow!.name, chosenDistrict, conflicts, suggestion, blocking }
}
