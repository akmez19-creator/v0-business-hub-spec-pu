'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, PencilLine, Plus } from 'lucide-react'
import { CallAddProduct } from './call-add-product'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { deliveryDayLabel, isNonWorkingDay, MAX_QUICK_ORDER_QTY, offerLabel, priceFor, setSize, type Holiday, type QuickOrderProduct } from '@/lib/orders/quick-order'
import { cmsQuote } from '@/lib/cms/quote'
import { OrderProductSelect } from './order-product-select'

export type CallOrderChangeOrder = {
  id: string
  phone: string
  phone2: string
  product: string
  productId: string | null
  itemLocked: boolean
  qty: number
  amount: number
  deliveryDate: string
  locality: string
  notes: string
  salesType: string
  withRider: boolean
}

type Props = { order: CallOrderChangeOrder; catalogue: QuickOrderProduct[]; today: string; holidays: Holiday[]; deliveryDays: string[] }
const rs = (n: number) => `Rs ${n.toLocaleString('en-GB')}`

/** The quantity sent to the amendment route counts paid offers or sets. */
export function callItemPreview(product: QuickOrderProduct, count: number) {
  const size = setSize(product)
  const label = size ? `Sets of ${size}` : product.is_b1g1 ? 'Paid offers' : 'Quantity'
  if (!Number.isInteger(count) || count < 1 || count > MAX_QUICK_ORDER_QTY) {
    return { label, amount: null, offer: '', error: `Enter a whole quantity from 1 to ${MAX_QUICK_ORDER_QTY}.` }
  }
  if (product.sold_out) return { label, amount: null, offer: '', error: 'This product is sold out. Check with Dispatch.' }
  if (size) {
    const quote = cmsQuote(product, count)
    if ('error' in quote) return { label, amount: null, offer: '', error: quote.error }
    return { label, amount: quote.amount, offer: quote.offer, error: null }
  }
  const offer = product.is_b1g1
    ? `B1G1 · ${count} paid ${count === 1 ? 'offer' : 'offers'} = ${count * 2} pieces (${count} paid + ${count} free)`
    : offerLabel(product, count)
  return { label, amount: priceFor(product, count), offer, error: null }
}

