import type { SupabaseClient } from '@supabase/supabase-js'
import { listNamesFor } from '../list-labels'
import { productTextCandidates } from './order-lines'

type CatalogueRow = {
  id: string
  name: string
  is_b1g1?: boolean | null
  product_variants?: { attribute_value: string }[] | null
}

type Input = { products?: string | null; productId?: unknown }
type Db = Pick<SupabaseClient, 'from'>

// The stored text can include both a genuine model and derived order markers.
// Try the unmodified name first, so a catalogue name ending in "Set of 3" wins.
function candidates(text: string) {
  const withoutCount = text.replace(/\s+[x×]\d+$/, '')
  return [...new Set([text, ...productTextCandidates(withoutCount)])]
}

function matchesName(p: CatalogueRow, key: string) {
  return p.name.toLowerCase() === key ||
    p.product_variants?.some(v => `${p.name} - ${v.attribute_value}`.toLowerCase() === key)
}

/** A single FK cannot describe a combined order. Never fuzzy-match a model,
 * choose arbitrarily between duplicates, or trust a client-supplied ID alone. */
export function exactProductId(text: string, catalogue: CatalogueRow[], selectedId?: unknown): string | null {
  if (!text || /[,;+]/.test(text)) return null
  for (const candidate of candidates(text.trim())) {
    const key = candidate.toLowerCase()
    const ids = catalogue.filter(p => matchesName(p, key)).map(p => p.id)
    if (!ids.length) continue
    if (typeof selectedId === 'string' && ids.includes(selectedId)) return selectedId
    return ids.length === 1 ? ids[0] : null
  }
  return null
}

async function loadCatalogue(db: Db, names: string[]): Promise<CatalogueRow[]> {
  const lookup = new Set<string>()
  for (const name of names) {
    if (!name || /[,;+]/.test(name)) continue
    for (const candidate of candidates(name)) {
      lookup.add(candidate)
      // Parent name is only a lookup hint. Verify the complete variant above.
      const split = candidate.lastIndexOf(' - ')
      if (split > 0) lookup.add(candidate.slice(0, split))
    }
  }
  // Linking is optional. A restricted/temporarily unavailable catalogue
  // must never block a booking or carry an old ID over to a replacement.
  if (!lookup.size) return []
  const { data, error } = await db.from('products').select('id, name, is_b1g1, product_variants(attribute_value)')
    .eq('is_active', true).in('name', [...lookup])
  return error ? [] : data ?? []
}

/** Older agent tabs send "Name xN" alongside qty. Only remove a matching
 * duplicate on a verified, single sale. A real model, set or free-item
 * description must survive. Keep the offer on the printed list. */
export async function agentSaleFields(
  db: Db, text: string, qty: number,
  before: { products: string | null; list_product: string | null },
) {
  const raw = text.trim()
  if (!raw || /[,;+]/.test(raw)) return { products: text, ...await productFieldsFor(db, text) }
  const count = raw.match(/\s+[x×]([1-9]\d*)$/)
  const base = count && qty > 1 && Number(count[1]) === qty ? raw.slice(0, count.index) : raw
  const names = [raw, base]
  // The exact SQL lookup is case-sensitive. Protect a catalogue X2 even
  // when the previous editor used lowercase x for a count.
  if (base !== raw) names.push(`${base} X${qty}`)
  const [catalogue, labels] = await Promise.all([
    loadCatalogue(db, names).catch(() => [] as CatalogueRow[]),
    listNamesFor(db, [raw, base]).catch(() => new Map<string, string>()),
  ])
  const product_id = exactProductId(raw, catalogue)
  const product = catalogue.find(p => p.id === product_id)
  const name = product && !matchesName(product, raw.toLowerCase()) && !/B1G1 FREE$/i.test(base)
    ? base : raw
  if (product?.is_b1g1 && !product.product_variants?.length && name === `${product.name} - B1G1` &&
      (before.products !== product.name || before.list_product === name)) {
    return { products: product.name, product_id, list_product: name }
  }
  return { products: name, product_id, list_product: labels.get(name) ?? name }
}

/** Resolve an entire basket in one catalogue lookup. Only the derived fields
 * are returned: the ordered text (including variants and offers) stays intact. */
export async function productFieldsForRows(db: Db, rows: Input[]) {
  const names = rows.map(row => row.products?.trim() || '')
  const [labels, data] = await Promise.all([
    listNamesFor(db, names).catch(() => new Map<string, string>()),
    loadCatalogue(db, names).catch(() => []),
  ])
  return names.map((name, i) => ({
    product_id: exactProductId(name, data, rows[i].productId),
    list_product: labels.get(name) ?? (name || null),
  }))
}

export async function productFieldsFor(db: Db, products: string | null | undefined) {
  return (await productFieldsForRows(db, [{ products }]))[0]
}
