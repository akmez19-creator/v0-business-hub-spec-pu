import { cmsQuote } from '../cms/quote'
import { exactProductId } from '../orders/product-identity'
import { MAX_QUICK_ORDER_QTY, setSize, type QuickOrderProduct } from '../orders/quick-order'
import { matchesProductLabel } from '../product-label'

type PackOrder = {
  qty?: number | null
  amount?: number | string | null
  sales_type?: string | null
  products?: string | null
  list_product?: string | null
  product_id?: string | null
  discounted?: boolean
}

type PackProduct = QuickOrderProduct & { promo_price?: number | string | null }

const money = (cents: number) => `Rs ${(cents / 100).toLocaleString('en-GB', {
  minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2,
})}`

/** A packing question only. Opening stock counts sellable sets, while the
 * catalogue's bundle key counts pieces. Only a single tier has one clear
 * interpretation. Other prices can be discounts or mixed packs. */
export function packReview(order: PackOrder, catalogue?: PackProduct | PackProduct[] | null): string | null {
  const qty = order.qty ?? 0
  if (order.sales_type !== 'sale' || order.discounted || !order.product_id ||
      !Number.isSafeInteger(qty) || qty < 1 || qty > MAX_QUICK_ORDER_QTY) return null
  const label = order.list_product?.trim()
  const name = order.products?.trim()
  const pack = label?.match(/\s+[-–]\s*set of ([1-9]\d*)$/i)
  if (!name || !pack || !matchesProductLabel(name, label) || /\bB1G1\b/i.test(name)) return null
  const item = Array.isArray(catalogue) ? catalogue.find(p => p.id === order.product_id) : catalogue
  if (!item || item.id !== order.product_id || !item.name?.trim() || exactProductId(name, [item]) !== item.id ||
      item.is_b1g1 || item.has_variants || item.variants?.length || Number(item.promo_price) > 0 ||
      Number(item.price) !== 0 || Object.keys(item.bundle_prices ?? {}).length !== 1) return null

  const size = setSize(item)
  if (size !== Number(pack[1])) return null
  // Reuse the same bounded set validation and quote as CMS. Availability
  // does not change the price interpretation of a previously booked order.
  const quote = cmsQuote({ ...item, sold_out: false }, 1)
  if ('error' in quote || !/^\d+(?:\.\d{1,2})?$/.test(String(order.amount ?? '').trim())) return null
  const entered = Math.round(Number(order.amount) * 100)
  const unit = Math.round(quote.amount * 100)
  const suggested = entered / unit
  if (!Number.isSafeInteger(suggested) || suggested < 1 || suggested > MAX_QUICK_ORDER_QTY || suggested === qty) return null

  const packs = (n: number) => `${n} ${n === 1 ? 'set' : 'sets'} of ${size} (${n * size} pieces)`
  return `The saved total of ${money(entered)} matches ${packs(suggested)}. The order lists ${packs(qty)}, normally ${money(qty * unit)}. Confirm the agreed quantity and price before packing.`
}
