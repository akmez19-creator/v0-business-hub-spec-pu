import Link from 'next/link'
import { Suspense } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { roundCall } from '@/lib/confirmation-calls'
import { productLabel } from '@/lib/product-label'
import { loadAddressReviews } from '@/lib/dispatch-address'
import { canDispatchOrder } from '@/lib/stock/live-opening-rows'
import { loadDispatchReview } from '@/lib/stock/dispatch-review'
import { explainReview, reviewRound, type ChatFlag, type ReviewOrder } from '@/lib/stock/round-review'

type Props = {
  db: SupabaseClient
  date: string
  orders: ReviewOrder[]
  canReview: boolean
  readyReviews?: Awaited<ReturnType<typeof loadAddressReviews>>
}

type ListProps = Pick<Props, 'date' | 'canReview'> & {
  review: ReturnType<typeof reviewRound>
  holds: ReadonlyMap<string, string>
}

export function ExceptionList({ date, canReview, review, holds, flags }: ListProps & { flags?: ReadonlyMap<string, ChatFlag> }) {
  const items = review.excluded.map(o => ({
    o, ...explainReview(o, date, holds.has(o.id), flags?.get(o.id)),
  })).sort((a, b) => Number(b.urgent) - Number(a.urgent) || (a.o.order_code ?? '').localeCompare(b.o.order_code ?? ''))
  if (!items.length) return null
  const urgent = items.filter(item => item.urgent).length
  return (
    <details id="round-exceptions" className="scroll-mt-24 rounded-xl border border-amber-500/40 bg-amber-500/5 text-sm">
      <summary className="cursor-pointer rounded-xl px-3 py-2.5 font-semibold focus-visible:outline-2 focus-visible:outline-primary">
        <span className="text-amber-800 dark:text-amber-300">{items.length} outside assignment</span>
        <span className="ml-2 text-xs font-medium">{review.withoutRider} without a rider · {items.length - review.withoutRider} with a rider</span>
        {urgent > 0 && <span className="mt-1 block text-xs text-destructive">Priority review before dispatch · {urgent}</span>}
      </summary>
      <div className="space-y-2 px-3 pb-3">
        <p className="text-xs">Review each line before printing. An unassigned order can still be open.</p>
        {review.manual > 0 && <p className="text-xs">{review.manual} manually unassigned. Choose a rider in Assign day once cleared.</p>}
        {review.inPlan > 0 && <p className="text-xs font-medium">{review.inPlan} {review.inPlan === 1 ? 'unit already included' : 'units already included'} in Opening stock. Check the rider sheet before handover. Avoid a second withdrawal.</p>}
        <ul className="divide-y divide-border">
          {items.map(({ o, reasons, action, urgent, issued, inPlan }) => {
            const rider = Array.isArray(o.riders) ? o.riders[0] : o.riders
            const focus = encodeURIComponent(o.id)
            const href = canReview ? `/dashboard/inbox/confirmations?day=${date}&focus=${focus}` : `/dashboard/storekeeper/open-orders?focus=${focus}`
            return (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-3">
                <div className="min-w-0 flex-1 basis-60 space-y-1 break-words">
                  <p className="font-medium">{o.customer_name || 'Customer'} <span className="text-xs text-muted-foreground">{o.order_code}</span></p>
                  <p className="text-xs text-muted-foreground">{Math.max(1, Number(o.qty) || 1)} × {o.products || 'Product'} · {o.locality || 'Area missing'} · {o.rider_id ? rider?.name || 'Rider assigned' : 'Unassigned'}</p>
                  <p className={urgent ? 'text-xs font-semibold text-destructive' : 'text-xs font-semibold text-amber-800 dark:text-amber-300'}>{reasons.join(' · ')}</p>
                  <p className="text-xs">{action} {issued ? 'Check with the rider before any further issue.' : inPlan ? 'Already in Opening stock.' : ''}</p>
                </div>
                <Link prefetch={false} href={href} className="inline-flex min-h-10 items-center text-xs font-semibold underline underline-offset-4" aria-label={`Review ${o.order_code || o.customer_name}`}>
                  {canReview ? 'Review call' : 'Calls & scheduling'}
                </Link>
              </li>
            )
          })}
        </ul>
      </div>
    </details>
  )
}

