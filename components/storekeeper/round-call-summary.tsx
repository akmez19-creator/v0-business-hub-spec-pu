import Link from 'next/link'
import { PhoneCall } from 'lucide-react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { summarizeRoundCalls } from '@/lib/confirmation-calls'
import { canPlanRoundStock, hasRoundIssue, isCallExcludedFromRound, ROUND_ASSIGNABLE_STATUSES, ROUND_DISPATCH_FIELDS, type RoundDispatchOrder } from '@/lib/stock/live-opening-rows'

type SummaryOrder = RoundDispatchOrder & { qty: number | null; rider_id: string | null; riders: { name: string } | { name: string }[] | null }

export async function RoundCallSummary({ db, date, canReview }: { db: SupabaseClient; date: string; canReview: boolean }) {
  const orders: SummaryOrder[] = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from('deliveries').select(`id, qty, rider_id, riders(name), stock_out, stock_out_at, replacement_from_van, reschedule_stock_mode, delivery_date, rescheduled_to, ${ROUND_DISPATCH_FIELDS}`)
      .eq('active_date', date).in('status', ROUND_ASSIGNABLE_STATUSES).or('sales_type.is.null,sales_type.neq.refund')
      .order('id').range(offset, offset + 499)
    if (error) {
      return <p role="status" className="rounded-xl border border-border bg-card p-3 text-sm">Could not check call status. Check with Lead Desk before loading or printing.</p>
    }
    orders.push(...(data ?? []) as SummaryOrder[])
    if ((data?.length ?? 0) < 500) break
  }
  if (!orders.length) return null
  const calls = summarizeRoundCalls(orders)
  const byRider = new Map<string, { name: string; orders: number; units: number }>()
  let issuedForReview = 0
  for (const order of orders) {
    if (order.rider_id && isCallExcludedFromRound(order) && hasRoundIssue(order, date)) issuedForReview++
    if (!canPlanRoundStock(order)) continue
    const rider = Array.isArray(order.riders) ? order.riders[0] : order.riders
    const key = order.rider_id ?? ''
    const entry = byRider.get(key) ?? { name: rider?.name ?? (key ? 'Unknown rider' : 'Unassigned'), orders: 0, units: 0 }
    entry.orders++
    entry.units += Math.max(1, Number(order.qty) || 1)
    byRider.set(key, entry)
  }
  return (
    <section aria-label="Confirmation calls for this round" className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><PhoneCall className="size-4 text-primary" aria-hidden="true" /> Confirmation calls for this round</h2>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <li><strong className="text-foreground">{calls.confirmed}</strong> confirmed{calls.alreadyCalled > 0 ? ` (${calls.alreadyCalled} already called)` : ''}</li>
        <li><strong className="text-foreground">{calls.notLogged}</strong> not logged</li>
        <li><strong className="text-foreground">{calls.retry}</strong> follow-up</li>
        <li><strong className="text-foreground">{calls.wrongNumber}</strong> wrong number</li>
      </ul>
      {byRider.size > 0 && <details className="rounded-lg border border-border px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium">Confirmed orders and units by rider</summary>
        <table className="mt-2 w-full text-left text-xs">
          <thead className="text-muted-foreground"><tr><th scope="col" className="pb-1 font-medium">Rider</th><th scope="col" className="pb-1 text-right font-medium">Order lines</th><th scope="col" className="pb-1 text-right font-medium">Units</th></tr></thead>
          <tbody>{[...byRider.entries()].sort(([a, x], [b, y]) => Number(!a) - Number(!b) || x.name.localeCompare(y.name)).map(([id, rider]) => (
            <tr key={id} className="border-t border-border"><th scope="row" className="py-1.5 font-medium">{rider.name}</th><td className="text-right tabular-nums">{rider.orders}</td><td className="text-right tabular-nums">{rider.units}</td></tr>
          ))}</tbody>
        </table>
        <p className="mt-2 text-xs text-muted-foreground">No-stock lines are excluded. One customer stop may have several order lines.</p>
      </details>}
      {calls.cancelled > 0 && <p className="text-sm font-medium text-destructive">{calls.cancelled} {calls.cancelled === 1 ? 'cancellation needs' : 'cancellations need'} Dispatch review.</p>}
      {issuedForReview > 0 && <p className="text-sm font-medium text-destructive">{issuedForReview} {issuedForReview === 1 ? 'already-issued order needs' : 'already-issued orders need'} call review. Keep the stock recorded and check with Dispatch before delivery.</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {canReview ? <>
          <Link href={`/dashboard/inbox/confirmations?day=${date}`} className="font-medium text-foreground underline underline-offset-4">Review calls</Link>
          {calls.cancelled > 0 && <Link href={`/dashboard/deliveries/cancellations?day=${date}`} className="font-medium text-foreground underline underline-offset-4">Review cancellations</Link>}
        </> : <Link href="/dashboard/storekeeper/open-orders" className="font-medium text-foreground underline underline-offset-4">Calls &amp; scheduling</Link>}
        <span>New stock is planned only for orders confirmed for this date. Call-review orders are not on new rider sheets; stock already issued is tracked separately.</span>
      </div>
    </section>
  )
}
