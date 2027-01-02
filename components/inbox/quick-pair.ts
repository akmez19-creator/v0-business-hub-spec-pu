import type { PairLine, PairSelection } from '@/lib/orders/quick-pair'
import { deliveryDayLabel, setSize, type QuickOrderProduct } from '@/lib/orders/quick-order'

export type PairDraft = {
  requestId: string
  firstQty: number
  second: PairSelection
}

export type PairReceipt = {
  lines: (PairLine & { url: string; label: string })[]
  total: number
  deliveryDate: string
}

// The ordinary single-product editor may contain a piece count. Never
// reinterpret a prefilled 6 as six paid sets when opening the second line.
export function initialPairQuantity(product: QuickOrderProduct, qty: number) {
  const size = setSize(product)
  if (!size || qty === 1) return qty
  return qty % size === 0 ? qty / size : 0
}

export function paidLabel(p: QuickOrderProduct, qty: number) {
  const size = setSize(p)
  if (size) return `${qty} × set of ${size} (${size * qty} pieces)`
  return p.is_b1g1 ? `${qty} × buy 1 get 1 free` : `${qty} ${qty === 1 ? 'unit' : 'units'}`
}

type PairResult = {
  entryCount?: number
  orderIds?: string[]
  deliveryDate?: string
  proformaLinks?: { id: string; products: string; url: string }[]
}

// Match the returned links by product, never by insertion order. An
// incomplete response cannot be presented as a one-product confirmation.
export function pairReceipt(
  response: PairResult, requestId: string, day: string,
  quote: {lines: PairLine[]; total: number}, products: QuickOrderProduct[],
): PairReceipt | null {
  const { entryCount, deliveryDate, orderIds, proformaLinks } = response
  if (entryCount !== 2 || !day || deliveryDate !== day || quote.lines.length !== 2 ||
      !Array.isArray(orderIds) || orderIds.length !== 2 || new Set(orderIds).size !== 2 || !orderIds.includes(requestId) ||
      !Array.isArray(proformaLinks) || proformaLinks.length !== 2 ||
      new Set(proformaLinks.map(l => l?.id)).size !== 2 || new Set(proformaLinks.map(l => l?.url)).size !== 2) return null
  const lines: PairReceipt['lines'] = []
  for (const line of quote.lines) {
    const link = proformaLinks.find(l => l?.products === line.name)
    const product = products.find(item => item.id === line.productId)
    if (!product || !link?.id || !orderIds.includes(link.id) || !link.url ||
        lines.some(previous => previous.productId === line.productId || previous.url === link.url) ||
        (lines.length === 0 && link.id !== requestId)) return null
    lines.push({ ...line, label: paidLabel(product, line.qty), url: link.url })
  }
  return { lines, total: quote.total, deliveryDate }
}

export const rupees = (value: number) => 'Rs ' + value.toLocaleString('en-GB', { maximumFractionDigits: 2 })

export function pairMessage(receipt: PairReceipt) {
  return [
    'Thank you! Your order is confirmed for ' + deliveryDayLabel(receipt.deliveryDate) + '.',
    ...receipt.lines.map(line => `${line.name} · ${line.label} · ${rupees(line.amount)}\n${line.url}`),
    `Total for both products is ${rupees(receipt.total)}. The rider will call you before delivery.`,
  ].join('\n\n')
}
