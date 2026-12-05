'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { HandCoins } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { payAndSettle } from '@/lib/rider-pay-actions'

const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`

export function PaySettleButton({ contractorId, name, throughMonday, throughLabel, gross, due }: {
  contractorId: string
  name: string
  throughMonday: string
  throughLabel: string
  gross: number
  due: number
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const deducted = Math.min(due, gross)
  const handOver = gross - deducted
  const left = due - deducted

  const confirm = () => start(async () => {
    setError(null)
    const res = await payAndSettle({ contractorId, throughMonday, note })
    if ('error' in res && res.error) { setError(res.error); return }
    setOpen(false)
    setNote('')
    router.refresh()
  })

  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setError(null) }}>
      <DialogTrigger asChild>
        <Button size="sm" disabled={gross <= 0} className="min-h-10">
          <HandCoins className="size-4" aria-hidden="true" />
          {deducted > 0 ? 'Pay & settle' : 'Pay'}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Pay {name}</DialogTitle>
          <DialogDescription>Every unpaid week up to {throughLabel}{deducted > 0 ? ', with his shortages taken off' : ''}.</DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col gap-1.5 text-sm tabular-nums">
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Pay owed</dt><dd>{rs(gross)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Shortages taken off (cash + Juice)</dt><dd className={deducted > 0 ? 'text-red-500' : ''}>{deducted > 0 ? `-${rs(deducted)}` : rs(0)}</dd></div>
          <div className="flex justify-between gap-3 border-t border-border pt-1.5 text-base font-semibold"><dt>Hand over</dt><dd>{rs(handOver)}</dd></div>
          {left > 0 && <p className="text-xs text-red-500 text-pretty">{rs(left)} of shortages is more than this pay and stays due.</p>}
        </dl>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Note (optional)</span>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="e.g. paid in cash at the store" />
        </label>
        {error && <p role="alert" className="text-sm text-red-500 text-pretty">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
          <Button onClick={confirm} disabled={pending}>{pending ? 'Saving...' : `Confirm, hand over ${rs(handOver)}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
