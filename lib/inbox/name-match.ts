/**
 * Free-text -> catalogue row matching for the inbox draft route.
 *
 * Products keep a strict matcher because a near-miss there is money; localities
 * have their own typo-tolerant one (lib/inbox/locality-match).
 */

/** Strip accents, punctuation and spacing so "Riviere-du-Rempart" matches "riviere du rempart". */
export function normalise(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Resolve a free-text guess to a real catalogue entry.
 *
 * Returns null rather than a wrong-but-close answer: an unmatched field shows
 * as empty in the form, which the agent notices, whereas a confidently wrong
 * locality silently routes the parcel to the wrong contractor.
 */
export function matchName<T>(guess: string | null | undefined, rows: T[], nameOf: (r: T) => string): T | null {
  if (!guess?.trim()) return null
  const g = normalise(guess)
  if (!g) return null

  const scored = rows.map((r) => ({ row: r, n: normalise(nameOf(r)) }))
  const exact = scored.find((s) => s.n === g)
  if (exact) return exact.row

  const prefix = scored.filter((s) => s.n.startsWith(g) || g.startsWith(s.n))
  if (prefix.length === 1) return prefix[0].row

  const contains = scored.filter((s) => s.n.includes(g) || g.includes(s.n))
  if (contains.length === 1) return contains[0].row

  // Word boundaries are the last thing to trust: the ad said "Fit Pro
  // Smartwatch", the catalogue row is "Fitpro Smart Watch" (21 Oct), and every
  // tier above saw two different names. Compare with the spaces removed too.
  const gc = compact(g)
  const compacted = scored.map((s) => ({ row: s.row, c: compact(s.n) })).filter((s) => s.c.length >= 6)
  const compactExact = compacted.find((s) => s.c === gc)
  if (compactExact) return compactExact.row
  const compactContains = compacted.filter((s) => s.c.includes(gc) || gc.includes(s.c))
  if (compactContains.length === 1 && gc.length >= 6) return compactContains[0].row

  // Ambiguous or unknown - let the agent choose.
  return null
}

function compact(normalised: string): string {
  return normalised.replace(/ /g, '')
}

/** The row whose name IS the guess (after normalising), or null - no fuzziness. */
export function exactName<T>(guess: string | null | undefined, rows: T[], nameOf: (r: T) => string): T | null {
  if (!guess?.trim()) return null
  const g = normalise(guess)
  return g ? rows.find((r) => normalise(nameOf(r)) === g) ?? null : null
}

export type NamedProduct = { name: string; aliases?: string[] }

/**
 * The catalogue row a free-text name means: an EXACT name or alias first, then
 * the near-miss name matcher, then the same over every alias, so "Arm Sleeves"
 * lands on the Sun Protection Sleeve instead of leaving the product empty
 * (#117). Exact-alias before fuzzy-name matters: "W23 Car Phone Holder" is the
 * exact alias of the Sendem Car Phone Holder (Rs 475), but the fuzzy pass found
 * "Car Phone Holder" INSIDE it - a Rs 0 twin - and that is what Adav Ramloul's
 * draft confirmed (9 Oct).
 */
/** "500G Waterproof Sealer - B1G1", "Bath Mat (Buy 1 Get 1 Free)": the offer tag ads and hints carry, not part of the name. */
const OFFER_SUFFIX = /\s*(?:[-–(]\s*)?(?:b1g1|buy 1 get 1(?: free)?|1\s*\+\s*1(?: free)?)\s*\)?\s*$/i

export function matchProductName<T extends NamedProduct>(guess: string | null | undefined, catalogue: T[]): T | null {
  const aliasIndex = catalogue.flatMap((p) => (p.aliases ?? []).map((alias) => ({ alias, p })))
  const lookup = (name: string | null | undefined) => (
    exactName(name, catalogue, (p) => p.name) ??
    exactName(name, aliasIndex, (a) => a.alias)?.p ??
    matchName(name, catalogue, (p) => p.name) ??
    matchName(name, aliasIndex, (a) => a.alias)?.p ??
    null
  )
  const direct = lookup(guess)
  if (direct || !guess) return direct
  const plain = guess.replace(OFFER_SUFFIX, '').trim()
  return plain && plain !== guess ? lookup(plain) : null
}
