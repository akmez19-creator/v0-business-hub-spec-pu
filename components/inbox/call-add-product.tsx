'use client'

import { useRef, useState, useTransition } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { OrderProductSelect } from './order-product-select'
import { addConfirmationProduct } from '@/lib/confirmation-add-product'
import { deliveryDayLabel, MAX_QUICK_ORDER_QTY, priceFor, setSize, type QuickOrderProduct } from '@/lib/orders/quick-order'

const rs = (amount: number) => `Rs ${amount.toLocaleString('en-GB')}`

export function CallAddProduct({ order, catalogue, onClose, onSaved }: {
  order: { id: string; product: string; productId: string | null; qty: number; deliveryDate: string; locality: string }
  catalogue: QuickOrderProduct[]
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [productId, setProductId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const requestId = useRef<string | null>(null)
  const submitting = useRef(false)
  const products = catalogue.filter((item) => item.id !== order.productId && item.name.trim().toLowerCase() !== order.product.trim().toLowerCase())
  const product = products.find((item) => item.id === productId)
  const size = setSize(product)
  const limit = Math.floor(MAX_QUICK_ORDER_QTY / (size || 1))
  const qty = Number(quantity)
  const validQty = Number.isInteger(qty) && qty >= 1 && qty <= limit
  const amount = product && !product.sold_out && validQty ? priceFor(product, qty * (size || 1)) : 0

  function resetSubmission() {
    requestId.current = null
    setError(null)
  }

  function save() {
    if (pending || submitting.current || !product || !(amount > 0)) return
    submitting.current = true
    const id = requestId.current ??= crypto.randomUUID()
    setError(null)
    start(async () => {
      try {
        const result = await addConfirmationProduct({ deliveryId: order.id, productId, quantity: qty, expectedAmount: amount, day: order.deliveryDate, locality: order.locality, requestId: id })
        if ('error' in result) { setError(result.error); return }
        onSaved(`Added ${result.quantity} × ${result.product} · ${rs(result.amount)}${result.code ? ` · ${result.code}` : ''}. The original item is unchanged.`)
      } catch {
        setError('Could not verify whether it saved. Retry this same submission or refresh and check the order.')
      } finally {
        submitting.current = false
      }
    })
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-muted/25 p-3 sm:p-4" aria-labelledby={`add-heading-${order.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id={`add-heading-${order.id}`} className="text-sm font-semibold">Add a product to this order</h3>
          <p className="text-xs text-muted-foreground">{order.qty} × {order.product} stays booked. The extra item goes to {order.locality} on {deliveryDayLabel(order.deliveryDate)}.</p>
        </div>
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onClose}>Close</Button>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`add-product-${order.id}`}>Additional product</Label>
        <OrderProductSelect id={`add-product-${order.id}`} products={products} value={productId} onChange={(value) => { resetSubmission(); setProductId(value) }} disabled={pending} />
        {!products.length && <p className="text-xs text-muted-foreground">No other catalogue products are available.</p>}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`add-qty-${order.id}`}>{size ? `Quantity (sets of ${size})` : 'Quantity'}</Label>
        <Input id={`add-qty-${order.id}`} className="max-w-28" type="number" inputMode="numeric" min={1} max={limit} value={quantity} disabled={pending} aria-invalid={!validQty} onChange={(event) => { resetSubmission(); setQuantity(event.target.value) }} />
        {!validQty && <p className="text-xs text-destructive">Enter a whole quantity from 1 to {limit}.</p>}
      </div>
      <p className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2 text-sm" aria-live="polite"><span>Additional amount</span><strong className="tabular-nums">{amount > 0 ? rs(amount) : '—'}</strong></p>
      {product && validQty && !(amount > 0) && <p className="text-xs text-destructive">This product has no valid catalogue price.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" className="h-11" disabled={pending || !(amount > 0)} onClick={save}>
        {pending && <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" />}
        {pending ? 'Adding…' : 'Add to order'}
      </Button>
    </section>
  )
}
