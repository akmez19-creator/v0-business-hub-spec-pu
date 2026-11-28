'use client'

import Link from 'next/link'
import useSWR from 'swr'
import { ArrowUpRight } from 'lucide-react'
import { CANCELLATION_REVIEW_PATH, type CancellationSummary } from '@/lib/cancellation-review'
import { cn } from '@/lib/utils'
import { CancellationReasons } from './cancellation-review'

async function fetchSummary(url: string): Promise<{ day: string; summary: CancellationSummary }> {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error('Cancellation figures unavailable')
  return res.json()
}

export const cancellationTvKey = (day: string) => `/api/deliveries/cancellations?day=${encodeURIComponent(day)}`

export function CancellationTvPanel({ day, className }: { day: string; className?: string }) {
  const { data, error } = useSWR(cancellationTvKey(day), fetchSummary, { refreshInterval: 60_000 })
  const summary = data?.day === day ? data.summary : null
  return (
    <section aria-labelledby="tv-cancellation-review" className={cn('flex min-w-0 shrink-0 flex-col gap-2 rounded-xl border border-border bg-card/60 p-3 sm:px-4', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="tv-cancellation-review" className="text-sm font-semibold">Cancellation reasons</h2>
        <Link href={`${CANCELLATION_REVIEW_PATH}?day=${encodeURIComponent(day)}`} prefetch={false} className="inline-flex items-center gap-1 rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Open review &amp; AI overview <ArrowUpRight className="size-3" aria-hidden="true" /></Link>
      </div>
      {error && <p className="text-xs text-muted-foreground">{summary ? 'Refresh delayed. Showing the last available figures.' : 'Cancellation reasons unavailable.'}</p>}
      {!summary && !error && <p className="text-xs text-muted-foreground">Loading cancellation reasons…</p>}
      {summary && (summary.total === 0 ? <p className="text-xs text-muted-foreground">No cancellation records for this delivery date.</p> : <>
        <p className="text-xs text-muted-foreground"><strong className="text-foreground">{summary.open} still open</strong> · {summary.assigned} with rider · {summary.checkHandover} to verify handover · {summary.cancelled} cancelled in system{summary.otherStatus > 0 && ` · ${summary.otherStatus} with another result`}</p>
        <CancellationReasons summary={summary} compact />
      </>)}
    </section>
  )
}
