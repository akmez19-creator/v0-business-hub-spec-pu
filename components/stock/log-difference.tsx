'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { AlertTriangle, Check, Loader2, Pin, X } from 'lucide-react'
import { cn } from '@/lib/utils'

const KINDS: { value: string; label: string }[] = [
  { value: 'short', label: 'Short - fewer than needed' },
  { value: 'over', label: 'Over - more than needed' },
  { value: 'wrong_box', label: 'Put in the wrong contractor\'s box' },
  { value: 'wrong_product', label: 'Wrong product taken' },
  { value: 'damaged', label: 'Damaged / unsellable' },
  { value: 'other', label: 'Other' },
]

/**
 * PIN A DIFFERENCE (owner, 10 Nov): after the van is taken out, log in a few taps what did not match - the
 * product, what was needed, what was really there, what kind of mistake - so the pattern page can find what
 * keeps going wrong (which product, which box, which day).
 */
export function LogDifference({ day, stage, contractorId, contractorName, products }: { day: string; stage: 'issue' | 'return'; contractorId: string; contractorName: string; products: { name: string; qty: number }[] }) {
  const [open, setOpen] = useState(false)
  const [product, setProduct] = useState(products[0]?.name ?? '')
  const expectedOf = (name: string) => products.find((p) => p.name === name)?.qty ?? 0
  const [actual, setActual] = useState<string>('')
  const [kind, setKind] = useState('short')
  const [note, setNote] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const save = () => start(async () => {
    setError(''); setDone(null)
    const expected = expectedOf(product)
    const res = await fetch('/api/stock/discrepancy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ day, stage, contractorId, product, expected, actual: actual === '' ? null : Number(actual), kind, note }) })
    const json = (await res.json().catch(() => ({}))) as { error?: string }
    if (!res.ok) { setError(json.error ?? `Could not save (${res.status})`); return }
    setDone(`${product}: ${KINDS.find((k) => k.value === kind)?.label.split(' - ')[0] ?? kind}${actual !== '' ? ` (${actual} instead of ${expected})` : ''} logged for ${contractorName}`)
    setActual(''); setNote('')
  })
  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-t border-border/50 bg-amber-500/5">
        <p className="text-[11px] text-muted-foreground">Something did not match while taking this van out?</p>
        <div className="flex items-center gap-2">
          <Link href="/dashboard/storekeeper/differences" className="text-[11px] text-muted-foreground underline">patterns</Link>
          <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-500/60 px-2 text-[11px] font-medium text-amber-500"><Pin className="w-3.5 h-3.5" aria-hidden="true" />Log a difference</button>
        </div>
        {done && <p role="status" className="basis-full text-[11px] text-emerald-500">{done}</p>}
      </div>
    )
  }
  return (
    <div className="px-4 py-3 border-t border-border/50 bg-amber-500/5 space-y-2">
      <div className="flex items-center justify-between">
        <p className="inline-flex items-center gap-1 text-xs font-semibold text-amber-500"><AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />Difference on {contractorName}&apos;s {stage === 'issue' ? 'stock out' : 'returns'}</p>
        <button type="button" onClick={() => setOpen(false)} className="p-1 text-muted-foreground" aria-label="Close"><X className="w-4 h-4" aria-hidden="true" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <select value={product} onChange={(e) => setProduct(e.target.value)} className="col-span-2 h-9 rounded-lg border border-border bg-background px-2 text-sm" aria-label="Product">
          {products.map((p) => <option key={p.name} value={p.name}>{p.name} (needed {p.qty})</option>)}
        </select>
        <input value={actual} onChange={(e) => setActual(e.target.value)} type="number" inputMode="numeric" min={0} placeholder={`really ${expectedOf(product)}?`} className="h-9 rounded-lg border border-border bg-background px-2 text-sm" aria-label="Units actually there" />
        <select value={kind} onChange={(e) => setKind(e.target.value)} className="h-9 rounded-lg border border-border bg-background px-2 text-sm" aria-label="Kind of difference">
          {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </div>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note - e.g. found in Hishaam's box, label torn, two look-alikes" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" aria-label="Note" />
      <div className="flex items-center justify-end gap-2">
        {error && <p role="alert" className="mr-auto text-[11px] text-destructive">{error}</p>}
        <button type="button" disabled={busy || !product} onClick={save} className={cn('inline-flex h-8 items-center gap-1 rounded-lg bg-amber-500 px-3 text-xs font-semibold text-black', busy && 'opacity-50')}>{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Check className="w-3.5 h-3.5" aria-hidden="true" />}Save difference</button>
      </div>
      {done && <p role="status" className="text-[11px] text-emerald-500">{done}</p>}
    </div>
  )
}
