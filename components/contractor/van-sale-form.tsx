'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, ShoppingBag, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { recordVanSale } from '@/lib/round-outcome-actions'
import { cn } from '@/lib/utils'

type Product = { id: string; name: string; price: number }

/**
 * NEW CLIENT BOUGHT FROM THE VAN (owner, 9 Nov): a sale without a prior order. Creates the delivered order for the
 * rider and day AND takes the unit off the van (leftover / CMS / postponed client's unit), so stock and money
 * reconcile - unlike a plain "delivered" row typed after the fact.
 */
export function VanSaleForm({ riders, products, localities, roundDate, defaultRiderId }: { riders: { id: string; name: string }[]; products: Product[]; localities: string[]; roundDate: string; defaultRiderId?: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [riderId, setRiderId] = useState(defaultRiderId ?? riders[0]?.id ?? '')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [locality, setLocality] = useState('')
  const [query, setQuery] = useState('')
  const [qty, setQty] = useState('1')
  const [amount, setAmount] = useState('')
  const [payment, setPayment] = useState<'cash' | 'juice' | 'bank'>('cash')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const product = products.find((p) => p.name.toLowerCase() === query.trim().toLowerCase()) ?? null
  const matches = query.trim().length >= 2 && !product ? products.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8) : []
  const locMatches = locality.trim().length >= 2 && !localities.some((l) => l.toLowerCase() === locality.trim().toLowerCase()) ? localities.filter((l) => l.toLowerCase().includes(locality.trim().toLowerCase())).slice(0, 6) : []
  const pick = (p: Product) => { setQuery(p.name); setAmount(String(p.price * (Number(qty) || 1))) }
  const reset = () => { setName(''); setPhone(''); setLocality(''); setQuery(''); setQty('1'); setAmount(''); setPayment('cash'); setNote(''); setError('') }
  const save = () => start(async () => {
    setError(''); setDone(null)
    if (!product) { setError('Pick the product from the list'); return }
    const r = await recordVanSale({ riderId, roundDate, customerName: name, phone, locality, productId: product.id, qty: Number(qty) || 1, amount: Number(amount), payment, note })
    if ('error' in r && r.error) { setError(r.error); return }
    const ok = r as { orderCode?: string; unitsTakenFromVan?: number; unitsUnmatched?: number }
    setDone(`${ok.orderCode} saved - ${ok.unitsTakenFromVan ?? 0} unit${(ok.unitsTakenFromVan ?? 0) === 1 ? '' : 's'} taken off the van${ok.unitsUnmatched ? ` · ${ok.unitsUnmatched} not found on the van (check the load)` : ''}`)
    reset()
    router.refresh()
  })

  if (!open) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-border/70 px-3 py-2">
        <p className="text-xs text-muted-foreground">Someone bought from the van without an order?</p>
        <Button type="button" size="sm" variant="outline" className="h-8 text-xs" onClick={() => setOpen(true)}><ShoppingBag className="w-3.5 h-3.5 mr-1" aria-hidden="true" />New client sale</Button>
      </div>
    )
  }
  return (
    <div className="glass-card rounded-xl p-3 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">New client bought from the van</p>
        <button type="button" onClick={() => setOpen(false)} className="p-1 rounded-md text-muted-foreground" aria-label="Close"><X className="w-4 h-4" aria-hidden="true" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <select value={riderId} onChange={(e) => setRiderId(e.target.value)} className="h-9 rounded-lg border border-border bg-background px-2 text-sm" aria-label="Rider">
          {riders.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Client name" className="h-9 rounded-lg border border-border bg-background px-2 text-sm" aria-label="Client name" />
        <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone (optional)" inputMode="tel" className="h-9 rounded-lg border border-border bg-background px-2 text-sm" aria-label="Phone" />
        <div className="relative">
          <input value={locality} onChange={(e) => setLocality(e.target.value)} placeholder="Locality (optional)" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" aria-label="Locality" />
          {locMatches.length > 0 && <ul className="absolute z-10 mt-1 w-full rounded-lg border border-border bg-popover text-sm shadow">{locMatches.map((l) => <li key={l}><button type="button" className="w-full px-2 py-1.5 text-left hover:bg-muted" onClick={() => setLocality(l)}>{l}</button></li>)}</ul>}
        </div>
      </div>
      <div className="relative">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Product (type to search)" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" aria-label="Product" />
        {matches.length > 0 && <ul className="absolute z-10 mt-1 w-full rounded-lg border border-border bg-popover text-sm shadow">{matches.map((p) => <li key={p.id}><button type="button" className="flex w-full justify-between px-2 py-1.5 text-left hover:bg-muted" onClick={() => pick(p)}><span>{p.name}</span><span className="text-muted-foreground">Rs {p.price}</span></button></li>)}</ul>}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <input value={qty} onChange={(e) => { setQty(e.target.value); if (product) setAmount(String(product.price * (Number(e.target.value) || 1))) }} type="number" min={1} className="h-9 rounded-lg border border-border bg-background px-2 text-sm" aria-label="Quantity" />
        <input value={amount} onChange={(e) => setAmount(e.target.value)} type="number" placeholder="Rs taken" className="h-9 rounded-lg border border-border bg-background px-2 text-sm" aria-label="Amount taken" />
        <div className="flex gap-1">
          {(['cash', 'juice', 'bank'] as const).map((p) => <button key={p} type="button" onClick={() => setPayment(p)} className={cn('flex-1 rounded-lg border text-xs capitalize', payment === p ? 'border-primary bg-primary/15 text-primary' : 'border-border')}>{p}</button>)}
        </div>
      </div>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" aria-label="Note" />
      <p className="text-[11px] text-muted-foreground">The unit is taken off the van automatically (a leftover, a CMS unit or a postponed client&apos;s unit of this product), so the day&apos;s returns and stock stay right.</p>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {done && <p className="text-xs text-emerald-500">{done}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
        <Button type="button" size="sm" disabled={pending || !name.trim() || !product} onClick={save}>{pending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : 'Save sale'}</Button>
      </div>
    </div>
  )
}
