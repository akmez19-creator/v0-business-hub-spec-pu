'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, CircleAlert, Undo2 } from 'lucide-react'
import { receiveProductFromVan, markProductMissingFromVan, undoReceiveProductFromVan } from '@/lib/stock-settle-actions'
import { cn } from '@/lib/utils'

/**
 * Storekeeper's per-product validation, on the van table itself: each "back" line is counted in with
 * Received, flagged Missing (rider still has it), or - after a wrong tick - put back with Undo.
 */
export function LineValidation({ riderId, productKey, pending, expected }: { riderId: string; productKey: string; pending: number; expected: number }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [error, setError] = useState('')
  // Instant feedback on the phone: the line flips to "counted in" as soon as the server confirms, then the page
  // re-renders in the background (router.refresh alone left the old numbers on screen for several seconds).
  const [localDone, setLocalDone] = useState<number | null>(null)
  const run = (fn: () => Promise<{ error?: string | null }>, done?: number | null) => start(async () => { setError(''); const r = await fn(); if (r?.error) { setError(r.error); return } if (done !== undefined) setLocalDone(done); router.refresh() })
  const effectivePending = localDone === null ? pending : localDone
  const received = Math.max(0, expected - effectivePending)
  const undo = (
    <button type="button" disabled={busy} onClick={() => run(() => undoReceiveProductFromVan(riderId, productKey), expected)} className={cn('inline-flex items-center gap-0.5 text-[10px] text-muted-foreground underline', busy && 'opacity-50')} aria-label="Undo - put the received units back on the van">
      <Undo2 className="w-3 h-3" aria-hidden="true" />undo
    </button>
  )
  if (effectivePending <= 0) {
    return (
      <span className="inline-flex flex-col items-end gap-0.5">
        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-500"><Check className="w-3.5 h-3.5" aria-hidden="true" />Counted in</span>
        {undo}
      </span>
    )
  }
  return (
    <span className="inline-flex flex-col items-end gap-0.5">
      <span className="inline-flex items-center gap-1">
        <button type="button" disabled={busy} onClick={() => run(() => receiveProductFromVan(riderId, productKey, effectivePending), 0)} className={cn('inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white active:scale-95', busy && 'opacity-50')}>
          <Check className="w-3.5 h-3.5" aria-hidden="true" />{busy ? '…' : `Received ${effectivePending}`}
        </button>
        <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Mark ${effectivePending} × this product as still on the rider's van?`)) run(() => markProductMissingFromVan(riderId, productKey), 0) }} className={cn('inline-flex items-center gap-1 rounded-lg border border-amber-500/50 px-2.5 py-2 text-xs text-amber-500', busy && 'opacity-50')} aria-label="Missing - rider still has it">
          <CircleAlert className="w-3.5 h-3.5" aria-hidden="true" />Missing
        </button>
      </span>
      {received > 0 && <span className="inline-flex items-center gap-1 text-[9px] text-muted-foreground">{received} of {expected} done {undo}</span>}
      {error && <span className="text-[9px] text-destructive">{error}</span>}
    </span>
  )
}
