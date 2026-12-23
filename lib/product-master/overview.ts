import { todayInMauritius } from '../business-date'

// Keep the existing rolling seven days. Only "today" starts at local midnight.
export function overviewPeriod(now: Date) {
  return {
    since: new Date(now.getTime() - 7 * 86_400_000).toISOString(),
    todayStart: Date.parse(todayInMauritius(now) + 'T00:00:00+04:00'),
    until: now.toISOString(),
  }
}

// Same five committed stages as Inventory and reorder suggestions. A legacy
// pending row has no reliable stage. Negotiations do not add incoming units.
const incoming = new Set(['ordered', 'payment done', 'shipped to warehouse', 'loaded and shipped', 'partially loaded and shipped'])
const negotiating = new Set(['message sent', 'request discount', 'negotiate shipping'])

export function purchaseSummary<T extends { status: string | null; qty: number | null }>(orders: T[]) {
  const pos: T[] = []
  let negotiatingPOs = 0, openPOQty = 0
  for (const order of orders) {
    const status = order.status?.trim().toLowerCase() ?? ''
    if (negotiating.has(status)) negotiatingPOs++
    if (!incoming.has(status)) continue
    pos.push(order)
    openPOQty += Number(order.qty) || 0
  }
  return { pos, openPOs: pos.length, openPOQty, negotiatingPOs }
}
