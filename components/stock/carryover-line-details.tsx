'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronDown, ChevronRight, Pencil, Undo2 } from 'lucide-react'
import { putReceivedUnitBack } from '@/lib/stock-settle-actions'
import type { CarryoverLine } from '@/lib/stock-carryover'
import { cn } from '@/lib/utils'

const REASON: Record<string, string> = { cms: 'CMS', nwd: 'refused', postponed: 'postponed', leftover: 'not taken / handed back', client_item: "client's item (exchange / trade-in)" }

/**
 * One product row of the carry-over table, tappable: expands to the ORDERS behind the numbers
 * (who the unit was for, why it is still on the van, which next-round client needs one), each
 * with a link to correct that order on the contractor's behalf.
 */
export function CarryoverLineRow({ line: l, adjustBase, validation, mode = 'out' }: { line: CarryoverLine; adjustBase?: string; validation?: React.ReactNode; mode?: 'in' | 'out' }) {
  const [open, setOpen] = useState(false)
  // Settled vans replay a stored snapshot that may predate the drill-down fields.
  const heldRows = l.heldRows ?? []
  const needRows = l.needRows ?? []
  const deliveredRows = l.deliveredRows ?? []
  const receivedRows = l.receivedRows ?? []
  const router = useRouter()
  const [busy, start] = useTransition()
  const adjustHref = adjustBase ? (id: string) => `${adjustBase}${adjustBase.includes('?') ? '&' : '?'}focus=${id}` : undefined
  // Units from a round BEFORE the latest one on this line were almost always returned already and never ticked
  // (Hishaam's two 3 Nov humidifiers, 5 Nov): say so, so the storekeeper checks instead of counting them again.
  const latestDay = heldRows.reduce((m, h) => ((h.ref as { date?: string | null } | undefined)?.date ?? '') > m ? ((h.ref as { date?: string | null }).date as string) : m, '')
  const olderUnits = heldRows.filter((h) => { const d = (h.ref as { date?: string | null } | undefined)?.date; return d && latestDay && d < latestDay }).reduce((s, h) => s + Math.max(1, Number(h.qty) || 1), 0)
  const held = [l.held.cms && `${l.held.cms} cms`, l.held.nwd && `${l.held.nwd} refused`, l.held.postponed && `${l.held.postponed} postponed`, l.held.leftover && `${l.held.leftover} not taken`, l.held.client_item && `${l.held.client_item} client item`, olderUnits > 0 && `${olderUnits} from an earlier round - check`].filter(Boolean).join(' · ')
  const receivedQty = receivedRows.reduce((s, r) => s + Math.max(1, Number(r.qty) || 1), 0)
  if (mode === 'in') {
    // STOCK IN ON A PHONE: one card per product - name + why it is on the van, the numbers as chips, and the
    // Received / Missing buttons on their own full-width row (the 6-column table was unreadable at 390 px).
    return (
      <>
        <tr className={cn('border-t border-border/40', open && 'bg-muted/20')}>
          <td colSpan={6} className="py-2">
            <div className="flex items-start justify-between gap-2">
              <button type="button" onClick={() => setOpen((v) => !v)} className="text-left flex items-start gap-1 min-w-0" aria-expanded={open}>
                {open ? <ChevronDown className="w-3.5 h-3.5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : <ChevronRight className="w-3.5 h-3.5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                <span className="min-w-0">
                  <span className="font-medium text-sm text-foreground leading-tight block">{l.label}</span>
                  <span className="text-[11px] text-muted-foreground">{held}</span>
                </span>
              </button>
              <div className="flex shrink-0 gap-1 text-[11px] tabular-nums">
                <span className="rounded-md bg-muted/50 px-1.5 py-0.5">Van <b>{l.onHand}</b></span>
                {l.keep > 0 && <span className="rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-emerald-500">Keep <b>{l.keep}</b></span>}
                {l.toReturn > 0 && <span className="rounded-md bg-red-500/10 px-1.5 py-0.5 text-red-500">Back <b>{l.toReturn}</b></span>}
                {receivedQty > 0 && <span className="rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-emerald-500">In <b>{receivedQty}</b></span>}
              </div>
            </div>
            {validation && <div className="mt-2 flex justify-end">{validation}</div>}
          </td>
        </tr>
        {open && <DetailsRow />}
      </>
    )
  }
  return (
    <>
      <tr className={cn('border-t border-border/40', open && 'bg-muted/20')}>
        <td className="py-1.5 pr-2">
          <button type="button" onClick={() => setOpen((v) => !v)} className="text-left w-full flex items-start gap-1" aria-expanded={open}>
            {open ? <ChevronDown className="w-3 h-3 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : <ChevronRight className="w-3 h-3 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
            <span>
              <span className="font-medium text-foreground leading-tight block">{l.label}</span>
              <span className="text-[10px] text-muted-foreground">{held}</span>
            </span>
          </button>
        </td>
        <td className="text-right tabular-nums align-top pt-1.5">{l.onHand}</td>
        <td className="text-right tabular-nums align-top pt-1.5">{l.needed}</td>
        <td className="text-right tabular-nums text-emerald-500 align-top pt-1.5">{l.keep || ''}</td>
        <td className="text-right tabular-nums text-red-500 font-semibold align-top pt-1.5">
          {validation
            ? <span className="inline-flex flex-col items-end gap-0.5">{l.toReturn || ''}{validation}</span>
            : l.toReturn
              ? l.toReturn
              : receivedRows.length > 0
                ? <span className="text-[10px] font-normal text-emerald-500">{receivedRows.reduce((s, r) => s + Math.max(1, Number(r.qty) || 1), 0)} received</span>
                : ''}
        </td>
        <td className="text-right tabular-nums text-sky-500 font-semibold align-top pt-1.5">{l.toIssue || ''}</td>
      </tr>
      {open && <DetailsRow />}
    </>
  )
  function DetailsRow() {
    return (
        <tr className="bg-muted/20">
          <td colSpan={6} className="pb-2 pl-5 pr-2">
            {deliveredRows.length > 0 && (
              <div className="mt-1">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Delivered last round ({l.delivered ?? deliveredRows.length})</p>
                <ul className="divide-y divide-border/30">
                  {deliveredRows.map((d, i) => (
                    <li key={i} className="py-1 flex items-start justify-between gap-2 text-[11px]">
                      <span className="min-w-0">
                        <span className="font-medium">{Number(d.qty) > 1 ? `${d.qty} × ` : ''}{d.ref?.customer ?? '—'}</span>
                        <span className="text-muted-foreground"> · {d.ref?.payment ?? 'no payment'}{d.ref?.amount != null ? ` Rs ${d.ref.amount.toLocaleString()}` : ''}{d.ref?.orderCode ? ` · ${d.ref.orderCode}` : ''}</span>
                        {d.ref?.note && <span className="block text-muted-foreground truncate">{d.ref.note}</span>}
                      </span>
                      {adjustHref && d.ref?.deliveryId && <Link href={adjustHref(d.ref.deliveryId)} className="shrink-0 inline-flex items-center gap-1 text-sky-500"><Pencil className="w-3 h-3" aria-hidden="true" />Fix</Link>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {heldRows.length > 0 && (
              <div className="mt-1">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">On the van ({l.onHand})</p>
                <ul className="divide-y divide-border/30">
                  {heldRows.map((h, i) => (
                    <li key={i} className="py-1 flex items-start justify-between gap-2 text-[11px]">
                      <span className="min-w-0">
                        <span className="font-medium">{Number(h.qty) > 1 ? `${h.qty} × ` : ''}{h.ref?.customer ?? 'Leftover'}</span>
                        <span className="text-muted-foreground"> · {REASON[h.reason]}{h.ref?.orderCode ? ` · ${h.ref.orderCode}` : ''}{h.ref?.date ? ` · ${h.ref.date.slice(8)}/${h.ref.date.slice(5, 7)}` : ''}</span>
                        {h.ref?.note && <span className="block text-muted-foreground truncate">{h.ref.note}</span>}
                      </span>
                      {adjustHref && h.ref?.deliveryId && h.reason !== 'leftover' && (
                        <Link href={adjustHref(h.ref.deliveryId)} className="shrink-0 inline-flex items-center gap-1 text-sky-500"><Pencil className="w-3 h-3" aria-hidden="true" />Fix</Link>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {receivedRows.length > 0 && (
              <div className="mt-1.5">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Received by the store ({receivedRows.reduce((s, r) => s + Math.max(1, Number(r.qty) || 1), 0)})</p>
                <ul className="divide-y divide-border/30">
                  {receivedRows.map((r, i) => (
                    <li key={i} className="py-1 flex items-start justify-between gap-2 text-[11px]">
                      <span className="min-w-0">
                        <span className="font-medium">{Number(r.qty) > 1 ? `${r.qty} × ` : ''}{r.ref.customer ?? 'Leftover'}</span>
                        <span className="text-muted-foreground"> · {REASON[r.ref.reason ?? ''] ?? r.ref.reason ?? ''}{r.ref.orderCode ? ` · ${r.ref.orderCode}` : ''}{r.ref.at ? ` · ${new Date(r.ref.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
                      </span>
                      {adjustBase && (
                        <button type="button" disabled={busy} onClick={() => start(async () => { await putReceivedUnitBack(r.ref); router.refresh() })} className="shrink-0 inline-flex items-center gap-1 text-amber-500 disabled:opacity-50"><Undo2 className="w-3 h-3" aria-hidden="true" />Put back</button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {needRows.length > 0 && (
              <div className="mt-1.5">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Needed next round ({l.needed})</p>
                <ul className="divide-y divide-border/30">
                  {needRows.map((n, i) => (
                    <li key={i} className="py-1 text-[11px]"><span className="font-medium">{Number(n.qty) > 1 ? `${n.qty} × ` : ''}{n.ref?.customer ?? '—'}</span><span className="text-muted-foreground"> · {n.ref?.locality ?? ''}{n.ref?.orderCode ? ` · ${n.ref.orderCode}` : ''}</span></li>
                  ))}
                </ul>
              </div>
            )}
          </td>
        </tr>
    )
  }
}
