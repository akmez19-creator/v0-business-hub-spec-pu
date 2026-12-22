import { cmsQuote } from '../cms/quote'
import { MAX_QUICK_ORDER_QTY, setSize, type QuickOrderProduct } from './quick-order'

type Product = QuickOrderProduct & { promo_price?: number | string | null; product_variants?: { id: string }[] | null }

/** New sales only. Some callers submit pieces and others paid sets. For a
 * single fixed pack, both the quantity and the agreed total must support the
 * same number of whole sets. Never infer a customer's order from price alone.
 * Null preserves the existing handling of other offers and transaction types. */
export function creationSetQuantity(
  product: Product | undefined,
  line: { name: string; quantity: unknown; amount: number; salesType: string },
): { qty: number } | { error: string } | null {
  if (line.salesType !== 'sale' || !product || product.is_b1g1 || product.has_variants ||
      product.product_variants?.length || product.variants?.length || Number(product.promo_price) > 0 ||
      Number(product.price) !== 0 || Object.keys(product.bundle_prices ?? {}).length !== 1 ||
      /\bB1G1\b/i.test(line.name)) return null

  // The product ID has already been resolved against the exact catalogue.
  // Chrome may append its own pack label, including a repeated pack count.
  const size = setSize(product)
  if (size < 2) return null
  const quote = cmsQuote({ ...product, sold_out: false }, 1)
  if ('error' in quote) return quote
  const name = line.name.trim()
  const suffix = name.slice(product.name.trim().length)
  const label = suffix.match(/^\s*[-–]\s*(?:(\d+)\s*[x×]\s*)?Set\s+of\s+(\d+)$/i)
  const total = Math.round(line.amount * 100)
  const packs = total / Math.round(quote.amount * 100)
  const qty = typeof line.quantity === 'string' ? Number(line.quantity) : line.quantity
  if (Number.isSafeInteger(total) && Math.abs(line.amount - total / 100) < 0.000001 &&
      Number.isSafeInteger(packs) && packs > 0 && Number.isSafeInteger(qty) &&
      (qty === packs || qty === packs * size) &&
      (!suffix || (label && Number(label[2]) === size && (!label[1] || Number(label[1]) === packs)))) {
    return { qty: packs }
  }
  const guidance = size * 2 > MAX_QUICK_ORDER_QTY
    ? 'Ask Dispatch to verify the pack count and total before saving.'
    : `In Quick Order, enter ${size} pieces for one set or ${2 * size} for two and check the total before saving.`
  return { error: `${product.name} is sold in sets of ${size} at Rs ${quote.amount} per set. Confirm the number of sets with the customer. ${guidance}` }
}
