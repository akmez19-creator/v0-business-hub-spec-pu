import { cmsQuote } from '@/lib/cms/quote'
import { deliveryDayLabel, MAX_QUICK_ORDER_QTY, priceFor, setSize, type QuickOrderProduct } from '@/lib/orders/quick-order'
import { fold, missingFactsQuestion, type MissingFact, type Turn } from './confirmation-gate'
import { setsCounted } from './thread-subject'
import { namedSetChoice, namedSetQuestion, namedSetSize } from './named-set'

type Input = {
  turns: readonly Turn[]
  product: QuickOrderProduct | null
  verified: boolean
  competingProduct: () => boolean
  needsInvitation: boolean
  orderQty?: number
  phone: string | null
  locality: string | null
  day: string | undefined
  french: boolean
}
type FollowUp = { qty: number; reply: string; missing: MissingFact[] } | { review: string }

const count = /^(?:(?:yes|oui|ok|okay)[, ]+)?(?:(?:i need|i want|i would like|je voudrais|je veux) )?(\d{1,2}|[a-z]+)\s*(?:x\s*)?sets?\b(?: (?:of|de) (\d{1,2}|[a-z]+))?(?: (?:please|pls|svp))?$/
const mixed = /\b(?:2|two|deux) (?:different |distinct )?(?:products|items|produits)\b/
const detailQuestion = /\b(?:which (?:town|village|area)|where.*deliver|contact number|delivery locality|quelle localite|numero de contact)\b/
const units = /^(?:(?:yes|oui|ok|okay)[, ]+)?(?:(?:i need|i want|i would like|i'd like|can i have|can i get|je voudrais|je veux) )?([1-9]\d{0,2}|two|three|four|five|six|seven|eight|nine|ten|deux|trois|quatre|cinq)(?: (pcs|pieces?|packs?|units?))?(?:,? (?:please|pls|svp))?\??$/
const asksCost = /[!,.? ]+(?:how much(?: will (?:it|they) cost)?|what(?:'s| is) the (?:price|cost)|price please)\??$/
const ambiguousPack = /\b(?:b1g1|buy (?:one|1) get (?:one|1)|set of|pack of|lot de|packs?|pairs?)\b/i
const clean = (text: string) => fold(text).replace(/×/g, 'x').replace(/[.! ]+$/, '')

// Normalise a few complete count requests. Only the exact catalogue name
// may be removed. "Two fans and a hat" must never become plain "two".
function countRequest(text: string, product: QuickOrderProduct | null) {
  let value = text.replace(asksCost, '').replace(/^(need|want) /, 'i $1 ')
  const name = product && clean(product.name)
  if (name && value.endsWith(' ' + name)) {
    const prefix = value.slice(0, -name.length - 1)
    if (units.test(prefix)) value = prefix
  }
  return value
}

/** A quantity check is not consent to book. Only the latest explicit customer
 * count in this enquiry can replace a one-item invitation. A phone or town
 * sent separately belongs to that answer, never a new quantity. */
export function setFollowUp(input: Input): FollowUp | null {
  const { turns, product, phone, locality, day, french } = input
  const last = turns.findLastIndex(t => t.from === 'business')
  const previous = last < 0 ? '' : fold(turns[last].text)
  const detail = (t: string) => Boolean((locality && t === clean(locality)) ||
    (phone && /^\+?[\d .-]+$/.test(t) && t.replace(/\D/g, '').replace(/^230(?=\d{8}$)/, '') === phone))
  let answers = turns.slice(last + 1).map(t => clean(t.text))
  // The address may arrive after our separate question. Walk back only
  // across that question and only for an exact contact or locality answer.
  if (input.needsInvitation && answers.length && answers.every(detail) && detailQuestion.test(previous)) {
    const before = turns.slice(0, last)
    answers = [...before.slice(before.findLastIndex(t => t.from === 'business') + 1).map(t => clean(t.text)), ...answers]
  }
  const text = answers.join(' ')
  const distinct = { review: 'Check each product and its quantity before quoting the total.' }
  if (mixed.test(text)) return distinct
  const namedSize = namedSetSize(product)
  let choice: number | null = null
  if (namedSize) {
    const check = { review: 'Check the number of pieces and paid sets before confirming.' }
    const inbound = turns.slice(last + 1)
    const question = inbound.map(t => namedSetQuestion(product, t.text, french)).find(Boolean)
    if (question) {
      if (!input.verified || input.competingProduct() || !product || product.sold_out ||
          answers.filter(t => !detail(t)).length !== 1 || previous === fold(question) || 'error' in cmsQuote(product, 1)) return check
      return { qty: 1, missing: [], reply: question }
    }
    const replies = inbound.filter(t => !detail(clean(t.text)))
    choice = namedSetChoice(namedSize, turns[last]?.text ?? '', replies.length === 1 ? replies[0].text : '')
    if (choice === 0) return check
    if (choice) answers = [choice + ' sets']
  }
  const counts = answers.map(t => countRequest(t, product))
  const index = counts.findLastIndex(t => setsCounted(t) !== null || units.test(t))
  if (index < 0 && !/\b(?:and|also|et|plus)\b|\+/.test(text) && answers.length <= 1) return null
  if (input.competingProduct() || (index >= 0 && turns.some(t => t.from === 'customer' && mixed.test(fold(t.text))))) return distinct
  if (index < 0) return null
  const latest = counts[index]
  const askingCost = asksCost.test(answers[index])
  const sets = setsCounted(latest)
  const plain = units.exec(latest)
  const paid = sets ?? (plain && (Number(plain[1]) || setsCounted(plain[1] + ' sets')))
  if (paid === 1 && !choice && !(namedSize && sets && input.orderQty !== 1)) return null
  if (product?.is_b1g1) {
    return { review: 'Check total pieces including free items before quoting a paid quantity.' }
  }
  const unsure = { review: 'Check the quantity, pack size and catalogue price before replying.' }
  if (!paid || paid > MAX_QUICK_ORDER_QTY || !product || !input.verified || product.sold_out ||
      product.has_variants || product.variants?.length || !answers.slice(index + 1).every(detail)) return unsure
  const size = setSize(product)
  const qty = paid * (size || 1)
  if (qty > MAX_QUICK_ORDER_QTY) return unsure
  if (sets) {
    const parsed = count.exec(latest)
    if (!parsed || (!namedSize && (size <= 1 || Object.keys(product.bundle_prices ?? {}).length !== 1)) ||
        (parsed[2] && setsCounted(parsed[2] + ' sets') !== (namedSize || size))) return unsure
  } else {
    // A bare "2" must not price two paid packs or answer a question about
    // timing, an address, a choice of variants or another kind of number.
    if (size || !plain || plain[2]?.startsWith('pack') || ambiguousPack.test(product.name) ||
        (previous && !/\b(?:rs|mur|how many|quantity|combien|order|commander)\b/.test(previous))) return unsure
  }
  const checkingCount = /\bsets?\b/.test(previous) && /\b(?:correct|just to check|right|c'est bien)\b/.test(previous)
  // Ordinary complete, matching orders still go through the existing gate.
  if (!choice && latest === answers[index] && !input.needsInvitation && !checkingCount && (input.orderQty == null || input.orderQty === qty)) return null

  // The catalogue validates the tier sizes and prices. Sales and its
  // last-moment offer check both use pieces, even when invoicing paid sets.
  const checked = cmsQuote(product, paid)
  if ('error' in checked || Math.round(priceFor(product, qty) * 100) !== Math.round(checked.amount * 100)) return unsure
  const price = 'Rs ' + checked.amount.toLocaleString('en-GB', { maximumFractionDigits: 2 })
  const line = sets && namedSize
    ? `${sets} × ${product.name} (${sets * namedSize} ${french ? 'pièces' : 'pieces'})`
    : sets
    ? product.name + (french ? ` • ${sets} lots de ${size} (${qty} pièces)` : ` • ${sets} sets of ${size} (${qty} pieces)`)
    : `${qty} × ${product.name}`
  const quote = line + (french ? ` pour ${price} au total.` : ` for ${price} in total.`)
  if (askingCost) return { qty, missing: [], reply: quote }
  const missing: MissingFact[] = []
  if (!phone) missing.push('phone')
  if (!locality) missing.push('locality')
  if (missing.length) return { qty, missing, reply: quote + ' ' + missingFactsQuestion(missing, '', french ? 'French' : 'English') }
  if (!day) return { review: 'Check the next delivery day before proposing it.' }
  const ask = french
    ? `Souhaitez-vous commander ces ${sets ? 'lots' : 'articles'} pour une livraison à ${locality} le ${deliveryDayLabel(day, 'fr-FR')} ?`
    : `Would you like to order ${sets ? 'these sets' : 'these'} for delivery to ${locality} on ${deliveryDayLabel(day)}?`
  return { qty, missing, reply: quote + ' ' + ask }
}
