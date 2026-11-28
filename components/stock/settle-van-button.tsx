'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { CheckCheck } from 'lucide-react'
import { settleVan } from '@/lib/stock-settle-actions'

/**
 * Storekeeper's two-tap "Settle van": the first tap shows exactly what will
 * happen (keep / back / issue), the second applies it. No undo button on
 * purpose - the writes are the same ticks the returns list makes, and an
 * admin can correct a row from Stock validation.
 */
export function SettleVanButton({ riderId, riderName, targetDate, keep, back, issue }: { riderId: string; riderName: string; targetDate: string; keep: number; back: number; issue: number }) {
  const router = useRouter()
  const [armed, setArmed] = useState(false)
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()

  const run = () =>
    startTransition(async () => {
      const r = await settleVan(riderId, targetDate)
      if ('error' in r && r.error) { setError(r.error); setArmed(false); return }
      router.refresh()
    })

  return (
    <div className="flex flex-col items-end gap-1">
      {!armed ? (
        <Button type="button" size="sm" variant="outline" onClick={() => setArmed(true)} className="h-7 text-xs">
          <CheckCheck className="w-3.5 h-3.5 mr-1" aria-hidden="true" /> Settle van
        </Button>
      ) : (
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">{riderName}: keep {keep}, receive {back}, issue {issue}</span>
          <Button type="button" size="sm" onClick={run} disabled={pending} className="h-7 text-xs">{pending ? 'Saving…' : 'Confirm'}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setArmed(false)} disabled={pending} className="h-7 text-xs">Cancel</Button>
        </div>
      )}
      {error && <p className="text-[11px] text-destructive">{error}</p>}
    </div>
  )
}
