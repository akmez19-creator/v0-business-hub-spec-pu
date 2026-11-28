import { wantsAnotherItem } from '@/lib/inbox/after-sales'
import { confirmationDayLabel } from '@/lib/inbox/assist-prompt'
import { fold } from '@/lib/inbox/confirmation-gate'

const ALREADY_ORDERED = /\b(?:already (?:ordered|placed (?:my |the |an )?order|bought|confirmed (?:my |the )?order)|(?:j'ai|j'avais) deja (?:commande|passe (?:ma |une |la )?commande|achete)|mo (?:(?:finn|fin|ti) komann|deza komann))\b/
const DETAILS_ON_FILE = /\b(?:already (?:gave|sent|shared|provided|have|got|received) (?:you |my |the |our |all |your |those )*(?:details|address|location|number|information|info)|(?:j'ai|vous avez) deja (?:donne|envoye|recu) (?:mes |mon |ma |les |le |l')?(?:coordonnees|adresse|numero|infos?|informations|details)|mo (?:finn|deza) (?:donn|avoy|gagn) (?:mo |ou |bann )*(?:detay|nimero|ladres|linfo))\b/
const CHANGE_REQUEST = /\b(?:make (?:it|that) \d+|change (?:it|my|the|to)|(?:move|reschedule|postpone) (?:it|my|the|to)|(?:instead|rather)\b.{0,30}\b(?:deliver|come|send|bring)|(?:deliver|come|send|bring)\b.{0,35}\b(?:instead|rather|not|at|to|on|before|after)|(?:please|pls|kindly) (?:deliver|come|call|leave)\b|(?:different|devenrent|deferment) colou?r|(?:livrez|livrer|livraison|livre)\b.{0,35}\b(?:plutot|au lieu|apres|avant)|(?:reporter|deplacer|changer) (?:la|ma|le|mon)|sanz\w* (?:mo|sa|li)|livr\w*\b.{0,35}\b(?:olie|av(a|an)n|apre))\b/
const OPTION_QUESTION = /\b(?:which|what) (?:colou?r|size|option)|\b(?:quelle? (?:couleur|taille|option)|ki (?:kouler|tay))\b/
const OPTION_ANSWER = /\b(?:black|white|blue|grey|gray|red|green|pink|purple|beige|brown|yellow|orange|silver|gold|noire?|blanc\w*|bleue?|rouge|verte?|rose|grise?|violet|mauve|jaune|marron|small|medium|large|xl|xxl)\b/

export function mentionsExistingBooking(text: string): boolean {
  return ALREADY_ORDERED.test(fold(text))
}

export function saysDetailsAlreadyShared(text: string): boolean {
  return DETAILS_ON_FILE.test(fold(text))
}

export function requestsExistingOrderChange(text: string, previousReply: string): boolean {
  const current = fold(text)
  if (CHANGE_REQUEST.test(current)) return true
  return OPTION_QUESTION.test(fold(previousReply)) && OPTION_ANSWER.test(current) && !current.includes('?')
}
import { amendableOrders, type RideCandidate } from '@/lib/inbox/ride-with'

export type OpenOrderLine = RideCandidate & {
  id?: string | null
  products: string | null
  qty: number | null
}

/**
 * The live open order the customer's latest message changes IN PLACE.
 *
 * Mamzelle Da, 11 Oct: Sun Protection Sleeve x1 already on an open order for
 * Tue 13 Oct (notes "Colour: Black"), then "3 devenrent colour plz". Product,
 * number and place were all known, so the draft was the full Order
 * Confirmation again and the button read "Create order & send" - a second
 * order for the same set. A colour, a day or an address for a product that is
 * already ordered belongs on that order's row: the reply is a short
 * acknowledgement that states the change (the panel and the agent write what
 * the message states to the open order) and never a new confirmation.
 *
 * Kept as they were: another unit or another product ("will need one floor
 * cleaner too") = the addition flow; a new quantity ("make it 3") = the
 * confirmation the panel turns into a quantity amendment; two open rows of the
 * same product = the team's call.
 */
export function openOrderChangedInPlace<T extends OpenOrderLine>(input: {
  openOrders: readonly T[]
  /** YYYY-MM-DD in Mauritius. */
  today: string
  productId: string
  qty: number
  /** Everything the customer said since our last reply. */
  customerNow: string
  /** Catalogue id for the product text an order row carries (exact alias before fuzzy). */
  productIdOf: (products: string | null) => string | null
}): T | null {
  if (wantsAnotherItem(input.customerNow)) return null
  const same = amendableOrders(input.openOrders, input.today).filter((o) => input.productIdOf(o.products) === input.productId)
  if (same.length !== 1) return null
  const [target] = same
  if (target.qty != null && target.qty > 0 && target.qty !== input.qty) return null
  return target
}

/**
 * What goes out when the model wrote only the template: the change as the
 * model noted it and the order as it stands. No "confirm", no "Rs" and no
 * delivery promise, so isOrderConfirmationMessage stays false and the send
 * cannot create an order.
 */
export function openOrderChangeReply(input: { productName: string; qty: number; setSize: number | null; deliveryDate: string | null; notes: string | null | undefined }): string {
  const item = `${input.qty} x ${input.productName}${input.setSize ? ` - Set of ${input.setSize}` : ''}`
  const when = input.deliveryDate ? ` for ${confirmationDayLabel(input.deliveryDate)}` : ''
  const noted = input.notes?.trim()
  return noted
    ? `Noted - ${noted}. Your order of ${item} stays${when}; nothing else changes.`
    : `Noted. Your order of ${item} stays${when} - tell us exactly what you would like changed and we will note it.`
}
