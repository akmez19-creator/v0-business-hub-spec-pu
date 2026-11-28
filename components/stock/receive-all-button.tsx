'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { PackageCheck } from 'lucide-react'
import { receiveAllFromVan } from '@/lib/stock-settle-actions'
import { cn } from '@/lib/utils'

export function ReceiveAllButton({ riderId, riderName, roundDate, units, assigned = false }: { riderId: string; riderName: string; roundDate: string; units: number; /** Rider HAS orders that day: "Return everything" needs the extra confirmation and forces nothing kept. */ assigned?: boolean }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [error, setError] = useState('')
  const onClick = () => {
    const msg = assigned
      ? `${riderName} IS assigned on ${roundDate}. Return EVERYTHING anyway?\n\nAll ${units} unit(s) come back into the store and his whole day is issued fresh from the store (nothing kept on the van).\n\nMark any product you cannot find as Missing first.`
      : `${riderName} is not assigned on ${roundDate}: receive ALL ${units} unit(s) from his van into the store?\n\nMark any product you cannot find as Missing first.`
    if (!window.confirm(msg)) return
    start(async () => {
      setError('')
      const r = await receiveAllFromVan(riderId, roundDate, assigned ? { force: true } : undefined)
      if (r?.error) { setError(r.error); return }
      router.refresh()
    })
  }
  return (
    <span className="inline-flex flex-col items-end gap-0.5 shrink-0">
      <button type="button" disabled={busy} onClick={onClick} className={cn('inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold active:scale-95', assigned ? 'border border-emerald-600/60 text-emerald-600' : 'bg-emerald-600 text-white', busy && 'opacity-50')}>
        <PackageCheck className="w-3.5 h-3.5" aria-hidden="true" />{busy ? 'Receiving…' : assigned ? `Return everything (${units})` : `Received all ${units}`}
      </button>
      {error && <span role="alert" className="max-w-56 text-right text-[10px] text-destructive">{error}</span>}
    </span>
  )
}
