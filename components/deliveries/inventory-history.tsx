'use client'

import React from 'react'
import useSWR from 'swr'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { inventoryPurchases } from '@/app/dashboard/deliveries/inventory/actions'
import type { Product, ProductStock } from '@/lib/types'
import type { ApprovalLine } from '@/lib/inventory/count-history'
import { shelfStatus } from '@/lib/inventory/shelf-status'
import type { LoadReference } from '@/lib/stock/count-reference'

const dayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Indian/Mauritius', day: 'numeric', month: 'short', year: 'numeric' })
export function formatDay(day?: string | null) {
  return day ? dayFormat.format(new Date(day)) : 'Date unknown'
}

export type InventoryRound = {
  load: Record<string, LoadReference>
  issued: Record<string, number>
  unresolved: number
  unmatchedIssues: number
}

function Purchases({ productId }: { productId: string }) {
  const { data, error } = useSWR(['inventory-purchases', productId], () => inventoryPurchases(productId),
    { shouldRetryOnError: false, revalidateOnFocus: false })
  if (error) return <p role="alert">Purchase history unavailable. Reopen to retry.</p>
  if (!data) return <p role="status">Loading purchases…</p>
  if (!data.length) return <p>No linked purchases.</p>
  return <ul className="divide-y">
    {data.map(row => <li key={row.kind + row.id} className="flex justify-between gap-4 py-2">
      <div className="min-w-0 break-words">
        <div className="font-medium">{row.name || 'Original name unavailable'}</div>
        <div className="text-xs text-muted-foreground">{row.supplier || 'Supplier unknown'} · {formatDay(row.date)}</div>
      </div>
      <div className="shrink-0 text-right">
        <strong>{row.quantity ?? '—'} {row.unit}</strong>
        <div className="text-xs text-muted-foreground">{row.kind} · {row.status || 'Unknown stage'}</div>
      </div>
    </li>)}
  </ul>
}

export function ApprovedCounts({ rows }: { rows: ApprovalLine[] | null }) {
  if (!rows) return <p role="alert">Count history unavailable.</p>
  if (!rows.length) return <p>No approved counts yet.</p>
  return <table className="w-full text-left text-sm tabular-nums">
    <thead className="text-xs text-muted-foreground"><tr>
      <th className="py-2">Count day</th><th>Approved</th><th className="text-right">Before</th>
      <th className="text-right">Counted</th><th className="text-right">Change</th>
    </tr></thead>
    <tbody>{rows.map(line => {
      const diff = line.previous === null ? null : line.quantity - line.previous
      return <tr key={line.id} className="border-t">
        <td className="py-2">{formatDay(line.day)}</td><td>{formatDay(line.approved)}</td>
        <td className="text-right">{line.previous ?? '—'}</td>
        <td className="text-right font-semibold">{line.quantity}</td>
        <td className="text-right">{diff === null ? 'First' : (diff > 0 ? '+' : '') + diff}</td>
      </tr>
    })}</tbody>
  </table>
}

export function InventoryHistory({ product, history, stock, day, round, onClose }: {
  product: Product; history: ApprovalLine[] | null; stock: ProductStock | null
  day: string; round: InventoryRound | null; onClose: () => void
}) {
  const shelf = shelfStatus(product)
  const load = round?.load[product.id]
  const last = history?.[0]
  const changed = last && !product.has_variants && product.quantity !== last.quantity
  return <Dialog open onOpenChange={v => { if (!v) onClose() }}>
    <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{product.name}</DialogTitle>
        <DialogDescription>Stock history · Mauritius · {product.shelf_code || 'Shelf unset'}</DialogDescription>
      </DialogHeader>
      <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted/60 p-3 text-sm">
        {[
          ['In store on record', shelf.quantity ?? shelf.label],
          ['Incoming imports', stock?.chinaQty ?? '—'],
          ['Open order units', stock?.undeliveredQty ?? '—'],
        ].map(([key, value]) => <div key={key}><dt className="text-xs text-muted-foreground">{key}</dt>
          <dd className="mt-1 font-semibold tabular-nums">{value}</dd></div>)}
      </dl>
      <section className="space-y-2 text-sm">
        <h3 className="font-semibold">Approved counts</h3>
        {changed && <p className="text-amber-700 dark:text-amber-300">The recorded balance differs from the latest approved count. Check the shelf before relying on it.</p>}
        {product.has_variants && <p>These counts refer to the whole product. Check individual options in Edit product.</p>}
        <ApprovedCounts rows={history} />
      </section>
      <section className="space-y-2 border-t pt-3 text-sm">
        <h3 className="font-semibold">Storekeeper · {formatDay(day)}</h3>
        {round ? <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['Planned',load?.planned ?? 0],['Carried over',load?.carried ?? 0],
              ['Store issues',round.issued[product.id] ?? 0],['Still to issue',load?.stillToIssue ?? 0],
            ].map(([label,value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="font-semibold tabular-nums">{value}</dd></div>)}
          </dl>
          <p className="text-xs text-muted-foreground">Figures use the current round and order units. Store issues include handovers outside the plan. Count what remains on the shelf once.</p>
          {!!(round.unresolved || round.unmatchedIssues) && <p className="text-xs text-amber-700 dark:text-amber-300">Some round items could not be matched. Check the handover sheet.</p>}
        </> : <p>Today’s round is unavailable.</p>}
      </section>
      <section className="space-y-2 border-t pt-3 text-sm">
        <h3 className="font-semibold">Purchase history</h3>
        <p className="text-xs text-muted-foreground">Original supplier descriptions and quantities. Check any mismatched products. Earlier receipts may already be in a physical count.</p>
        <Purchases productId={product.id} />
      </section>
    </DialogContent>
  </Dialog>
}
