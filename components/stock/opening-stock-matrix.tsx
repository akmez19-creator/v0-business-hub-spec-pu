import type { ReactNode } from 'react'
import Link from 'next/link'
import { ChevronLeft, ChevronRight, Grid3x3 } from 'lucide-react'
import { pickDisplayLabel, returnMergeKey } from '@/lib/returns-merge'
import { muToday } from '@/lib/business-date'

import type { OpeningRow } from '@/lib/stock/opening-stock'

const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
// UTC arithmetic on purpose: local midnight + toISOString() lands on the PREVIOUS day in any browser east of UTC
// (Mauritius is UTC+4), so "next day" from Mon 9 Nov resolved to Mon 9 Nov again (owner, 9 Nov).
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }

/**
 * Products x riders, units in the cells, named as on the AD list - the storekeeper's loading sheet and the
 * riders' "what am I carrying" reference. Pure render: the page passes the day's order rows.
 */
export function OpeningStockMatrix({ date, rows, basePath, riderFilter, compact = false, printedAt = null, noStockAction }: { date: string; rows: OpeningRow[]; basePath: string; riderFilter?: string[]; /** Embedded in another screen (Stock Out): no own date header. */ compact?: boolean; /** A day that is over: the rows are the printed sheets, last printed at this time. */ printedAt?: string | null; noStockAction?: (productKey: string, label: string, count: number) => ReactNode }) {
  const historical = date < muToday()
  const riderRows = historical || printedAt ? rows : rows.filter((row) => !row.noStock)
  const riders = [...new Set(riderRows.map((r) => r.rider ?? '(unassigned)'))].filter((r) => !riderFilter || riderFilter.includes(r)).sort((a, b) => (a === '(unassigned)' ? 1 : b === '(unassigned)' ? -1 : a.localeCompare(b)))
  const byProduct = new Map<string, { labels: string[]; cells: Map<string, number>; van: Map<string, number>; priorIssues: Map<string, number>; total: number; noStock: number; vanTotal: number }>()
  for (const r of rows) {
    const rider = r.rider ?? '(unassigned)'
    if (riderFilter && !riderFilter.includes(rider)) continue
    const key = returnMergeKey(r.product)
    if (!byProduct.has(key)) byProduct.set(key, { labels: [], cells: new Map(), van: new Map(), priorIssues: new Map(), total: 0, noStock: 0, vanTotal: 0 })
    const p = byProduct.get(key)!
    p.labels.push(r.label)
    if (r.noStock) {
      p.noStock += r.qty
      if (!historical && !printedAt) continue
    }
    if (r.issuedWithoutCall) {
      p.priorIssues.set(rider, (p.priorIssues.get(rider) ?? 0) + r.qty)
      continue
    }
    p.cells.set(rider, (p.cells.get(rider) || 0) + r.qty)
    p.total += r.qty
    // Kept on the van at settlement: part of the load, but the store does not hand it over this morning.
    const k = r.vanQty != null ? Math.min(r.qty, r.vanQty) : r.fromVan ? r.qty : 0
    if (k > 0) { p.van.set(rider, (p.van.get(rider) || 0) + k); p.vanTotal += k }
  }
  const products = [...byProduct.entries()].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
  const colTotals = riders.map((rd) => products.reduce((s, [, p]) => s + (p.cells.get(rd) || 0), 0))
  const grand = products.reduce((s, [, p]) => s + p.total, 0)

  return (
    <div className={compact ? 'space-y-2' : 'space-y-3 pb-24'}>
      <div className="flex items-center justify-between gap-2">
        <h1 className={compact ? 'text-sm font-semibold flex items-center gap-2' : 'text-lg font-bold flex items-center gap-2'}><Grid3x3 className="w-4 h-4 text-primary" aria-hidden="true" />{compact ? 'Load - units per rider (van = already kept)' : 'Opening stock'}</h1>
        {!compact && <div className="flex items-center gap-1 text-sm">
          <Link href={`${basePath}?date=${addDays(date, -1)}`} aria-label="Previous day" className="p-1.5 rounded-lg hover:bg-muted"><ChevronLeft className="w-4 h-4" /></Link>
          <span className="font-medium">{fmtDay(date)}</span>
          <Link href={`${basePath}?date=${addDays(date, 1)}`} aria-label="Next day" className="p-1.5 rounded-lg hover:bg-muted"><ChevronRight className="w-4 h-4" /></Link>
        </div>}
      </div>
      {printedAt && <p className="text-xs text-muted-foreground">As printed: each rider&apos;s column is his sheet for this day, unit for unit (last printed {new Date(printedAt).toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}). It no longer changes. <span className="text-amber-500">No stock</span> = on the sheet but not loaded.</p>}
      {!historical && !printedAt && <p className="text-xs text-muted-foreground">Totals count only orders confirmed by phone for this delivery day. Units marked <strong>already issued</strong> without a call or <strong>no stock</strong> are shown separately. <span className="text-sky-500">Van</span> units are already with the rider.</p>}

      {products.length === 0 ? (
        <p className="text-sm text-muted-foreground py-8 text-center">{historical ? 'No orders on this day.' : 'No confirmed or previously issued orders to show.'}</p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="text-xs min-w-full">
            <thead className="sticky top-0 bg-card">
              <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
                <th scope="col" className="text-left font-medium px-3 py-2 sticky left-0 bg-card">Product (as on list)</th>
                {riders.map((rd) => <th key={rd} scope="col" className="text-right font-medium px-2 py-2 whitespace-nowrap">{rd}</th>)}
                <th scope="col" className="text-right font-semibold px-3 py-2">Total</th>
              </tr>
            </thead>
            <tbody>
              {products.map(([key, p]) => (
                <tr key={key} className="border-t border-border/40">
                  <td className="px-3 py-1.5 sticky left-0 bg-card">
                    <span className="font-medium text-foreground">{pickDisplayLabel(p.labels)}</span>
                    {p.noStock > 0 && (noStockAction?.(key, pickDisplayLabel(p.labels), p.noStock) ?? <span className="ml-1.5 text-[10px] text-amber-500">{p.noStock} no stock</span>)}
                  </td>
                  {riders.map((rd) => {
                    const units = p.cells.get(rd) ?? 0
                    const van = p.van.get(rd) ?? 0
                    const issued = p.priorIssues.get(rd) ?? 0
                    return <td key={rd} className={`text-right tabular-nums px-2 py-1.5 ${units ? 'text-foreground' : 'text-muted-foreground/30'}`}>
                      {units || (issued ? null : '·')}
                      {van > 0 && <span className="block text-[9px] text-sky-500 leading-none">{van} van</span>}
                      {issued > 0 && <span className="block whitespace-nowrap text-[10px] text-muted-foreground">{issued} already issued</span>}
                    </td>
                  })}
                  <td className="text-right tabular-nums font-semibold px-3 py-1.5">{p.total}{p.vanTotal > 0 && <span className="block text-[9px] font-normal text-sky-500 leading-none">{p.vanTotal} van · {p.total - p.vanTotal} store</span>}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-border font-semibold">
                <td className="px-3 py-2 sticky left-0 bg-card">Grand total</td>
                {colTotals.map((t, i) => <td key={riders[i]} className="text-right tabular-nums px-2 py-2">{t}</td>)}
                <td className="text-right tabular-nums px-3 py-2">{grand}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}
