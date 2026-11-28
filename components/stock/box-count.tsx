'use client'

import { useEffect, useState, useTransition } from 'react'
import useSWR from 'swr'
import { Check, Loader2, Minus, Package, Pencil, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'

type Boxes = { boxes_out: number | null; out_confirmed_at: string | null; boxes_back: number | null; back_confirmed_at: string | null; note: string | null }
const fetcher = (u: string) => fetch(u).then((r) => r.json() as Promise<{ boxes: Boxes | null }>)

/**
 * BOXES (owner, 9 Nov): the photos are the boxes. Flow on Stock Out: take the pictures -> tap "All pictures taken"
 * -> the box count appears (starts at the number of photos, +/- to correct) -> "Confirm N boxes for <rider>".
 * On Returns the same control counts the boxes back and shows the morning figure next to it, so a missing box is
 * seen before any unit is counted.
 */
export function BoxCount({ contractorId, contractorName, day, side, suggested, compact = false }: { contractorId: string; contractorName: string; day: string; side: 'out' | 'back'; suggested: number; compact?: boolean }) {
  const key = `/api/stock/boxes?contractorId=${contractorId}&day=${day}`
  const { data, mutate } = useSWR(key, fetcher, { revalidateOnFocus: false })
  const saved = data?.boxes ?? null
  const confirmed = side === 'out' ? saved?.boxes_out ?? null : saved?.boxes_back ?? null
  const confirmedAt = side === 'out' ? saved?.out_confirmed_at ?? null : saved?.back_confirmed_at ?? null
  const out = saved?.boxes_out ?? null
  const [counting, setCounting] = useState(false)
  const [n, setN] = useState<number>(confirmed ?? suggested)
  const [touched, setTouched] = useState(false)
  useEffect(() => { if (!touched) setN(confirmed ?? suggested) }, [confirmed, suggested, touched])
  const [busy, start] = useTransition()
  const [error, setError] = useState('')
  const save = () => start(async () => {
    setError('')
    const res = await fetch('/api/stock/boxes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contractorId, day, side, boxes: n }) })
    const json = (await res.json().catch(() => ({}))) as { error?: string }
    if (!res.ok) { setError(json.error ?? `Could not save (${res.status})`); return }
    setTouched(false)
    setCounting(false)
    await mutate()
  })
  const label = side === 'out' ? 'Boxes out' : 'Boxes back'
  const plural = (k: number) => `${k} box${k === 1 ? '' : 'es'}`
  const mismatch = side === 'back' && out !== null && confirmed !== null && confirmed !== out
  const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

  // CONFIRMED and not editing: one calm line.
  if (confirmed !== null && !counting) {
    return (
      <div className={cn('flex flex-wrap items-center gap-2', compact ? 'text-[11px]' : 'text-xs')}>
        <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/15 px-2 py-1 font-semibold text-emerald-500"><Package className="w-3.5 h-3.5" aria-hidden="true" />{label}: {plural(confirmed)} confirmed{confirmedAt ? ` · ${timeOf(confirmedAt)}` : ''}</span>
        {side === 'back' && out !== null && (
          <span className={cn('rounded px-1.5 py-0.5 font-medium', mismatch ? 'bg-red-500/15 text-red-500' : 'bg-emerald-500/15 text-emerald-500')}>
            {plural(out)} out this morning{mismatch ? ` · ${plural(Math.abs(out - confirmed))} ${confirmed < out ? 'MISSING' : 'extra'}` : ' · all back'}
          </span>
        )}
        <button type="button" onClick={() => { setCounting(true); setTouched(false) }} className="inline-flex items-center gap-1 text-muted-foreground underline"><Pencil className="w-3 h-3" aria-hidden="true" />change</button>
      </div>
    )
  }

  // NOT YET COUNTED: first the "pictures all taken" step, then the number.
  if (!counting) {
    return (
      <div className={cn('flex flex-wrap items-center gap-2', compact ? 'text-[11px]' : 'text-xs')}>
        <span className="inline-flex items-center gap-1 font-medium text-muted-foreground"><Package className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />{label}: not counted yet</span>
        <button type="button" onClick={() => { setCounting(true); setTouched(false) }} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-500 px-3 font-semibold text-black">
          <Check className="w-3.5 h-3.5" aria-hidden="true" />{side === 'out' ? 'All pictures taken - count the boxes' : 'All boxes in - count them'}
        </button>
        {side === 'back' && out !== null && <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">{plural(out)} out this morning</span>}
      </div>
    )
  }

  // COUNTING: the number (starts at the number of photos) and the confirm.
  return (
    <div className={cn('flex flex-wrap items-center gap-2', compact ? 'text-[11px]' : 'text-xs')}>
      <span className="inline-flex items-center gap-1 font-medium"><Package className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />How many boxes {side === 'out' ? `left for ${contractorName}` : `came back from ${contractorName}`}?</span>
      <span className="inline-flex items-center gap-1">
        <button type="button" onClick={() => { setTouched(true); setN((v) => Math.max(0, v - 1)) }} className="h-8 w-8 rounded-md border border-border" aria-label="One box less"><Minus className="mx-auto w-3.5 h-3.5" aria-hidden="true" /></button>
        <input type="number" inputMode="numeric" min={0} value={n} onChange={(e) => { setTouched(true); setN(Math.max(0, Math.floor(Number(e.target.value) || 0))) }} className="h-8 w-14 rounded-md border border-border bg-background text-center text-base font-bold tabular-nums" aria-label="Number of boxes" />
        <button type="button" onClick={() => { setTouched(true); setN((v) => v + 1) }} className="h-8 w-8 rounded-md border border-border" aria-label="One box more"><Plus className="mx-auto w-3.5 h-3.5" aria-hidden="true" /></button>
      </span>
      <span className="text-muted-foreground">({suggested} photo{suggested === 1 ? '' : 's'} taken)</span>
      <button type="button" disabled={busy} onClick={save} className={cn('inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 font-semibold text-white', busy && 'opacity-50')}>
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Check className="w-3.5 h-3.5" aria-hidden="true" />}Confirm {plural(n)}
      </button>
      {confirmed !== null && <button type="button" onClick={() => setCounting(false)} className="text-muted-foreground underline">cancel</button>}
      {error && <span role="alert" className="text-destructive">{error}</span>}
    </div>
  )
}
