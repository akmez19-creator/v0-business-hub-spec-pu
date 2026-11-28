import Link from 'next/link'
import { ChevronRight, CheckCircle2, Truck } from 'lucide-react'
import type { RiderCarryover } from '@/lib/stock-carryover-data'
import { cn } from '@/lib/utils'

/**
 * Storekeeper's evening queue: one line per van, tackled one at a time.
 * Tap a rider -> his own screen (carry-over table, Settle van, then the
 * returns to tick in). Settled vans drop to the bottom with a tick.
 */
export function VanQueue({ riders, hrefFor }: { riders: (RiderCarryover & { contractorId: string | null })[]; hrefFor: (r: RiderCarryover & { contractorId: string | null }) => string }) {
  const rows = [...riders].sort((a, b) => Number(!!a.settledAt) - Number(!!b.settledAt) || b.totals.onHand - a.totals.onHand)
  if (rows.length === 0) return null
  return (
    <section className="space-y-2" aria-labelledby="van-queue-heading">
      <div className="px-1">
        <h2 id="van-queue-heading" className="text-sm font-semibold flex items-center gap-2"><Truck className="w-4 h-4 text-amber-500" aria-hidden="true" />Vans to settle tonight</h2>
        <p className="text-xs text-muted-foreground mt-0.5">One rider at a time: open his van, settle keep / back / issue, then tick in what he hands you.</p>
      </div>
      <ul className="glass-card rounded-2xl divide-y divide-border/40 overflow-hidden">
        {rows.map((r) => (
          <li key={r.riderId}>
            <Link href={hrefFor(r)} className="flex items-center gap-3 px-3 py-2.5 active:bg-muted/40">
              <div className="min-w-0 flex-1">
                <p className={cn('text-sm font-semibold truncate', r.settledAt && 'text-muted-foreground')}>
                  {r.riderName}
                  {(r.unaccounted?.length ?? 0) > 0 && <span className="ml-1.5 rounded bg-red-500/15 px-1 text-[10px] font-medium text-red-600">{r.unaccounted!.length} unaccounted</span>}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {r.nothingAssigned ? 'not working next round — all back' : `next round ${r.targetDate.slice(8)}/${r.targetDate.slice(5, 7)} · needs ${r.totals.needed}`}
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs tabular-nums shrink-0">
                <span className="text-foreground"><span className="text-muted-foreground">{r.settledAt ? 'was on van' : 'van'}</span> {r.totals.onHand}</span>
                <span className="text-emerald-500"><span className="text-muted-foreground">keep</span> {r.totals.keep}</span>
                <span className={cn('font-semibold', r.settledAt && (r.validation?.pending ?? 0) === 0 ? 'text-emerald-500' : 'text-red-500')}><span className="text-muted-foreground font-normal">{r.settledAt && (r.validation?.pending ?? 0) === 0 ? 'received' : 'back'}</span> {r.totals.toReturn}</span>
                <span className="text-sky-500"><span className="text-muted-foreground">issue</span> {r.totals.toIssue}</span>
              </div>
              {r.settledAt ? <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" aria-label="Settled" /> : <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
