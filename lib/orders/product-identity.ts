import type { SupabaseClient } from '@supabase/supabase-js'
import { listNamesFor } from '../list-labels'
import { productTextCandidates } from './order-lines'

type CatalogueRow = {
  id: string
  name: string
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

/** A single FK cannot describe a combined order. Never fuzzy-match a model,
 * choose arbitrarily between duplicates, or trust a client-supplied ID alone. */
export function exactProductId(text: string, catalogue: CatalogueRow[], selectedId?: unknown): string | null {
  if (!text || /[,;+]/.test(text)) return null
  for (const candidate of candidates(text.trim())) {
    const key = candidate.toLowerCase()
    const ids = catalogue.filter(p => p.name.toLowerCase() === key ||
      p.product_variants?.some(v => `${p.name} - ${v.attribute_value}`.toLowerCase() === key)).map(p => p.id)
    if (!ids.length) continue
    if (typeof selectedId === 'string' && ids.includes(selectedId)) return selectedId
    return ids.length === 1 ? ids[0] : null
  }
  return null
}

/** Resolve an entire basket in one catalogue lookup. Only the derived fields
 * are returned: the ordered text (including variants and offers) stays intact. */
export async function productFieldsForRows(db: Db, rows: Input[]) {
  const names = rows.map(row => row.products?.trim() || '')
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
  const loadCatalogue = async (): Promise<CatalogueRow[]> => {
    if (!lookup.size) return []
    const { data, error } = await db.from('products').select('id, name, product_variants(attribute_value)')
      .eq('is_active', true).in('name', [...lookup])
    return error ? [] : data ?? []
  }
  const [labels, data] = await Promise.all([
    listNamesFor(db, names).catch(() => new Map<string, string>()),
    loadCatalogue().catch(() => []),
  ])
  return names.map((name, i) => ({
    product_id: exactProductId(name, data, rows[i].productId),
    list_product: labels.get(name) ?? (name || null),
  }))
}

export async function productFieldsFor(db: Db, products: string | null | undefined) {
  return (await productFieldsForRows(db, [{ products }]))[0]
}
