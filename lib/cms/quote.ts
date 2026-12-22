import { MAX_QUICK_ORDER_QTY, offerLabel, priceFor, setSize, setTextFor, type QuickOrderProduct } from '../orders/quick-order'
import { createPricingDraft, validateProductPricing } from '../products/pricing'

type CmsQuote = { amount: number; label: string; offer: string } | { error: string }

/** Preview only. The correction counts sellable units, while catalogue tiers count individual pieces. */
export function cmsQuote(product: QuickOrderProduct | undefined, qty: number): CmsQuote {
  if (!product?.id?.trim() || !product.name?.trim()) return { error: 'Choose a catalogue product.' }
  if (product.sold_out) return { error: 'This product is sold out. Check with Dispatch.' }
  if (!Number.isSafeInteger(qty) || qty < 1 || qty > MAX_QUICK_ORDER_QTY) {
    return { error: `Enter a whole quantity from 1 to ${MAX_QUICK_ORDER_QTY} in units or sets.` }
  }

  // Check tier sizes before calling the catalogue calculator, which allocates by pack size.
  const invalidPrice = { error: 'Check the selling price and pack sizes in the catalogue.' }
  if (!Number.isFinite(Number(product.price)) || Number(product.price) < 0) return invalidPrice
  const pricing = validateProductPricing(createPricingDraft({
    price: product.price,
    bundle_prices: product.bundle_prices ?? null,
    is_b1g1: product.is_b1g1 ?? null,
  }))
  if (!pricing.ok) return invalidPrice
  const item = { ...product, ...pricing.value }
  const pieces = qty * (setSize(item) || 1)
  const amount = Math.round(priceFor(item, pieces) * 100) / 100
  if (!Number.isFinite(amount) || amount <= 0) return invalidPrice

  const offer = [
    item.is_b1g1 ? setTextFor(item, pieces) : offerLabel(item, pieces),
    item.is_b1g1 && 'B1G1 · Check the linked free gift for each paid unit.',
    (item.has_variants || item.variants?.length) && 'Confirm the variant and its price with Dispatch.',
  ].filter(Boolean).join(' · ')
  return { amount, label: item.name.trim(), offer }
}