export function InPlanReview({ orders, flags, questions, date, canReview }: Pick<Props, 'orders' | 'date' | 'canReview'> & {
  flags: ReadonlyMap<string, ChatFlag>; questions: ReadonlyMap<string, string>
}) {
  const flagged = orders.filter(o => flags.has(o.id) && canDispatchOrder(o) && o.sales_type !== 'refund')
  if (!flagged.length) return null
  return (
    <details open className="rounded-xl border border-destructive/40 bg-destructive/5 text-sm">
      <summary className="cursor-pointer rounded-xl px-3 py-2.5 font-semibold text-destructive focus-visible:outline-2 focus-visible:outline-primary">
        Check before handover · {flagged.length} already in Opening stock
      </summary>
      <div className="px-3 pb-2">
        <p className="text-xs">These orders are still counted. Check the latest agreement with Lead Desk before packing. Saving a correction updates the live total.</p>
        <ul className="divide-y divide-border">
          {flagged.map(o => {
            const rider = Array.isArray(o.riders) ? o.riders[0] : o.riders
            const { reasons, action, issued } = explainReview(o, date, false, flags.get(o.id))
            const focus = encodeURIComponent(o.id)
            const href = canReview ? `/dashboard/inbox/confirmations?day=${date}&focus=${focus}` : `/dashboard/storekeeper/open-orders?focus=${focus}`
            return <li key={o.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
              <div className="min-w-0 flex-1 basis-60 space-y-1 break-words">
                <p className="font-medium">{o.customer_name || 'Customer'} · {o.order_code} · {rider?.name || 'Unassigned'}</p>
                <p className="text-xs">{o.qty} × {productLabel(o)} · {o.locality}</p>
                <p className="text-xs font-semibold text-destructive">{reasons.join(' · ')}</p>
                <p className="text-xs">{issued ? 'Contact the rider before any further issue.' : action}</p>
                {questions.has(o.id) && <p className="text-xs">{questions.get(o.id)}</p>}
              </div>
              <Link prefetch={false} href={href} aria-label={`Review ${o.order_code || o.customer_name}`} className="inline-flex min-h-11 items-center text-xs font-medium underline underline-offset-4">
                {canReview ? 'Review call' : 'Calls & scheduling'}
              </Link>
            </li>
          })}
        </ul>
      </div>
    </details>
  )
}

async function WithChatHints({ db, orders, ...props }: ListProps & Pick<Props, 'db' | 'orders'>) {
  const { flags, questions, unavailable } = await loadDispatchReview(db, orders.filter(o => o.sales_type !== 'refund').map(order => {
    const call = roundCall(order)
    return { ...order, wrongNumberAt: call?.outcome === 'wrong_number' ? call.called_at : null }
  }))
  const excludedIds = new Set(props.review.excluded.map(o => o.id))
  return <>
    <InPlanReview orders={orders.filter(o => !excludedIds.has(o.id))} date={props.date} canReview={props.canReview} flags={flags} questions={questions} />
    <ExceptionList {...props} flags={flags} />
    {unavailable && <p role="status" className="text-xs">Some linked chats or packs could not be checked. Review them with Lead Desk before loading.</p>}
  </>
}

export async function RoundExceptions({ db, orders, date, canReview, readyReviews }: Props) {
  // Assign day already checked all eligible rows. Review the remainder as well
  // so a missing call cannot conceal an address hold.
  const remaining = readyReviews ? orders.filter(o => !canDispatchOrder(o)) : orders
  const extra = await loadAddressReviews(db, remaining, date)
  const holds = new Map([...(readyReviews?.holds ?? []), ...extra.holds])
  const review = reviewRound(orders, date, holds)
  const props = { review, date, canReview, holds }
  return <>
    <p className="text-xs font-medium">{review.assigned} assigned · {review.toAssign} ready to assign · {review.excluded.length} outside assignment</p>
    {(readyReviews?.unavailable || extra.unavailable) && <p role="status" className="text-xs text-amber-800 dark:text-amber-300">Address checks incomplete. Check with Lead Desk before printing.</p>}
    {orders.length > 0 && <Suspense fallback={<><ExceptionList {...props} /><p role="status" className="text-xs">Checking linked chats and pack totals…</p></>}>
      <WithChatHints db={db} orders={orders} {...props} />
    </Suspense>}
  </>
}
