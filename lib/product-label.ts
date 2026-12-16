import { returnMergeKey } from './returns-merge'

type ProductRow = { products?: string | null; list_product?: string | null }

// A list label may add packaging information to an ordered item. It may never
// replace its name, remove a model, change an explicit pack, or add a second item.
export function matchesProductLabel(product: string | null | undefined, label: string | null | undefined): boolean {
  const name = returnMergeKey(product)
  const candidate = returnMergeKey(label)
  if (!name || !candidate) return false
  if (name === candidate) return true
  if (!candidate.startsWith(name) || /[,;+]/.test(name)) return false
  const extra = candidate.slice(name.length)
  if (/[-–]\s*b1g1(?: free)?$/i.test(name)) return false
  if (/[-–]\s*(?:set|pack) of \d+/i.test(name) && /(?:set|pack) of /i.test(extra)) return false
  return /^(?:\s*[-–]\s*(?:\d+\s*[x×]\s*)?(?:set|pack) of \d+(?:\s*&\s*(?:\d+\s*[x×]\s*)?\d+)*)?(?:\s*[-–]\s*b1g1(?: free)?)?$/i.test(extra)
}

export function productLabel({ products, list_product }: ProductRow): string {
  const label = list_product?.trim()
  return label && matchesProductLabel(products, label) ? label : products?.trim() || (label ? 'Verify product' : '')
}
