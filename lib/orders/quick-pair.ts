import { cmsQuote } from '../cms/quote'
import { orderProduct } from './duplicate-order'
import { setSize, type QuickOrderProduct } from './quick-order'

export type PairSelection = { productId: string; qty: number }
export type PairLine = PairSelection & { name: string; amount: number; offer: string }

// The server catalogue can include these additional checks even when the
// quick-order picker only has the product's variant flag.
type CatalogueProduct = QuickOrderProduct & {
  product_variants?: { id: string }[] | null
  promo_price?: number | string | null
}

export function pairUnitLabel(product: QuickOrderProduct): string {
  if (product.is_b1g1) return 'B1G1 packs'
  const size = setSize(product)
  return size > 1 ? `Sets of ${size}` : 'Units'
}

/** Both lines count paid units or paid sets. Only cmsQuote converts sets
 * into pieces for pricing. Keep the original count for each delivery row. */
export function quotePair(
  products: CatalogueProduct[], selections: PairSelection[],
): { lines: PairLine[]; total: number } | { error: string } {
  const invalidPair = { error: 'Choose two different catalogue products.' }
  if (!Array.isArray(selections) || selections.length !== 2) return invalidPair

  const lines: PairLine[] = []
  let cents = 0
  for (const selected of selections) {
    if (typeof selected?.productId !== 'string' || !selected.productId.trim()) return invalidPair
    const matches = products.filter(p => p.id === selected.productId)
    if (matches.length !== 1) return { error: 'Refresh the catalogue and select both products again.' }
    const product = matches[0]
    const key = orderProduct(product.name)
    if (!key || lines.some(line => line.productId === product.id || orderProduct(line.name) === key)) return invalidPair
    if (product.has_variants || product.variants?.length || product.product_variants?.length) {
      return { error: `Choose the variant for ${product.name} in a separate order.` }
    }
    if (Number(product.promo_price ?? 0) !== 0) {
      return { error: `Check the promotional price for ${product.name} in a separate order.` }
    }
    const tiers = Object.keys(product.bundle_prices ?? {}).length
    if ((Number(product.price) === 0 && tiers > 1) || (product.is_b1g1 && tiers)) {
      return { error: `Check the pack size and offer for ${product.name} in a separate order.` }
    }

    // The shared quote validates paid quantity, sale availability, pack
    // sizes and currency precision before calculating the best price.
    const quote = cmsQuote(product, selected.qty)
    if ('error' in quote) return quote
    const size = setSize(product)
    const offer = product.is_b1g1 ? 'b1g1' : size > 1 ? 'set:' + size : 'unit'
    lines.push({ productId: product.id, name: quote.label, qty: selected.qty, amount: quote.amount, offer })
    cents += Math.round(quote.amount * 100)
  }
  return { lines, total: cents / 100 }
}
