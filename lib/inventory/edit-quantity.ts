export type InventoryStock = { quantity: number | null; last_counted_at?: string | null }
type QuantityPatch = { quantity?: number }

export const stockConflict = 'Stock changed or this item is no longer available. Refresh Inventory and check the latest count before retrying.'

/** An empty field is not a request to zero stock. Zero must be entered explicitly. */
export function quantityPatch(previous: number | null, input: string | number | null | undefined): QuantityPatch {
  const text = String(input ?? '').trim()
  if (!text || (previous != null && text === String(previous))) return {}
  const quantity = Number(text)
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(quantity) || quantity > 2_147_483_647) {
    throw new Error('Enter a whole stock quantity of zero or more, or leave it blank to keep the current quantity.')
  }
  return quantity === previous ? {} : { quantity }
}

/**
 * Use one conditional UPDATE. A count approval can change only the timestamp,
 * even when the newly approved figure is identical to what the user opened.
 * PostgREST requires IS NULL for existing null fields.
 */
export function protectQuantity<Q extends {
  is(column: string, value: null): Q
  eq(column: string, value: number | string): Q
}>(query: Q, before: InventoryStock, patch: QuantityPatch, target: 'product' | 'variant' = 'product'): Q {
  if (patch.quantity === undefined) return query
  const checked = before.quantity == null
    ? query.is('quantity', null)
    : query.eq('quantity', before.quantity)
  if (target === 'variant') return checked
  return before.last_counted_at == null
    ? checked.is('last_counted_at', null)
    : checked.eq('last_counted_at', before.last_counted_at)
}

/** Existing counted products must be reviewed individually, even after a manual override. */
export function importQuantity(before: InventoryStock, input: number | undefined, allowExisting: boolean): { patch: QuantityPatch; skipped: boolean } {
  const patch = quantityPatch(before.quantity, input)
  const skipped = patch.quantity !== undefined && (!allowExisting || before.last_counted_at != null)
  return { patch: skipped ? {} : patch, skipped }
}

export function variantKey(attribute: string, value: string): string {
  return JSON.stringify([attribute, value].map(part => part.trim().toLowerCase().replace(/\s+/g, ' ')))
}

export function parseVariantLabel(label: string) {
  const separator = label.indexOf(':')
  const attribute_name = label.slice(0, separator).trim()
  const attribute_value = label.slice(separator + 1).trim()
  if (separator < 1 || !attribute_name || !attribute_value) throw new Error('Use a variant such as “Size: Large” on every variant row.')
  return { attribute_name, attribute_value, key: variantKey(attribute_name, attribute_value) }
}

/** Existing records get only the fields supplied, especially for stock-only workbooks. */
export function importProductFields(
  row: { category?: string; price?: number; is_b1g1?: string | boolean; image_url?: string; remarks?: string },
  bundlePrices: Record<string, number>, isB1g1: boolean, enableVariants: boolean,
) {
  return {
    ...(row.category ? { category: row.category } : {}),
    ...(row.price != null ? { price: row.price } : {}),
    ...(Object.keys(bundlePrices).length ? { bundle_prices: bundlePrices } : {}),
    ...(row.is_b1g1 != null ? { is_b1g1: isB1g1 } : {}),
    ...(row.image_url ? { image_url: row.image_url } : {}),
    ...(row.remarks ? { remarks: row.remarks } : {}),
    ...(enableVariants ? { has_variants: true } : {}),
  }
}
