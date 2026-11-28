'use client'

import { useState, useTransition } from 'react'
import useSWR from 'swr'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { latestDispatchAddressChange, saveDispatchAddress } from '@/lib/delivery-address-actions'
import { deliveryAddressDetailError } from '@/lib/confirmation-location'
import { verifiedAddress } from '@/lib/delivery-address'
import type { Delivery } from '@/lib/types'

export function DeliveryAddressDialog({ order, onClose }: { order: Delivery; onClose: () => void }) {
  const router = useRouter()
  const saved = verifiedAddress(order)
  const { data: history, isLoading, error: historyError, mutate } = useSWR(['address-audit', order.id], ([, id]) => latestDispatchAddressChange(id))
  const [detail, setDetail] = useState(saved?.detail ?? '')
  const [pinConflict, setPinConflict] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'saved'; text: string } | null>(null)
  const [pending, startTransition] = useTransition()
  const locality = order.locality ?? ''
  const canEdit = !!locality && (order.status === 'pending' || order.status === 'assigned') && order.sales_type !== 'refund'
  const validation = deliveryAddressDetailError(locality, detail)

  const save = () => {
    if (!canEdit || validation || pending || message?.kind === 'saved') return
    setMessage(null)
    startTransition(async () => {
      const result = await saveDispatchAddress({ id: order.id, locality, detail, pinConflict, revision: { updatedAt: order.updated_at, riderId: order.rider_id, day: order.active_date } })
      if (result.error) { setMessage({ kind: 'error', text: result.error }); return }
      setMessage({ kind: 'saved', text: result.warning ?? 'Verified address saved.' })
      await mutate()
      router.refresh()
    })
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose() }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Address / landmark</DialogTitle>
        <DialogDescription>{order.customer_name} · {locality || 'No locality'}. The address does not change the route.</DialogDescription>
      </DialogHeader>
      {canEdit ? <fieldset disabled={pending || message?.kind === 'saved'} className="flex flex-col gap-3">
        <Label htmlFor="dispatch-address">Confirmed street, building or landmark</Label>
        <Input id="dispatch-address" value={detail} maxLength={200} onChange={(event) => setDetail(event.target.value)} />
        {detail && validation && <p className="text-xs text-destructive">{validation}</p>}
        {order.address_pin_recheck ? <p className="text-xs font-medium">A fresh map pin is needed.</p> : <div className="flex items-start gap-2">
          <Checkbox id="dispatch-pin-conflict" checked={pinConflict} onCheckedChange={(checked) => setPinConflict(checked === true)} />
          <Label htmlFor="dispatch-pin-conflict" className="text-xs leading-relaxed">The old pin is for a different address.</Label>
        </div>}
      </fieldset> : <p className="break-words text-sm">{saved?.detail ?? 'No verified address on this order.'}</p>}
      <section aria-label="Latest address change" className="flex flex-col gap-1 rounded-lg border border-border p-3 text-xs">
        <p className="font-medium">Latest address change</p>
        {history?.change ? <>
          <p className="break-words">{history.change.before ?? 'Not verified'} → {history.change.after ?? 'Not verified'}</p>
          <p className="text-muted-foreground">{history.change.by ? `${history.change.by} · ` : ''}{new Date(history.change.at).toLocaleString('en-GB', { timeZone: 'Indian/Mauritius' })}{history.change.reason ? ` · ${history.change.reason}` : ''}</p>
        </> : <p className="text-muted-foreground">{isLoading ? 'Loading…' : historyError || history?.error ? 'Address history unavailable.' : 'No address changes recorded.'}</p>}
      </section>
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${message.kind === 'error' ? 'text-destructive' : 'text-foreground'}`}>{message.text}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Close</Button>
        {canEdit && message?.kind !== 'saved' && <Button type="button" disabled={pending || !!validation} onClick={save}>{pending ? 'Saving…' : 'Save verified address'}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
