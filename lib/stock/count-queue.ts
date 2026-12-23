import type { CountReferences } from './count-reference'

export type CountFilter = 'priority' | 'ads' | 'round'
type Product = { id: string; name: string; last_counted_at: string | null }

export function countQueue<T extends Product>(refs: CountReferences, products: T[], filter: CountFilter) {
  const advertised = new Set(refs.campaigns?.ids ?? [])
  const out = (p: T) => refs.issued[p.id] ?? 0
  const rank = (p: T) => (out(p) ? 0 : 2) + (advertised.has(p.id) ? 0 : 1)
  const queue = products.filter(p => {
    if (filter === 'round') return !!refs.load?.[p.id]
    return advertised.has(p.id) || (filter === 'priority' && out(p) > 0)
  }).sort((a, b) => {
    if (filter === 'priority') {
      const difference = rank(a) - rank(b) || out(b) - out(a)
      if (difference) return difference
    }
    return Number(advertised.has(b.id)) - Number(advertised.has(a.id))
      || Number(!!a.last_counted_at) - Number(!!b.last_counted_at)
      || (refs.load?.[b.id]?.planned ?? 0) - (refs.load?.[a.id]?.planned ?? 0)
      || a.name.localeCompare(b.name)
  })
  return { queue, advertised }
}
