'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { cancelNoStockDelivery } from '@/lib/no-stock-actions'

export type NoStockOrder = {
  id: string
  customer: string
  code: string | null
  locality: string | null
  rider: string | null
  date: string | null
  qty: number
  updatedAt: string | null
}

export function CancelNoStockOrders({ label, count, date, orders }: { label: string; count: number; date: string; orders: NoStockOrder[] }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<NoStockOrder | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [cancelled, setCancelled] = useState<string[]>([])
  const heading = useRef<HTMLHeadingElement>(null)
  const keepOrder = useRef<HTMLButtonElement>(null)
  const remaining = orders.filter(order => !cancelled.includes(order.id))

  useEffect(() => {
    if (!open) return
    if (selected) keepOrder.current?.focus()
    else heading.current?.focus()
  }, [open, selected])

  function changeOpen(next: boolean) {
    if (busy) return
    setOpen(next)
    if (!next) {
      setSelected(null)
      setError('')
      setNotice('')
      if (cancelled.length) router.refresh()
    }
  }

  async function confirm() {
    if (!selected || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await cancelNoStockDelivery({ deliveryId: selected.id, date, updatedAt: selected.updatedAt })
      if (result.error) {
        setError(result.error)
        return
      }
      setCancelled(ids => [...ids, selected.id])
      setNotice(`Order ${selected.code ? `${selected.code} ` : ''}for ${selected.customer} cancelled.`)
      setSelected(null)
    } catch {
      setError('Could not confirm cancellation. Reload Stock Out to check the order before trying again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <button type="button" aria-label={`Review no-stock orders for ${label}`} className="ml-1.5 inline-flex min-h-6 cursor-pointer items-center rounded-sm text-[10px] text-amber-500 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
          {count} no stock
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle ref={heading} tabIndex={-1}>{selected ? 'Permanently cancel this order?' : 'No-stock orders'}</DialogTitle>
          <DialogDescription>
            {selected
              ? 'This order will come off delivery and callback lists and will not be postponed again. Its history stays on record. No message is sent to the customer.'
              : `${label} · Choose the order to cancel. Loaded, printed or paid orders must go to Dispatch.`}
          </DialogDescription>
        </DialogHeader>
        {notice && !selected && <p role="status" className="text-sm font-medium">{notice}</p>}
        {selected ? (
          <div className="rounded-lg border border-border p-3 text-sm">
            <p className="font-semibold">{selected.customer}</p>
            <p className="break-words text-muted-foreground">{[selected.code, label, `${selected.qty} ${selected.qty === 1 ? 'unit' : 'units'}`].filter(Boolean).join(' · ')}</p>
          </div>
        ) : remaining.length ? (
          <ul className="max-h-[45dvh] overflow-y-auto rounded-lg border border-border divide-y divide-border">
            {remaining.map(order => (
              <li key={order.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0 break-words text-sm">
                  <p className="font-semibold">{order.customer}</p>
                  <p className="text-xs text-muted-foreground">{[order.code, order.locality, order.rider || 'Unassigned', order.date, `Qty ${order.qty}`].filter(Boolean).join(' · ')}</p>
                </div>
                <Button type="button" variant="outline" size="sm" aria-label={`Review cancellation for ${[order.customer, order.code].filter(Boolean).join(' ')}`} onClick={() => { setNotice(''); setSelected(order) }}>Cancel order</Button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No more no-stock orders for this product.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          {selected ? <>
            <Button ref={keepOrder} type="button" variant="outline" disabled={busy} onClick={() => { setError(''); setSelected(null) }}>Keep order</Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={confirm}>{busy ? 'Cancelling…' : 'Permanently cancel'}</Button>
          </> : <Button type="button" variant="outline" onClick={() => changeOpen(false)}>Done</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
