import Link from 'next/link'
import { ArrowUpRight, ChevronDown, ClipboardList } from 'lucide-react'
import { confirmationCallTime } from '@/lib/confirmation-calls'
import type { CancellationCase, CancellationSummary } from '@/lib/cancellation-review'
import { cn } from '@/lib/utils'

export function CancellationReasons({ summary, compact = false }: { summary: CancellationSummary; compact?: boolean }) {
  const reasons = compact ? summary.reasons.slice(0, 3) : summary.reasons
  if (!reasons.length) return null
  return (
    <ul aria-label="Recorded cancellation reasons" className={cn('flex flex-col gap-1', !compact && 'divide-y divide-border')}>
      {reasons.map(reason => (
        <li key={reason.label} className={cn('flex items-baseline justify-between gap-3 text-sm', !compact && 'py-2')}>
          <span className="min-w-0">{reason.label}</span>
          <span className="shrink-0 text-right tabular-nums"><strong>{reason.total}</strong>{!compact && <span className="ml-2 text-xs text-muted-foreground">{reason.open} open</span>}</span>
        </li>
      ))}
      {compact && summary.reasons.length > reasons.length && <li className="text-xs text-muted-foreground">{summary.reasons.length - reasons.length} more reason categories in the review</li>}
    </ul>
  )
}

export function CancellationEvidence({ cases }: { cases: CancellationCase[] }) {
  const groups = [
    { title: 'Still open after a cancelled call', rows: cases.filter(row => row.open), expanded: true },
    { title: 'Cancelled in the system', rows: cases.filter(row => row.done), expanded: false },
    { title: 'Cancelled call with another delivery result', rows: cases.filter(row => !row.open && !row.done), expanded: false },
  ]
  return (
    <section aria-labelledby="cancellation-evidence" className="flex flex-col gap-3">
      <h2 id="cancellation-evidence" className="flex items-center gap-2 text-base font-semibold"><ClipboardList className="size-4" aria-hidden="true" /> Order evidence</h2>
      {groups.filter(group => group.rows.length > 0).map(group => (
        <details key={group.title} open={group.expanded} className="group rounded-xl border border-border bg-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <span>{group.title} <span className="ml-1 tabular-nums text-muted-foreground">({group.rows.length})</span></span>
            <ChevronDown className="size-4 shrink-0 group-open:rotate-180" aria-hidden="true" />
          </summary>
          <ul className="divide-y divide-border border-t border-border">
            {group.rows.map(row => <CancellationOrderEvidence key={row.id} row={row} />)}
          </ul>
        </details>
      ))}
      {!cases.length && <p className="text-sm text-muted-foreground">No cancelled orders or cancelled call results for this delivery date.</p>}
    </section>
  )
}

function CancellationOrderEvidence({ row }: { row: CancellationCase }) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-mono text-xs font-semibold">{row.code ?? 'Order without a code'}</span>
        <span className="text-xs font-medium capitalize text-muted-foreground">{row.status}{row.rider ? ` · ${row.rider}` : row.assigned ? ' · Rider linked' : ''}</span>
      </div>
      {row.product && <p className="break-words">{row.product}</p>}
      <p><strong>{row.reasonLabel}</strong>{row.source && <span className="text-xs text-muted-foreground"> · {row.source}</span>}</p>
      {row.open && <p className="text-xs text-muted-foreground">{row.handoverFlag ? 'Verify handover with Dispatch before changing this order.' : 'Review with Dispatch before this order is loaded or printed.'}{row.noStock && ' Also flagged for stock check.'}</p>}
      <details>
        <summary className="w-fit cursor-pointer rounded text-xs font-medium text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Recorded details{row.code ? ` for ${row.code}` : ''}</summary>
        <div className="mt-2 flex flex-col gap-1 break-words border-l border-border pl-3 text-xs text-muted-foreground">
          {row.calledAt && <p>Cancellation call: {confirmationCallTime(row.calledAt)}{row.callReason ? ` · ${row.callReason}` : ''}</p>}
          {row.callNote && <p>Call note: {row.callNote}</p>}
          {row.cancelledAt && <p>Order cancelled: {confirmationCallTime(row.cancelledAt)}</p>}
          {row.orderReason && <p>Saved order reason: {row.orderReason}</p>}
          {row.open && <p>Handover signals: {[
            row.printed && 'on a printed sheet for this date',
            row.stockMarked && `stock tick${row.stockMarkedAt ? ` recorded ${confirmationCallTime(row.stockMarkedAt)}` : ''}`,
            row.pickedUp && 'pickup recorded',
          ].filter(Boolean).join(' · ') || 'no print, stock tick or pickup recorded'}.</p>}
          <Link prefetch={false} href={`/dashboard/deliveries/all?order=${encodeURIComponent(row.id)}`} className="inline-flex w-fit items-center gap-1 rounded font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Open in All Deliveries <ArrowUpRight className="size-3" aria-hidden="true" /></Link>
        </div>
      </details>
    </li>
  )
}
