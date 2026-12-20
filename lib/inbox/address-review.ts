import type { CustomerLanguage } from './customer-language'
import { CONTAINER_TOWNS, LOCALITY_SHORTHAND, localityEvidence, matchAddress, normaliseLocality } from './locality-match'
import { writtenInFull } from './locality-crosscheck'
import type { LocalityResolution, LocalityRow } from './locality-resolve'

/** "verified" here means supported by this conversation, never a recorded phone call.
 * Persist catalogue labels and the reason, not a second copy of the transcript. */
export type AddressReview = {
  status: 'verified' | 'check' | 'unresolved'
  locality: string | null
  reason: string
  source?: 'customer' | 'specialist' | 'history' | 'pin' | 'open' | 'review'
  proposed?: string | null
  options?: string[]
}

export type AddressInput = {
  texts: readonly string[]
  rows: readonly LocalityRow[]
  proposed: string | null
  named: string | null
  resolved: LocalityResolution | null
  ambiguous?: { name: string; options: string[] } | null
  workingHours?: string | null
  record?: string | null
  temporary?: boolean
}

const norm = (s?: string | null) => normaliseLocality(s ?? '')
const distinct = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((s): s is string => Boolean(s)))]
const direction = /\b(?:deliver(?:y)? (?:it )?(?:at|to|in)|send (?:it )?to|livr(?:ez|er|aison) (?:a|au|chez)|livre (?:li )?(?:kot|dan)|change (?:it )?to|instead (?:of .+ )?to)\s+/
const negated = /\b(?:no|not|dont|don t|never|pas|pa|cannot|cant)\b(?: \w+){0,3} $/
const exact = (text: string, rows: readonly LocalityRow[]) =>
  matchAddress(text, rows, r => r.name, { fuzzy: false })?.row.name ?? null

const asked = /(?:which delivery area do you mean|which town or village should we deliver to|pour la livraison, .+ ou |dans quelle localité souhaitez-vous la livraison|pou livrezon, .+ ouswa |ki landrwa pou livre ou)/i
const coverage = /^(?:(?:hi|hello|bonjour|bonzour) )?(?:do you deliver|is delivery available|does delivery cover|vous livrez|livrez vous|eski (?:ou|zot) (?:livre|fer livrezon))\b/

/** Customer turns only. After a clarification, a definite answer replaces
 * earlier possibilities. Preserve the related question for 'Sud' / 'Moka'. */
export function addressConversation(turns: readonly { from: string; text: string }[], rows: readonly LocalityRow[]) {
  const index = turns.findLastIndex(t => t.from === 'business' && asked.test(t.text))
  const customer = (start: number) => turns.slice(start).filter(t => t.from === 'customer')
    .map(t => t.text.split(/(?<=\?)\s+/).filter(part => !coverage.test(norm(part))).join(' ')).filter(Boolean)
  const answers = index < 0 ? [] : customer(index + 1)
  const qualifier = index >= 0 && /bois ch[eé]ri/i.test(turns[index].text) &&
    answers.some(t => /^(moka|sud|south)( please| svp)?$/.test(norm(t)))
  return {
    alreadyAsked: index >= 0,
    texts: !qualifier && answers.some(t => exact(t, rows)) ? answers : customer(0),
  }
}

/** Ignore product choices ("blue or black"). A later, definite customer
 * answer supersedes an earlier list. A phone number or "yes" never does. */
function destinationChoice(texts: readonly string[], rows: readonly LocalityRow[]): string[] {
  for (const text of [...texts].reverse()) {
    const parts = text.split(/\b(?:or|ou(?: bien)?|ouswa|rather than|au lieu de)\b|\s+\/\s+/i)
    if (parts.length > 1) {
      const choices = distinct(parts.map(part => exact(part, rows)))
      if (choices.length > 1) return choices
    }
    if (exact(text, rows)) break
  }
  return []
}

/** A refusal to deliver stands on its own. Otherwise the negation must
 * introduce a place, not an unrelated colour, payment or timing preference. */