export function CallOrderChange(props: Props) {
  const [mode, setMode] = useState<'add' | 'change' | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const { order, today } = props
  const canAdd = order.salesType === 'sale' && Boolean(order.locality && (order.phone || order.phone2)) && order.deliveryDate >= today
  const close = () => setMode(null)
  const onSaved = (text: string) => { close(); setResult(text) }

  return (
    <div className="flex flex-col gap-2">
      {mode === 'add' ? <CallAddProduct order={order} catalogue={props.catalogue} onClose={close} onSaved={onSaved} />
        : mode === 'change' ? <OrderChangeForm {...props} onClose={close} onSaved={onSaved} /> : (
          <div className="flex flex-wrap gap-2">
            {canAdd && <Button type="button" variant="secondary" className="h-11 flex-1 justify-start" onClick={() => { setResult(null); setMode('add') }}>
              <Plus data-icon="inline-start" aria-hidden="true" />Add product
            </Button>}
            <Button type="button" variant="outline" className="h-11 flex-1 justify-start" onClick={() => { setResult(null); setMode('change') }}>
              <PencilLine data-icon="inline-start" aria-hidden="true" />Change order
            </Button>
          </div>
        )}
      {result && <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-sm">{result}</p>}
    </div>
  )
}

function OrderChangeForm({ order, catalogue, today, holidays, deliveryDays, onClose, onSaved }: Props & { onClose: () => void; onSaved: (text: string) => void }) {
  const router = useRouter()
  const original = order.productId
    ? catalogue.find((p) => p.id === order.productId)
    : catalogue.find((p) => p.name.trim().toLowerCase() === order.product.trim().toLowerCase())
  const [productId, setProductId] = useState(original?.id ?? '')
  const [qty, setQty] = useState(String(order.qty))
  const [date, setDate] = useState(order.deliveryDate || today)
  const [extraNote, setExtraNote] = useState('')
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const product = catalogue.find((p) => p.id === productId)
  const canChangeItem = order.salesType === 'sale' && !order.itemLocked
  const count = Number(qty)
  const validQty = Number.isInteger(count) && count >= 1 && count <= MAX_QUICK_ORDER_QTY
  const itemChanged = productId !== (original?.id ?? '') || count !== order.qty
  const dateChanged = date !== order.deliveryDate
  const selectedDay = new Date(`${date}T00:00:00`)
  const dateError = !date ? 'Choose a delivery date.' : date < today ? 'Choose today or a later day.'
    : isNonWorkingDay(selectedDay, holidays) ? 'No deliveries on this day. Choose a working day.'
    : deliveryDays[0] && date < deliveryDays[0] ? `The earliest available date is ${deliveryDayLabel(deliveryDays[0])}.` : null
  const preview = canChangeItem && product ? callItemPreview(product, count) : null
  const newAmount = itemChanged ? preview?.amount ?? null : null
  const itemInvalid = itemChanged && (!canChangeItem || !product || !validQty || newAmount == null || newAmount <= 0)
  const canSave = !pending && Boolean(order.phone || order.phone2) && !itemInvalid && !(dateChanged && dateError) && (itemChanged || dateChanged || Boolean(extraNote.trim()))

  const save = () => {
    if (!canSave) return
    setError(null)
    start(async () => {
      try {
        const res = await fetch('/api/inbox/order-amendment', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: order.id, contact1: order.phone || order.phone2, source: 'call',
            ...(itemChanged ? { productId, qty: count, expectedAmount: newAmount } : {}),
            ...(dateChanged ? { deliveryDate: date } : {}),
            ...(extraNote.trim() ? { appendNote: extraNote.trim() } : {}),
          }),
        })
        const json = await res.json() as { success?: boolean; error?: string; changed?: string[]; amount?: number }
        if (!res.ok || !json.success) { setError(json.error ?? 'The order could not be changed.'); return }
        onSaved(json.changed?.length ? `Saved: ${json.changed.join('; ')}. Order total ${rs(Number(json.amount ?? order.amount))}.` : 'No changes were needed.')
        router.refresh()
      } catch {
        setError('Could not check whether the change saved. Refresh the order before trying again.')
      }
    })
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-muted/25 p-3 sm:p-4" aria-labelledby={`chg-${order.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id={`chg-${order.id}`} className="text-sm font-semibold">Change confirmed order</h3>
          <p className="text-xs text-muted-foreground">Booked: {order.qty} × {order.product} · {rs(order.amount)}</p>
        </div>
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onClose}>Close</Button>
      </div>
      {canChangeItem ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`prod-${order.id}`}>Product</Label>
          <OrderProductSelect id={`prod-${order.id}`} products={catalogue} value={productId} onChange={setProductId} disabled={pending} />
          {preview?.offer && <p id={`offer-${order.id}`} aria-live="polite" className="text-xs font-medium text-primary">{preview.offer}</p>}
          {!product && <p className="text-xs text-muted-foreground">The booked item isn&apos;t in the active catalogue. Select a product to change the item or quantity.</p>}
        </div>
      ) : <p className="rounded-lg border bg-background px-3 py-2 text-sm text-muted-foreground">{order.itemLocked ? 'Item and quantity are locked because the order is loaded or already paid. Ask dispatch to change them.' : 'For exchanges and other non-sale orders, change the item or quantity with dispatch.'}</p>}
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-[6rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`qty-${order.id}`}>{preview?.label ?? 'Quantity'}</Label>
          <Input id={`qty-${order.id}`} type="number" inputMode="numeric" min={1} max={MAX_QUICK_ORDER_QTY} value={qty} onChange={(e) => setQty(e.target.value)} disabled={!canChangeItem || pending} aria-invalid={itemChanged && !validQty} aria-describedby={preview?.offer ? `offer-${order.id}` : undefined} />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`day-${order.id}`}>Delivery date</Label>
          <Input id={`day-${order.id}`} type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} disabled={pending} aria-invalid={dateChanged && !!dateError} />
        </div>
      </div>
      {dateChanged && dateError && <p role="alert" className="text-xs text-destructive">{dateError}</p>}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Next delivery days">
        {deliveryDays.map((day) => <Button key={day} type="button" size="sm" variant={date === day ? 'default' : 'outline'} aria-pressed={date === day} disabled={pending} onClick={() => setDate(day)}>{deliveryDayLabel(day)}</Button>)}
      </div>
      {order.withRider && dateChanged && <p className="text-xs text-muted-foreground">If the order is on a printed sheet or loaded, a later date is recorded as a postponement with the same rider.</p>}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`cn-${order.id}`}>Rider note <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <Input id={`cn-${order.id}`} value={extraNote} onChange={(e) => setExtraNote(e.target.value)} maxLength={300} disabled={pending} placeholder="e.g. gate is on the left" />
      </div>
      <div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2" aria-live="polite">
        <div><p className="text-sm font-medium">{itemChanged ? 'Catalogue total' : 'Booked total'}</p><p className="text-xs text-muted-foreground">{itemChanged ? 'Fixed by the catalogue, not editable' : 'Unchanged for date or note edits'}</p></div>
        <p className="text-lg font-semibold tabular-nums">{itemChanged ? newAmount != null && newAmount > 0 ? rs(newAmount) : '—' : rs(order.amount)}</p>
      </div>
      {itemInvalid && <p role="alert" className="text-xs text-destructive">{preview?.error ?? 'Select a catalogue product with a valid price to save this change.'}</p>}
      {!(order.phone || order.phone2) && <p className="text-xs text-destructive">A customer number is required to change this order.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" className="h-11" disabled={!canSave} onClick={save}>
        {pending && <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" />}
        {pending ? 'Saving…' : 'Save changes'}
      </Button>
    </section>
  )
}
