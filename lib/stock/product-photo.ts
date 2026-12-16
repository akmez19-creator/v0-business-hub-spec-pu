import { productTextCandidates } from '../orders/order-lines'

type ProductPhoto = { id: string; name: string | null; image_url: string | null }

const key = (name?: string | null) => name?.trim().toLowerCase().replace(/\s+/g, ' ') ?? ''

/**
 * Older edits can leave a previous product's ID on a delivery. Only use it
 * within the ordered name. A name alone must point to one catalogue row.
 */
export function stockPhotoLookup(products: readonly ProductPhoto[]) {
  const byName = new Map<string, Map<string, string | null>>()
  for (const row of products) {
    const name = key(row.name)
    if (!name) continue
    const matches = byName.get(name) ?? new Map<string, string | null>()
    matches.set(row.id, row.image_url || null)
    byName.set(name, matches)
  }
  return (product?: string | null, id?: string | null): string | null => {
    for (const candidate of productTextCandidates(product || '')) {
      const matches = byName.get(key(candidate))
      if (!matches) continue
      if (id && matches.has(id)) return matches.get(id) ?? null
      return matches.size === 1 ? matches.values().next().value ?? null : null
    }
    return null
  }
}
