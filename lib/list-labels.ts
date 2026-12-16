import { matchesProductLabel } from './product-label'
import { pickDisplayLabel, returnMergeKey } from './returns-merge'
import { setTextFor, type QuickOrderProduct } from './orders/quick-order'

/**
 * ONE name per product for a day, the way the owner's AD list writes it ("500G Waterproof Sealer - B1G1").
 * Orders booked after the list (AI, agents) carry only the catalogue name; without this they showed as a
 * second spelling of the same product on the Load, Stock Out and the rider sheets.
 */
export function dayLabels(rows: { products?: string | null; list_product?: string | null }[]): (product: string | null | undefined) => string {
  const byKey = new Map<string, string[]>()
  for (const r of rows) {
    const key = returnMergeKey(r.products)
    if (!key) continue
    if (!byKey.has(key)) byKey.set(key, [])
    if (r.list_product && matchesProductLabel(r.products, r.list_product)) byKey.get(key)!.push(r.list_product)
  }
  const chosen = new Map([...byKey].filter(([, labels]) => labels.length > 0).map(([key, labels]) => [key, pickDisplayLabel(labels)]))
  return (product) => chosen.get(returnMergeKey(product)) ?? (product ?? '').trim()
}

/**
 * The owner's LIST name for each catalogue product ("500G Waterproof Sealer - B1G1"), learnt from the orders of the
 * last 45 days that carry one (the AD list writes it). Used to stamp list_product on orders booked outside the list,
 * so B1G1 / Set-of-N products never appear under two spellings on sheets, Results, vans and Stock Out.
 */
export async function listNamesFor(db: { from: (t: string) => any }, products: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(products.map((p) => (p ?? '').trim()).filter(Boolean))]
  const out = new Map<string, string>()
  if (!wanted.length) return out
  const since = new Date(Date.now() - 45 * 86400000).toISOString()
  const { data } = await db.from('deliveries').select('products, list_product').in('products', wanted).not('list_product', 'is', null).gte('created_at', since).limit(2000)
  const votes = new Map<string, Map<string, number>>()
  for (const r of (data ?? []) as { products: string; list_product: string }[]) {
    if (!matchesProductLabel(r.products, r.list_product) || returnMergeKey(r.list_product) === returnMergeKey(r.products)) continue
    const m = votes.get(r.products) ?? new Map<string, number>()
    m.set(r.list_product, (m.get(r.list_product) ?? 0) + 1)
    votes.set(r.products, m)
  }
  for (const [prod, m] of votes) out.set(prod, [...m.entries()].sort((a, b) => b[1] - a[1])[0][0])

  // No recent order carries a list name for this product (nobody booked it through the AD list in 45 days),
  // so the orders booked outside it - Quick Order, the AI - showed the BARE name on Opening stock, the sheets
  // and the van next to "- B1G1" tagged ones (25-26 Nov: 4 IN 1 Dustpan, Cat Scratching Sticker, Solar Powered
  // LED Wall Light, Beard Apron). The catalogue says what the offer is, so write it the way the list does.
  const missing = wanted.filter((name) => !out.has(name))
  if (missing.length) {
    const { data: catalogue } = await db.from('products').select('id, name, price, bundle_prices, is_b1g1').in('name', missing).eq('is_active', true)
    const rows = (catalogue ?? []) as (QuickOrderProduct & { id: string; name: string })[]
    // A product with models is written "Name - Model", chosen per order: a bare name cannot be stamped for it.
    const { data: variantRows } = rows.length ? await db.from('product_variants').select('product_id').in('product_id', rows.map((r) => r.id)) : { data: [] }
    const withModels = new Set(((variantRows ?? []) as { product_id: string }[]).map((v) => v.product_id))
    for (const p of rows) {
      if (withModels.has(p.id) || out.has(p.name)) continue
      // "Make Up Pen - Set of 3" carries the set in its own name: never write it twice.
      const nameCarriesSet = /\bset of \d+\b/i.test(p.name)
      const label = [nameCarriesSet ? '' : setTextFor(p), p.is_b1g1 ? 'B1G1' : ''].filter(Boolean).join(' - ')
      if (label) out.set(p.name, `${p.name} - ${label}`)
    }
  }
  return out
  }