function declinesDestination(text: string, rows: readonly LocalityRow[]): boolean {
  const line = norm(text)
  if (/\b(?:(?:not|don t|dont|never) deliver|ne pas livrer|pa livre)\b(?! (?:before|after|until) (?:\d+|noon|midday)\b)/.test(line)) return true
  if (/\b(?:not|don t|dont|never|no) (?:delivery|send)(?: it)?(?:$| (?:to|at|in) )/.test(line)) return true
  if (/\bnot (?:at|to) (?:my |the )?(?:home|house|office|work|place|address)\b/.test(line)) return true
  const denial = /\b(?:not(?: (?:live|living|work|working|stay|staying|based|located))?(?: (?:at|in|to|from|near|for))?|pas(?: (?:a|au|dans|chez))?|pa (?:kot|dan)) /g
  for (const match of line.matchAll(denial)) {
    const rest = line.slice(match.index + match[0].length) + ' '
    const first = (place: string) => rest.startsWith(place + ' ')
    if (rows.some(r => first(norm(r.name))) || Object.keys(LOCALITY_SHORTHAND).some(first)) return true
  }
  return false
}

export function explicitDestination(texts: readonly string[], rows: readonly LocalityRow[]): string | null {
  for (const text of [...texts].reverse()) {
    const line = norm(text)
    const match = direction.exec(line)
    if (!match) {
      if (texts.length > 1 && exact(text, rows)) return null
      continue
    }
    if (coverage.test(line) || negated.test(line.slice(0, match.index))) return null
    const suffix = line.slice(match.index + match[0].length)
    return exact(suffix.split(/\b(?:but|after work|not|i live|i work|mais|mo reste|pas a|pa kot)\b/)[0], rows)
  }
  return null
}

export function reviewMatches(review: AddressReview | undefined, region: string): boolean {
  return !!review && (review.status === 'verified' || review.status === 'check') &&
    typeof review.locality === 'string' && !!norm(region) && norm(review.locality) === norm(region)
}

/** No network on a plain supported match. Only ask the independent address reader
 * to resolve an actual discrepancy or a sale inferred from an unrecognised spelling. */
