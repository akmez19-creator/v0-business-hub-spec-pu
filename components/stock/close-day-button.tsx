'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, PackageCheck } from 'lucide-react'
import { closeDayReturnEverything } from '@/lib/stock-settle-actions'
import { cn } from '@/lib/utils'

/**
 * END OF DAY - ALL VANS: everything comes back into the store and every client of the day without a result is
 * postponed to the next working day the way a rider would do it. One confirmation with the numbers.
 */
export function CloseDayButton({ planDay, roundDay, openClients, vans, units }: { planDay: string; roundDay: string; openClients: number; vans: number; units: number }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  if (vans === 0 && openClients === 0) return null
  const onClick = () => {
    if (!window.confirm(`End of day for ${fmt(roundDay)} - ALL vans.\n\n• ${openClients} client${openClients === 1 ? '' : 's'} with no result -> postponed to the next working day (same rule as when a rider postpones: cut-off applies, rider kept).\n• ${units} unit${units === 1 ? '' : 's'} on ${vans} van${vans === 1 ? '' : 's'} -> received into the store; tomorrow's lists are issued fresh.\n\nMark anything you could not find as Missing first. Continue?`)) return
    start(async () => {
      setMsg(null)
      const r = await closeDayReturnEverything(planDay)
      if ('error' in r && r.error) { setMsg({ ok: false, text: r.error }); return }
      const ok = r as { success: boolean; nextDay: string; postponed: number; vans: number; units: number; failures: string[] }
      setMsg({ ok: ok.success, text: `${ok.postponed} client${ok.postponed === 1 ? '' : 's'} postponed to ${fmt(ok.nextDay)} · ${ok.units} unit${ok.units === 1 ? '' : 's'} from ${ok.vans} van${ok.vans === 1 ? '' : 's'} received${ok.failures.length ? ` · not done: ${ok.failures.join('; ')}` : ''}` })
      router.refresh()
    })
  }
  return (
    <div className="glass-card rounded-xl px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-sm font-semibold">End of day - all vans</p>
        <p className="text-[11px] text-muted-foreground">{openClients} open client{openClients === 1 ? '' : 's'} of {fmt(roundDay)} to postpone · {units} unit{units === 1 ? '' : 's'} on {vans} van{vans === 1 ? '' : 's'} to receive</p>
        {msg && <p role="status" className={cn('mt-1 text-[11px]', msg.ok ? 'text-emerald-500' : 'text-destructive')}>{msg.text}</p>}
      </div>
      <button type="button" disabled={busy} onClick={onClick} className={cn('inline-flex items-center gap-1.5 rounded-lg border border-emerald-600/60 px-3 py-2 text-xs font-semibold text-emerald-600 active:scale-95', busy && 'opacity-50')}>
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <PackageCheck className="w-3.5 h-3.5" aria-hidden="true" />}{busy ? 'Closing the day…' : 'Return everything - all vans'}
      </button>
    </div>
  )
}
