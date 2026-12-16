import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowLeft, CalendarDays } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CancellationAiOverview } from '@/components/deliveries/cancellation-ai-overview'
import { CancellationEvidence, CancellationReasons } from '@/components/deliveries/cancellation-review'
import { SYSTEM_LIVE_FROM } from '@/lib/business-date'
import { dayLabel } from '@/lib/confirmation-calls'
import { CANCELLATION_REVIEW_PATH, reviewDay } from '@/lib/cancellation-review'
import { cancellationReviewAccess, defaultCancellationReviewDay, loadCancellationReview } from '@/lib/cancellation-review-server'

export const metadata = { title: 'Cancellation Review | Made by Moris Operations' }

export default async function CancellationReviewPage({ searchParams }: { searchParams: Promise<{ day?: string | string[] }> }) {
  const access = await cancellationReviewAccess()
  if (access.status === 401) redirect('/auth/login')
  if (access.status === 403) redirect('/dashboard')
  const { day: requested } = await searchParams
  const selected = reviewDay(requested)
  const data = access.status === 200 ? await (async () => {
    try { return await loadCancellationReview(access.db, selected ?? await defaultCancellationReviewDay(access.db), true) }
    catch { return null }
  })() : null

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-6">
      <header className="flex flex-col gap-3">
        <Link href="/dashboard/deliveries" className="inline-flex w-fit items-center gap-2 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft className="size-4" aria-hidden="true" /> Delivery Dashboard</Link>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Operations · Delivery exceptions</p>
          <h1 className="mt-1 text-2xl font-bold sm:text-3xl">Cancellation Review</h1>
          <p className="mt-1 text-sm text-muted-foreground">See why a cancellation was recorded and whether the order actually came off the delivery run.</p>
        </div>
        <form action={CANCELLATION_REVIEW_PATH} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs font-medium" htmlFor="cancellation-day">Delivery date
            <input key={data?.day ?? selected ?? 'empty'} id="cancellation-day" name="day" type="date" min={SYSTEM_LIVE_FROM} defaultValue={data?.day ?? selected ?? undefined} required className="h-9 max-w-full rounded-md border border-input bg-background px-3 text-sm text-foreground [color-scheme:light] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:[color-scheme:dark]" />
          </label>
          <Button type="submit" size="sm" variant="outline"><CalendarDays aria-hidden="true" data-icon="inline-start" /> View date</Button>
        </form>
      </header>
      {requested !== undefined && !selected && <p role="alert" className="text-sm text-destructive">That delivery date is invalid. Showing the default round if available.</p>}
      {!data ? <p role="alert" className="rounded-lg border border-border bg-card p-4 text-sm">Could not load cancellation evidence. Reload or choose another date.</p> : <>
        <section aria-label={`Cancellation figures for ${dayLabel(data.day)}`} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:p-5">
          <h2 className="text-base font-semibold">{dayLabel(data.day)}</h2>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div><dt className="text-xs text-muted-foreground">Still open after call</dt><dd className="text-2xl font-bold tabular-nums">{data.summary.open}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Open with a rider</dt><dd className="text-2xl font-bold tabular-nums">{data.summary.assigned}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Open: verify handover</dt><dd className="text-2xl font-bold tabular-nums">{data.summary.checkHandover}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Cancelled in system</dt><dd className="text-2xl font-bold tabular-nums">{data.summary.cancelled}</dd></div>
          </dl>
          {data.summary.open > 0 && <p className="text-sm">A cancelled call is not a dispatch block. Assignment is not proof of handover. Dispatch should check open orders before printing or loading, and verify any print, stock or pickup flags with the rider.</p>}
          {data.summary.otherStatus > 0 && <p className="text-sm text-muted-foreground">{data.summary.otherStatus} cancelled-call orders have another recorded delivery result ({data.summary.delivered} marked delivered).</p>}
          {data.summary.stockFlagged > 0 && <p className="text-xs text-muted-foreground">Also flagged for stock check: {data.summary.stockFlagged} of the open orders (not counted twice).</p>}
        </section>
        <CancellationAiOverview key={data.day} day={data.day} summary={data.summary} />
        {data.summary.total > 0 && <section aria-labelledby="cancellation-reasons" className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4 sm:p-5">
          <h2 id="cancellation-reasons" className="text-base font-semibold">Why cancellations were recorded</h2>
          <p className="text-sm text-muted-foreground">One reason per order from the saved selection, call note, or cancellation record. No-answer and callback results are not cancellations.</p>
          <CancellationReasons summary={data.summary} />
        </section>}
        <CancellationEvidence cases={data.cases} />
      </>}
    </div>
  )
}
