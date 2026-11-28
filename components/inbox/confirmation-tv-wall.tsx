'use client'

import Link from 'next/link'
import useSWR from 'swr'
import { ArrowUpRight, PhoneCall } from 'lucide-react'
import { CONFIRM_OUTCOME_LABEL } from '@/lib/confirmation-calls'
import type { ConfirmationRound, ConfirmationWallData } from '@/lib/confirmation-tv'
import { cn } from '@/lib/utils'

async function fetchWall(url: string): Promise<ConfirmationWallData> {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error('Could not refresh confirmation calls')
  return res.json()
}

export function useConfirmationWall(enabled: boolean) {
  return useSWR(enabled ? '/api/inbox/confirmations/tv' : null, fetchWall, { refreshInterval: 15_000, errorRetryInterval: 15_000 })
}

export function ConfirmationTvPanel({ day, data, delayed, showCancellationReview = true }: { day: string | null; data?: ConfirmationWallData; delayed: boolean; showCancellationReview?: boolean }) {
  const round = data?.rounds.find((entry) => entry.day === day)
  const queue = round?.queue
  const count = (value: number | undefined) => day && data ? value ?? 0 : undefined
  const flags = [
    { value: queue?.issues.no_window, label: 'to call without a window' },
    { value: queue?.issues.postponement, label: 'postponed, need a call' },
    { value: queue?.issues.wrong_number, label: 'wrong number' },
    { value: round?.retryAfterDelivery, label: 'retries after delivery date' },
  ].filter(({ value }) => value)
  const activity = Object.entries(round?.recent ?? {}).filter(([, value]) => value > 0)

  return (
    <section aria-labelledby="confirmation-tv-heading" className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card/60 p-3 sm:px-4">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id="confirmation-tv-heading" className="flex items-center gap-2 text-sm font-semibold"><PhoneCall className="size-4 shrink-0 text-primary" aria-hidden="true" />Confirmation calls</h2>
        <Link href={day ? `/dashboard/inbox/confirmations?day=${day}` : '/dashboard/inbox/confirmations'} className="inline-flex items-center gap-1.5 rounded-sm py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Call workspace <ArrowUpRight className="size-3.5" aria-hidden="true" /></Link>
      </header>
      {delayed && <p role="status" className="text-xs text-amber-400">Call refresh delayed{data ? ' · showing last available figures' : ' · retrying automatically'}</p>}
      <dl className={cn('grid grid-cols-2 gap-2', showCancellationReview ? 'sm:grid-cols-4' : 'min-[420px]:grid-cols-3')}>
        <CallFigure label="To call now" value={count(queue?.toCall)} tone="text-amber-400" />
        <CallFigure label="Retry scheduled" value={count(queue?.waitingRetry)} />
        <CallFigure label="Confirmed" value={count(queue?.confirmed)} tone="text-emerald-400" />
        {showCancellationReview && <CallFigure label="Cancel requests to review" value={count(queue?.issues.dispatch)} tone="text-amber-400" />}
      </dl>
      {!showCancellationReview && queue && <p className="text-xs text-muted-foreground">These figures cover the call queue, not every scheduled order.</p>}
      {day && data && !round && <p className="text-xs text-muted-foreground">No open orders in the confirmation queue for this date.</p>}
      {flags.length > 0 && (
        <ul aria-label="Call issues for this round" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {flags.map(({ value, label }) => <li key={label}><strong className="tabular-nums text-amber-400">{value}</strong> {label}</li>)}
        </ul>
      )}
      {activity.length > 0 && <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">Last 15 min · open orders:</span> {activity.map(([outcome, value]) => `${value} ${CONFIRM_OUTCOME_LABEL[outcome as keyof ConfirmationRound['recent']].toLowerCase()}`).join(' · ')}</p>}
    </section>
  )
}

function CallFigure({ label, value, tone }: { label: string; value: number | undefined; tone?: string }) {
  return <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-background/60 px-2.5 py-2 sm:px-3"><dt className="text-xs leading-tight text-muted-foreground">{label}</dt><dd className={cn('text-2xl font-semibold leading-tight tabular-nums xl:text-3xl', Boolean(value) && tone)}>{value ?? '—'}</dd></div>
}
