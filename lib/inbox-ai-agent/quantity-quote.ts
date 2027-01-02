import { orderInvitation } from '@/lib/inbox/confirmation-gate'
import { MAX_QUICK_ORDER_QTY, priceFor, setSize } from '@/lib/orders/quick-order'
import { openingAdQuote } from './checked-price'
import type { LinkedItem } from './held-review-store'

// Match the entire message. Never discard a second item, an address, a
// correction or an order change just to extract a count.
const price = /^(?:how much for|price for|what is the price for) (?:two|2)(?: (sets?|units?|pieces?|pcs))?(?: please)?$/
const request = /^((?:i )?(?:need|want(?: to buy)?) )?(?:two|2)(?: (sets?|units?|pieces?|pcs))?( please)?( how much(?: will it cost| does it cost| it costs?)?(?: and what about delivery)?)?$/

function validAmount(value: unknown) {
  return typeof value === 'number' ? Number.isSafeInteger(value) && value >= 0 :
    typeof value === 'string' && /^\d+(?:\.0+)?$/.test(value)
}

// Caller verifies the ad referral, history, audit and send window. This
// returns only a price. It never authorises an order or a delivery change.
export function quantityQuote(item: LinkedItem, currentAd: string | null | undefined, text: string, previous: string | null) {
  if (typeof text !== 'string' || text.length > 100 || /[^a-z2 .,?!]/i.test(text)) return null
  const line = text.toLowerCase().replace(/[.,?! ]+/g, ' ').trim()
  const question = price.exec(line)
  const wanted = request.exec(line)
  if (!question && !(wanted && (wanted[1] || wanted[3] || wanted[4]))) return null
  const unit = question?.[1] ?? wanted?.[2]

  if (!item.id || typeof item.name !== 'string' || !item.name.trim() || typeof item.ad_name !== 'string' || !item.ad_name.trim() ||
      (currentAd != null && (typeof currentAd !== 'string' || !currentAd.trim())) || !validAmount(item.price) ||
      (item.bundle_prices != null && (typeof item.bundle_prices !== 'object' || Array.isArray(item.bundle_prices) ||
        !Object.values(item.bundle_prices).every(validAmount)))) return null
  const single = openingAdQuote(item, currentAd)
  if (!single) return null
  const size = setSize(item)
  if (previous !== null && previous !== orderInvitation(item.name, single.amount, size, null, 'English', !!item.is_b1g1)) return null

  // Quick Order prices sets in physical units and B1G1 in paid offers.
  // "Two" alone could mean two sets, two offers, or two physical items.
  const asksSets = unit === 'set' || unit === 'sets'
  if (asksSets !== (size > 0)) return null
  if (item.is_b1g1 && unit !== 'pieces' && unit !== 'pcs') return null
  const qty = item.is_b1g1 ? 1 : 2 * (size || 1)
  if (qty > MAX_QUICK_ORDER_QTY) return null
  const amount = priceFor(item, qty)
  if (!Number.isSafeInteger(amount) || amount <= 0) return null
  const description = item.is_b1g1 ? '2 pieces (Buy 1 Get 1 Free)' :
    size ? `2 sets of ${size} (${qty} pieces total)` : '2 units'
  return { qty, amount, reply: `${item.name} — Rs ${amount.toLocaleString('en-GB')} for ${description}, including free home delivery.` }
}