export async function reviewAddress(input: AddressInput, consult: () => Promise<LocalityResolution>): Promise<AddressReview | null> {
  const { proposed, named, resolved, rows, texts } = input
  const text = texts.join('\n')
  const active = (s?: string | null) => s ? rows.find(r => norm(r.name) === norm(s))?.name ?? null : null
  const result = (locality: string, source: AddressReview['source'], reason: string, check = false): AddressReview =>
    ({ status: check ? 'check' : 'verified', locality, source, reason, proposed })
  const hold = (reason: string, options: string[] = []): AddressReview =>
    ({ status: 'unresolved', locality: null, source: 'review', reason, proposed, options: options.slice(0, 3) })
  const evidence = localityEvidence(text)
  const qualified = active(evidence?.locality)
  const directed = explicitDestination(texts, rows)
  const hours = active(input.workingHours)
  const known = resolved?.confidence === 'high' ? active(resolved.locality) : null
  const proposedWritten = proposed && writtenInFull(texts, proposed, { genericShorthand: false })
  const addressed = named && writtenInFull(texts, named, { genericShorthand: false })
  const options = distinct([named, proposed, known, qualified])
  const latestPlace = [...texts].reverse().find(t => exact(t, rows))
  if (!directed && latestPlace && declinesDestination(latestPlace, rows)) {
    return hold('Delivery to the named place may have been declined.')
  }
  if (hours && directed && hours !== directed) return hold('Daytime and delivery instructions differ.', [directed, hours])
  if (hours) return result(hours, 'customer', 'Daytime destination')
  const choices = destinationChoice(texts, rows)
  if (choices.length > 1) return hold('Two destinations are possible.', choices)
  if (directed) return result(directed, 'customer', 'Explicit delivery instruction')
  if (evidence && !qualified) return hold('Choose the exact delivery area.', evidence.options)
  if (input.ambiguous && !known) return hold('Several delivery areas share this name.', input.ambiguous.options)
  // Agreement between readers is insufficient when the text describes both
  // the home and workplace with no indication which should receive the parcel.
  const home = /\b(?:home|live|living|reside|reste|habite|lakaz|maison|res)\b/
  const work = /\b(?:work|working|office|workplace|bureau|travay|travail|travaille|biro)\b/
  if (home.test(norm(text)) && work.test(norm(text))) {
    const places = distinct(text.split(/[,;\n|]|\b(?:and|but|et|mais|mo|i|je|at work|at home|work|home|travay|lakaz)\b/i)
      .map(part => exact(part, rows)))
    if (places.length > 1) return hold('Choose home or work for this delivery.', places)
  }
  if (latestPlace && texts.length > 1 && /^(?:no |non |actually |sorry |plutot |instead |correction |i meant )/.test(norm(latestPlace))) {
    const corrected = exact(latestPlace, rows)
    if (corrected) return result(corrected, 'customer', 'Latest customer correction')
  }
  if (named && addressed && qualified && named !== qualified && CONTAINER_TOWNS.has(norm(qualified)) &&
      !CONTAINER_TOWNS.has(norm(named)) && (!proposedWritten || proposed === qualified || proposed === named)) {
    return result(named, 'customer', 'Specific locality within the named town')
  }
  // A specific suburb can accompany its larger town. Keep a genuine, explicitly
  // named suburb, but never let an unsupported guess beat a recognised alias.
  if (qualified && (!named || named === qualified)) {
    if (!proposedWritten || !proposed || proposed === qualified || norm(qualified).includes(norm(proposed))) {
      return result(qualified, 'customer', 'Recognised locality or local spelling')
    }
  }
  if (named && named === proposed && (!qualified || named === qualified || addressed)) {
    return result(named, 'customer', 'Customer text and selected area agree')
  }
  if (named && !proposed) return result(named, 'customer', 'Named by the customer')
  if (known && !named && (!proposed || proposed === known)) {
    return result(known, 'specialist', 'Address matched independently', !writtenInFull(texts, known))
  }
  if (input.temporary && !named && !known && !qualified && !proposedWritten) {
    return hold('The last delivery used a temporary or unverified address.')
  }
  const saved = active(input.record)
  if (!named && !resolved && !input.temporary && saved && (!proposed || proposed === saved) && !evidence) {
    return result(saved, 'history', 'Previous delivery location. Verify on the call.', true)
  }
  if (!named && !proposed && !resolved && !evidence) return null
  // Never let a model retry turn an already uncertain resolver result into a booking.
  if (resolved && !known && !named) {
    return hold('The address reader could not confirm a single area.', distinct([active(resolved.locality), ...resolved.alternatives.map(active)]))
  }
  if (proposed && proposedWritten && !named && !known && !evidence) {
    return result(proposed, 'customer', 'Customer supplied the locality or abbreviation')
  }
  if (named && !proposedWritten && addressed && !qualified) {
    return result(named, 'customer', 'Customer wording overrides an unsupported suggestion')
  }
  const second = resolved ?? await consult().catch(() => null)
  const choice = second?.confidence === 'high' ? active(second.locality) : null
  if (choice && options.includes(choice) && (!evidence || choice === qualified || choice === named && addressed)) {
    if (!named || named === choice || writtenInFull(texts, choice)) {
      return result(choice, 'specialist', 'Independent address check', !writtenInFull(texts, choice))
    }
  }
  return hold('The proposed area conflicts with the customer’s address. Verify before booking.', distinct([...options, choice]))
}

export function areaQuestion(options: readonly string[], language?: CustomerLanguage | null): string {
  const list = options.slice(0, 3)
  if (language === 'French') return list.length >= 2 ? 'Pour la livraison, ' + list.join(' ou ') + ' ?' : 'Dans quelle localité souhaitez-vous la livraison ?'
  if (language === 'Mauritian Kreol') return list.length >= 2 ? 'Pou livrezon, ' + list.join(' ouswa ') + ' ?' : 'Ki landrwa pou livre ou ?'
  return list.length >= 2 ? 'Which delivery area do you mean, ' + list.join(' or ') + '?' : 'Which town or village should we deliver to?'
}

export function includeDeliveryArea(reply: string, area: string, language?: CustomerLanguage | null): string {
  const label = language === 'French' ? 'Lieu de livraison' : language === 'Mauritian Kreol' ? 'Landrwa livrezon' : 'Delivery area'
  const withoutOldLabel = reply.replace(/^[ \t]*(?:📍\s*)?(?:delivery area|lieu de livraison|landrwa livrezon)\s*[:\-–].*$/gim, '').trim()
  return withoutOldLabel + '\n\n📍 ' + label + ': ' + area + '.'
}
