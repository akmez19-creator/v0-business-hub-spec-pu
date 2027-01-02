import { fold } from './confirmation-gate'

// Evidence for review only. Never turn a piece count in a reply into paid
// units, a new order or an amendment (notably for sets and buy-one-get-one).
const CHANGE = '(?:chang(?:e|ed)|updat(?:e|ed)|amend(?:ed)?|adjust(?:ed)?|reduc(?:e|ed)|increas(?:e|ed))'
const ORDER = '(?:(?:your|the|this) )?(?:(?:existing |current )?order(?: quantity)?|quantity|qty)'
const DIRECT = `(?:we|i)(?:'ll|'ve| will| have| are going to| am going to) ${CHANGE}`
const CHANGE_IT = new RegExp(`\\b${DIRECT} it\\b`)
const PROMISE = new RegExp(
  `\\b(?:${DIRECT} ${ORDER}|` +
  `${ORDER} (?:has been |will be |was |is )?(?:changed|updated|amended|adjusted|reduced|increased)|` +
  '(?:nous (?:avons|allons)|on (?:a|va)) (?:modifie|change|reduit|modifier|changer|reduire) (?:votre commande|la quantite)|' +
  '(?:nou|mo) (?:pou|finn|inn) (?:sanz|chanj|update) (?:ou komann|ou commande|kantite))\\b',
)
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const COUNT = new RegExp(`^(\\d{1,3}|${NUMBERS.join('|')})(?=\\b|x\\b)`)
// The next number might be a date, delivery slot, address, bundle or model.
const WHEN = /^(?:[/:.+-]\d|\s*(?:am|pm|h\d*|o'clock|days?|hours?|jan\w*|feb\w*|mar(?:ch)?|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*)\b)/
const ADDRESS = /\b(?:lane|street|road|avenue|rd|st|rue|route)\b/
const OFFER_OR_LIST = /^[- ]?in[- ]1\b|^ (?:get|free|for rs|of the|of our)\b|(?:\b(?:or|and|plus) |\+ *|, )\d{1,3}\b/

type QuantityClaim = { count: number; paidOffers: boolean }

function countAtStart(text: string): QuantityClaim | null {
  const token = COUNT.exec(text)?.[1]
  if (!token) return null
  const rest = text.slice(token.length)
  if (WHEN.test(rest) || ADDRESS.test(rest) || OFFER_OR_LIST.test(rest)) return null
  const count = Number(token) || NUMBERS.indexOf(token)
  // A promised paid offer is measured against the paid line alone, even
  // when the same sentence also explains how many free pieces it includes.
  const paidOffers = /^ (?:paid )?offers?\b/.test(rest)
  return count > 0 ? { count, paidOffers } : null
}

export function orderQuantityClaim(text: string | null | undefined): QuantityClaim | null {
  if (!text) return null
  const lines = text.split(/(?<=[.!?])\s+|\n+/).map(fold)
  for (const [i, line] of lines.entries()) {
    if (line.endsWith('?') || /\b(?:if|si|whether)\b|^(?:would|could|can|should|please|do you|did you)\b/.test(line)) continue
    const named = PROMISE.exec(line)
    const promise = named ?? CHANGE_IT.exec(line)
    if (!promise) continue
    const after = line.slice(promise.index + promise[0].length)
    const target = /^ (?:from \d{1,3} )?(?:to|for|a|pou) (?:just |only )?(.+)$/.exec(after)
    if (target) {
      const claim = countAtStart(target[1])
      if (claim && (named || claim.paidOffers)) return claim
    }
    // "Change it" on its own could refer to the date, location or model.
    if (!named) continue
    // “Noted, 6 Hair Towels all in Nude Pink. We'll update your order.”
    // Exclude promises that specify a different change, e.g. a delivery day.
    if (/^(?: (?:accordingly|as requested))?(?:[.!]*$| and |, )/.test(after)) {
      const previous = lines[i - 1] ?? ''
      const noted = /^(?:noted|okay|ok|bien note)[,: -]+(.+)$/.exec(previous)
      if (noted && !previous.endsWith('?')) return countAtStart(noted[1])
    }
  }
  return null
}

/** The AI sender only needs the count for its existing pre-send hold. */
export function claimedOrderQuantity(text: string | null | undefined): number | null {
  return orderQuantityClaim(text)?.count ?? null
}
