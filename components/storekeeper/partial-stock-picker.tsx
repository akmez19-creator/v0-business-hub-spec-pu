'use client'

import { useState } from 'react'
import { Check, Loader2, Minus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export interface PartialOrder { id: string; contractorId: string; contractorName: string; customer: string; qty: number; stockOut: boolean; noStock: boolean }

/**
 * Only part of a product is on the shelf: the storekeeper picks which contractors' clients get the units there
 * are. Picked orders are counted out; the others are reported "no stock" and roll to the next working day.
 */
export function PartialStockPicker({ product, orders, onApply }: { product: string; orders: PartialOrder[]; onApply: (giveIds: string[]) => Promise<void> }) {
  const [give, setGive] = useState<Set<string>>(() => new Set(orders.filter((o) => !o.noStock).map((o) => o.id)))
  const [busy, setBusy] = useState(false)

  const groups = new Map<string, { name: string; orders: PartialOrder[] }>()
  for (const o of orders) {
    if (!groups.has(o.contractorId)) groups.set(o.contractorId, { name: o.contractorName, orders: [] })
    groups.get(o.contractorId)!.orders.push(o)
  }
  const units = (list: PartialOrder[]) => list.reduce((n, o) => n + o.qty, 0)
  const givenUnits = units(orders.filter((o) => give.has(o.id)))
  const totalUnits = units(orders)
  const unchanged = orders.every((o) => (give.has(o.id) ? o.stockOut && !o.noStock : o.noStock))

  const setMany = (ids: string[], on: boolean) => setGive((prev) => { const next = new Set(prev); for (const id of ids) { if (on) next.add(id); else next.delete(id) } return next })
  const apply = async () => {
    setBusy(true)
    try { await onApply([...give]) } finally { setBusy(false) }
  }

  return (
    <fieldset className="mb-2 space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-2.5" disabled={busy}>
      <legend className="px-1 text-xs font-semibold text-amber-500">Only part in stock: who gets it?</legend>
      <p className="text-[11px] leading-relaxed text-muted-foreground">Tick the clients who get a unit. The others are marked no stock and move to the next working day.</p>
      {[...groups.entries()].map(([cid, g]) => {
        const ids = g.orders.map((o) => o.id)
        const on = g.orders.filter((o) => give.has(o.id))
        return (
          <div key={cid} className="rounded-lg bg-background/60 p-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold">{g.name} <span className="font-normal text-muted-foreground">· gets {units(on)} of {units(g.orders)}</span></p>
              <span className="flex gap-1">
                <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => setMany(ids, true)} aria-label={`${g.name}: give all ${product}`}>All</Button>
                <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => setMany(ids, false)} aria-label={`${g.name}: give no ${product}`}>None</Button>
              </span>
            </div>
            <ul className="mt-1.5 space-y-1">
              {g.orders.map((o) => {
                const picked = give.has(o.id)
                return (
                  <li key={o.id}>
                    <button type="button" role="checkbox" aria-checked={picked} onClick={() => setMany([o.id], !picked)} className={cn('flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs', picked ? 'bg-emerald-500/10' : 'bg-red-500/10')}>
                      <span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-md', picked ? 'bg-emerald-500 text-white' : 'bg-red-500/80 text-white')}>
                        {picked ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Minus className="h-3.5 w-3.5" aria-hidden="true" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{o.customer || 'Client'}{o.qty > 1 ? ` × ${o.qty}` : ''}</span>
                      <span className={cn('shrink-0 text-[10px] font-medium', picked ? 'text-emerald-500' : 'text-red-400')}>{picked ? 'gets it' : 'no stock'}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs" aria-live="polite">Giving <strong>{givenUnits}</strong> of {totalUnits} units · {totalUnits - givenUnits} no stock</p>
        <Button type="button" size="sm" className="h-9 text-xs" disabled={busy || unchanged} onClick={apply}>
          {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Check className="mr-1 h-3.5 w-3.5" aria-hidden="true" />}Apply
        </Button>
      </div>
    </fieldset>
  )
}
