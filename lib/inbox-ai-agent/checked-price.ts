import { MAX_QUICK_ORDER_QTY, priceFor, setSize } from '@/lib/orders/quick-order'
import type { LinkedItem } from './held-review-store'

// For a price question only. A human's previous quote is context, never
// evidence of a current price. Don't infer a promotion from the ad alone.
export function checkedPrice(item: LinkedItem, currentAd?: string | null) {
  if (item.has_variants || item.sold_out || Number(item.promo_price ?? 0) !== 0 ||
      !/^[a-z0-9][a-z0-9 '/().&+-]{1,65}$/i.test(item.name) ||
      /\b(?:bundle|pack|free|b\d|rs|mur|offer|pcs|pair|x\s*\d)\w*\b/i.test(item.name)) return null
  const tiers = Object.keys(item.bundle_prices ?? {})
  const pack = setSize(item)
  const bonus = !!item.is_b1g1
  if (tiers.length && (bonus || Number(item.price) !== 0 || tiers.length !== 1 ||
      tiers[0] !== String(pack) || pack < 2 || pack > MAX_QUICK_ORDER_QTY)) return null
  if (!tiers.length && !bonus && /\bset\w*\b/i.test(item.name)) return null
  if (/\b(?:set of \d+|sets)\b/i.test(item.name)) return null

  const terms = bonus ? 'B1G1' : pack ? 'Set of ' + pack : ''
  const normal = (value: string) => value.toLowerCase().replace(/[\s–—-]+/g, ' ').trim()
  const matches = (value: string) => {
    const name = value.replace(/^(?:mbm|dbm)\s*[-–—]\s*/i, '').replace(/\s+[-–—]\s*\d+$/, '')
    return normal(name) === normal(item.name + ' ' + terms)
  }
  if (terms) {
    // Both the saved ad label and the catalogue must support the same offer.
    // Some channels only expose the name of the product in the click.
    if (!item.ad_name || !matches(item.ad_name) ||
        (currentAd && normal(currentAd) !== normal(item.name) && !matches(currentAd))) return null
  } else if ([item.ad_name, currentAd].some(name => /\b(?:b\d+g\d+|free|set of|pack of|bundle|buy|rs|mur|pcs)\b/i.test(name ?? ''))) return null
  const qty = pack || 1
  const amount = priceFor(item, qty)
  if (!Number.isSafeInteger(amount) || amount <= 0 ||
      amount !== Number(pack ? item.bundle_prices?.[pack] : item.price)) return null
  const label = item.name + (bonus ? ' (Buy 1 Get 1 Free)' : pack ? ' (' + terms + ')' : '')
  return { qty, amount, reply: label + ' — Rs ' + amount.toLocaleString('en-GB') + '.' }
}

// Only used for a single, newly referred private enquiry. The reservation
// rechecks the ad name, unit price AND every bundle price in the same write.
// A discount for buying more is distinct from a set with no single price.
export function openingAdQuote(item: LinkedItem, currentAd?: string | null) {
  if (item.is_b1g1 || setSize(item)) return checkedPrice(item, currentAd)
  const label = (name: string) => name.trim().toLowerCase().replace(/[\s–—-]+/g, ' ')
  const matches = (name: string) => label(name.replace(/^(?:mbm|dbm)\s*[-–—]\s*/i, '')
    .replace(/\s+[-–—]\s*\d+$/, '')) === label(item.name)
  if (!item.ad_name || !matches(item.ad_name) || (currentAd && !matches(currentAd))) return null
  const tiers = Object.keys(item.bundle_prices ?? {})
  if (!tiers.length) return checkedPrice(item, currentAd)
  if (tiers.length !== 1 || !/^[2-9]$/.test(tiers[0])) return null
  const unit = checkedPrice({...item, bundle_prices:null}, currentAd)
  const n = Number(tiers[0])
  const total = priceFor(item, n)
  if (!unit || !Number.isSafeInteger(total) || total <= unit.amount || total >= n * unit.amount ||
      total !== Number(item.bundle_prices?.[tiers[0]]) || priceFor(item, 1) !== unit.amount) return null
  return {...unit, reply:item.name + ' — Rs ' + unit.amount.toLocaleString('en-GB') +
    ' for one or Rs ' + total.toLocaleString('en-GB') + ' for ' + n + '.'}
}
