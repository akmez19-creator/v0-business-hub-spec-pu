import { Card, CardContent } from '@/components/ui/card'
import { ArrowDownToLine, ArrowUpFromLine, PackageCheck, Truck } from 'lucide-react'
import type { RiderCarryover } from '@/lib/stock-carryover-data'
import { shortDate } from '@/lib/van-stock'
import { SettleVanButton } from './settle-van-button'
import { ReceiveAllButton } from './receive-all-button'
import { CarryoverLineRow } from './carryover-line-details'
import { LineValidation } from './line-validation'

/**
 * "Stock left on the van vs next round" - ONE component for rider, contractor
 * and storekeeper so the three never disagree about what to keep, hand back
 * or issue. Server-renderable (no hooks).
 */
export function CarryoverPanel({
  riders,
  heading = 'Stock left vs next round',
  showRiderName = true,
  canSettle = false,
  mode = 'out',
  adjustHref,
}: {
  riders: RiderCarryover[]
  heading?: string
  showRiderName?: boolean
  /** Storekeeper screens only: shows the "Settle van" control. */
  canSettle?: boolean
  /** 'in' = the storekeeper is counting returns IN: Received replaces Issue (issuing belongs to Stock Out). */
  mode?: 'in' | 'out'
  /** Base URL of the storekeeper's Adjust round for this rider; the row appends &focus=<orderId>. */
  adjustHref?: (rider: RiderCarryover) => string
}) {
  const withStock = riders.filter((r) => r.lines.length > 0)
  if (withStock.length === 0) return null

  return (
    <section className="space-y-3" aria-labelledby="carryover-heading">
      <div className="px-1">
        <h2 id="carryover-heading" className="text-sm font-semibold flex items-center gap-2">
          <Truck className="w-4 h-4 text-amber-500" aria-hidden="true" />
          {heading}
        </h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          Not delivered = still on the van. Units wanted by the next round stay on the van; the rest comes back; the store issues only what is missing.
        </p>
      </div>

      {withStock.map((r) => (
        <Card key={r.riderId} className="border-0 shadow-sm">
          <CardContent className="p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold truncate">
                {showRiderName ? r.riderName : 'Next round'}{' '}
                {r.openPrevious > 0
                  ? <span className="ml-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-500 align-middle">{r.openPrevious} result{r.openPrevious > 1 ? 's' : ''} of the last round still open - figures may change</span>
                  : <span className="ml-1 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-500 align-middle">results complete - ready to prepare</span>}{' '}
                <span className="font-normal text-muted-foreground">
                  {r.nothingAssigned ? '· nothing assigned yet — everything returns' : `· for ${shortDate(r.targetDate)}`}
                </span>
              </p>
              {r.settledAt ? (
                r.settledStale ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600 border border-amber-500/20 shrink-0" title={r.settledStale}>
                    Settled, then entries changed — re-check
                  </span>
                ) : (
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 border border-emerald-500/20 shrink-0">
                    Settled {new Date(r.settledAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                )
              ) : canSettle && r.nothingAssigned ? (
                <ReceiveAllButton riderId={r.riderId} riderName={r.riderName} roundDate={r.targetDate} units={r.totals.onHand} />
              ) : canSettle ? (
                <span className="flex flex-col items-end gap-1 shrink-0">
                  <SettleVanButton riderId={r.riderId} riderName={r.riderName} targetDate={r.targetDate} keep={r.totals.keep} back={r.totals.toReturn} issue={r.totals.toIssue} />
                  {r.totals.onHand > 0 && <ReceiveAllButton riderId={r.riderId} riderName={r.riderName} roundDate={r.targetDate} units={r.totals.onHand} assigned />}
                </span>
              ) : null}
            </div>
            {r.nothingAssigned && !r.settledAt && (
              <p className="text-[11px] rounded-lg px-2 py-1.5 bg-sky-500/10 text-sky-600 border border-sky-500/20">
                Not assigned on {shortDate(r.targetDate)}: the WHOLE van comes back ({r.totals.onHand} units). 1 count the van · 2 mark any product he cannot find as Missing · 3 Received all. His later orders are issued fresh by the store on the day he works.
              </p>
            )}

            {(r.unaccounted?.length ?? 0) > 0 && (
              <div role="alert" className="text-[11px] rounded-lg px-2 py-1.5 bg-red-500/10 text-red-600 border border-red-500/20">
                <p className="font-semibold">{r.unaccounted!.length} unit{r.unaccounted!.length > 1 ? 's' : ''} from the last round not accounted for (not delivered, not on the van, not received):</p>
                <ul className="mt-0.5 list-disc pl-4">
                  {r.unaccounted!.map((u, i) => <li key={i}>{u.customer} · {u.product} · {u.orderCode} ({u.status})</li>)}
                </ul>
                <p className="mt-0.5">Check with the rider, then fix the entry with Adjust round.</p>
              </div>
            )}
            {r.settledAt && r.validation && r.totals.toReturn > 0 && (
              <p className={`text-[11px] rounded-lg px-2 py-1 ${r.validation.pending === 0 ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'}`}>
                {r.validation.pending === 0
                  ? `All ${r.totals.toReturn} returning units counted in.`
                  : `Count the returns in on each line (Received / Missing): ${r.validation.pending} of ${r.totals.toReturn} units still to tick (${r.validation.products} products).`}
              </p>
            )}
            <div className="grid grid-cols-4 gap-1.5 text-center">
              <Stat label="On van" value={r.totals.onHand} tone="text-foreground" />
              <Stat label="Keep" value={r.totals.keep} tone="text-emerald-500" icon={<PackageCheck className="w-3 h-3" aria-hidden="true" />} />
              <Stat label="Return" value={r.totals.toReturn} tone="text-red-500" icon={<ArrowDownToLine className="w-3 h-3" aria-hidden="true" />} />
              {mode === 'in'
                ? <Stat label="Received" value={r.lines.reduce((s, l) => s + (l.receivedRows ?? []).reduce((x, rr) => x + Math.max(1, Number(rr.qty) || 1), 0), 0)} tone="text-emerald-500" icon={<ArrowDownToLine className="w-3 h-3" aria-hidden="true" />} />
                : <Stat label="Issue" value={r.totals.toIssue} tone="text-sky-500" icon={<ArrowUpFromLine className="w-3 h-3" aria-hidden="true" />} />}
            </div>

            <table className="w-full text-xs">
              <thead className={mode === 'in' ? 'sr-only' : undefined}>
                <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th scope="col" className="text-left font-medium py-1">Product</th>
                  <th scope="col" className="text-right font-medium py-1 w-12">Van</th>
                  <th scope="col" className="text-right font-medium py-1 w-12">Need</th>
                  <th scope="col" className="text-right font-medium py-1 w-12 text-emerald-500">Keep</th>
                  <th scope="col" className="text-right font-medium py-1 w-12 text-red-500">Back</th>
                  {mode === 'in' ? <th scope="col" className="text-right font-medium py-1 w-14 text-emerald-500">Received</th> : <th scope="col" className="text-right font-medium py-1 w-12 text-sky-500">Issue</th>}
                </tr>
              </thead>
              <tbody>
                {/* Client items (exchange / trade-in / refund goods coming back) are handled FIRST (owner, 5 Nov). */}
                {[...r.lines].sort((a, b) => (mode === 'in' ? ((b.held.client_item ?? 0) > 0 ? 1 : 0) - ((a.held.client_item ?? 0) > 0 ? 1 : 0) : 0)).filter((l) => mode !== 'in' || l.onHand > 0 || (l.receivedRows ?? []).length > 0).map((l) => (
                  <CarryoverLineRow
                    key={l.key}
                    line={l}
                    mode={mode}
                    adjustBase={adjustHref ? adjustHref(r) : undefined}
                    validation={canSettle && l.toReturn > 0 ? <LineValidation riderId={r.riderId} productKey={l.key} pending={r.settledAt ? (r.pendingByKey?.[l.key] ?? 0) : l.toReturn} expected={l.toReturn} /> : undefined}
                  />
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ))}
    </section>
  )
}

function Stat({ label, value, tone, icon }: { label: string; value: number; tone: string; icon?: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-muted/40 py-1.5">
      <p className={`text-base font-bold tabular-nums ${tone} flex items-center justify-center gap-1`}>{icon}{value}</p>
      <p className="text-[9px] text-muted-foreground">{label}</p>
    </div>
  )
}
