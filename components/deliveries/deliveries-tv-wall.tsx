'use client'

import { useRoleSwitcher } from '@/components/dashboard/role-switcher-context'
import tvStyles from '@/components/dashboard/admin-tv-layout.module.css'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import useSWR, { useSWRConfig } from 'swr'
import { ChevronLeft, ChevronRight, Expand, Loader2, Minimize2, RefreshCw, Star, Truck, Tv, X } from 'lucide-react'
import type { DeliveriesTvData, DeliveryPreparation, RiderPayout, TvRider } from '@/lib/deliveries-tv'
import { deliveredBand, riderStars } from '@/lib/rider-rating'
import { DAY_END as clock_END, NOT_TODAY, QUIET_MINUTES, type RiderClock, type RoundClock } from '@/lib/round-clock'
import { cn } from '@/lib/utils'
import { ConfirmationTvPanel, useConfirmationWall } from '@/components/inbox/confirmation-tv-wall'
import { CancellationTvPanel, cancellationTvKey } from '@/components/deliveries/cancellation-tv-panel'
import { reviewDay } from '@/lib/cancellation-review'

const REFRESH_MS = 60_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0)
const utc = (day: string) => new Date(`${day}T00:00:00Z`)
const dayLong = (day: string) => `${WEEKDAYS[utc(day).getUTCDay()]} ${utc(day).getUTCDate()} ${MONTHS[utc(day).getUTCMonth()]}`
const dayShort = (day: string) => `${WEEKDAYS[utc(day).getUTCDay()].slice(0, 3)} ${utc(day).getUTCDate()} ${MONTHS[utc(day).getUTCMonth()]}`
const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`
const timeMU = (iso: string, seconds = false) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Indian/Mauritius', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) })

async function fetcher(url: string): Promise<DeliveriesTvData> {
  const res = await fetch(url, { cache: 'no-store' })
  const json = await res.json().catch(() => null)
  if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`)
  return json as DeliveriesTvData
}

/** delivered | postponed | not reached | refused | still out, as one bar; `duePct` = where results should be by now. */
function RoundBar({ delivered, postponed, notReached, refused, out, duePct, className }: { delivered: number; postponed: number; notReached: number; refused: number; out: number; duePct?: number | null; className?: string }) {
  const total = delivered + postponed + notReached + refused + out
  const seg = (n: number, color: string) => (n > 0 ? <div className={color} style={{ width: `${(n / total) * 100}%` }} /> : null)
  return (
    <div className="relative" aria-hidden="true">
      <div className={cn('flex overflow-hidden rounded-full bg-muted', className)}>
        {seg(delivered, 'bg-emerald-500')}
        {seg(postponed, 'bg-violet-500')}
        {seg(notReached, 'bg-amber-500')}
        {seg(refused, 'bg-red-500')}
        {seg(out, 'bg-sky-500/30')}
      </div>
      {duePct != null && duePct > 0 && <div className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-foreground" style={{ left: `calc(${Math.min(100, duePct)}% - 1px)` }} />}
    </div>
  )
}

const duration = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`)

/** On pace / N results due / no result for 2 h - judged against the clock (lib/round-clock.ts). */
function PaceChip({ c, live }: { c: RiderClock | undefined; live: boolean }) {
  if (!c) return null
  if (live && c.quietMinutes != null && c.quietMinutes >= QUIET_MINUTES) {
    return <span className="rounded-md bg-red-500/15 px-2 py-0.5 text-xs font-semibold text-red-400">No result for {duration(c.quietMinutes)}</span>
  }
  if (c.behind > 0) return <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-500 tabular-nums">{c.behind} result{c.behind === 1 ? '' : 's'} due{c.overdue ? ` · ${c.overdue} past window` : ''}</span>
  return <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-500">On pace</span>
}

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="flex min-w-0 flex-col justify-center px-4 py-2">
      <dt className="truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn('text-3xl font-bold tabular-nums xl:text-4xl', tone)}>{value}</dd>
      {sub && <dd className="truncate text-xs text-muted-foreground tabular-nums">{sub}</dd>}
    </div>
  )
}

function Panel({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn('rounded-xl border border-border bg-card/60 px-3 py-2', className)}>
      <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
      {children}
    </section>
  )
}

function Line({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cn('text-base font-semibold tabular-nums', tone)}>{value}</dd>
    </div>
  )
}

const BAND_TONE = { excellent: 'text-emerald-500', good: 'text-amber-500', low: 'text-red-500' } as const
const BAND_LABEL = { excellent: 'Excellent', good: 'Good', low: 'Needs work' } as const

/** 0-5 stars with halves, the same look as Deliveries > Riders. */
function Stars({ value }: { value: number }) {
  return (
    <span className="flex items-center gap-0.5" role="img" aria-label={`${value.toFixed(1)} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => {
        const fill = Math.max(0, Math.min(1, value - i))
        return (
          <span key={i} className="relative h-4 w-4" aria-hidden="true">
            <Star className="absolute inset-0 h-4 w-4 text-muted-foreground/30" />
            {fill > 0 && <span className="absolute inset-0 overflow-hidden" style={{ width: fill >= 0.75 ? '100%' : fill >= 0.25 ? '50%' : '0%' }}><Star className="h-4 w-4 fill-amber-400 text-amber-400" /></span>}
          </span>
        )
      })}
      <span className="ml-1 text-sm font-semibold tabular-nums text-amber-400">{value.toFixed(1)}</span>
    </span>
  )
}

type Period = 'day' | 'week' | 'month'
/** The pay figures cycle day -> week -> month, staying mostly on the day (owner, 16 Nov). */
const PERIOD_SEQUENCE: { period: Period; ms: number }[] = [
  { period: 'day', ms: 20_000 },
  { period: 'week', ms: 8_000 },
  { period: 'month', ms: 8_000 },
]
const PERIOD_TONE: Record<Period, string> = { day: 'text-emerald-500', week: 'text-sky-400', month: 'text-amber-500' }
const PERIOD_TILE: Record<Period, string> = { day: 'border-emerald-500/40 bg-emerald-500/10', week: 'border-sky-500/40 bg-sky-500/10', month: 'border-amber-500/40 bg-amber-500/10' }

/** Rotates through PERIOD_SEQUENCE; a pinned period stops the rotation until it is un-pinned. */
function usePayPeriod() {
  const [step, setStep] = useState(0)
  const [pinned, setPinned] = useState<Period | null>(null)
  useEffect(() => {
    if (pinned) return
    const id = window.setTimeout(() => setStep((s) => (s + 1) % PERIOD_SEQUENCE.length), PERIOD_SEQUENCE[step].ms)
    return () => window.clearTimeout(id)
  }, [step, pinned])
  return { period: pinned ?? PERIOD_SEQUENCE[step].period, pinned, pin: (p: Period) => setPinned((cur) => (cur === p ? null : p)) }
}

/** One rider's pay for the period on screen: the amount, and how it is reached. */
function payFor(p: RiderPayout, period: Period): { amount: number; label: string; logic: string } {
  if (period === 'day') return { amount: p.dayPay, label: 'Today', logic: `${p.dayDeliveries} paid del. x Rs ${p.rate}${p.rateMissing ? ' (no rate saved)' : ''}` }
  if (period === 'week') {
    return { amount: p.weekToPay, label: 'Week due', logic: `${p.weekDeliveries} del. = ${rs(p.weekEarned)}${p.weekPaid ? ` - ${rs(p.weekPaid)} paid` : ' · nothing paid yet'}` }
  }
  if (p.salary > 0) return { amount: p.monthEarned, label: 'Month', logic: `${p.monthDeliveries} del., above fixed Rs ${p.salary.toLocaleString('en-US')}` }
  return { amount: p.monthToPay, label: 'Month due', logic: `${p.monthDeliveries} del. = ${rs(p.monthEarned)}${p.monthPaid ? ` - ${rs(p.monthPaid)} paid` : ' · nothing paid yet'}` }
}

function PayCell({ p, period }: { p: RiderPayout; period: Period }) {
  const f = payFor(p, period)
  return (
    <div aria-live="off">
      <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{f.label}{p.shared && period !== 'day' ? ` · all of ${p.contractor}` : ''}</span>
      <span className={cn('block text-3xl font-bold leading-tight tabular-nums', PERIOD_TONE[period])}>{rs(f.amount)}</span>
      <span className="block text-xs text-muted-foreground tabular-nums">{f.logic}</span>
      {period !== 'day' && <span className="block text-[11px] text-muted-foreground tabular-nums">today {rs(p.dayPay)}</span>}
    </div>
  )
}

function PeriodSwitch({ period, pinned, pin, weekLabel, monthLabel }: { period: Period; pinned: Period | null; pin: (p: Period) => void; weekLabel: string; monthLabel: string }) {
  const labels: Record<Period, string> = { day: 'Today', week: weekLabel, month: monthLabel }
  return (
    <div className="flex gap-1" role="group" aria-label="Pay period">
      {PERIOD_SEQUENCE.map(({ period: p }) => (
        <button
          key={p}
          type="button"
          onClick={() => pin(p)}
          aria-pressed={pinned === p}
          className={cn('h-8 flex-1 truncate rounded-md border px-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            period === p ? cn(PERIOD_TILE[p], PERIOD_TONE[p]) : 'border-border text-muted-foreground hover:bg-muted',
            pinned === p && 'ring-2 ring-current')}
          title={pinned === p ? 'Kept on screen - tap again to rotate' : 'Tap to keep this period on screen'}
        >
          {labels[p]}
        </button>
      ))}
    </div>
  )
}

function RiderRow({ r, c, p, live, period }: { r: TvRider; c: RiderClock | undefined; p: RiderPayout | undefined; live: boolean; period: Period }) {
  const finished = r.out === 0 && r.orders > 0
  const deliveredPct = pct(r.delivered, r.orders)
  const band = deliveredBand(deliveredPct)
  const stars = riderStars({ total: r.orders, delivered: r.delivered, undelivered: r.notReached + r.refused, postponed: r.postponed })
  return (
    <tr className="border-t border-border">
      <th scope="row" className="py-2 pr-3 text-left font-normal">
        <span className="block truncate text-lg font-semibold">{r.name}</span>
        <Stars value={stars} />
        <span className="block text-xs text-muted-foreground tabular-nums">{r.orders} orders · {r.units} units</span>
      </th>
      <td className="py-2 pr-3 text-right">
        <span className={cn('block text-3xl font-bold tabular-nums leading-none', BAND_TONE[band])}>{deliveredPct}%</span>
        <span className="block text-xs text-muted-foreground tabular-nums">{r.delivered} of {r.orders} · {BAND_LABEL[band]}</span>
      </td>
      <td className="py-2 pr-4">
        <RoundBar delivered={r.delivered} postponed={r.postponed} notReached={r.notReached} refused={r.refused} out={r.out} duePct={live && !finished ? c?.duePct : null} className="h-3" />
        <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
          {finished ? <span className="font-semibold text-emerald-500">Round finished</span> : <PaceChip c={c} live={live} />}
          <span>{r.donePct}% with a result{c && live && !finished ? ` · ${c.due} due by now` : ''}{c?.lastResult ? ` · last ${c.lastResult}` : ''}</span>
          {live && !finished && c?.finishAt && <span className={cn(c.finishAt === NOT_TODAY || c.finishAt > clock_END ? 'text-amber-500' : undefined)}>· {c.finishAt === NOT_TODAY ? 'at this pace not finished today' : `at this pace done by ${c.finishAt}`}</span>}
        </span>
      </td>
      <td className="py-2 text-right text-2xl font-bold tabular-nums text-emerald-500">{r.delivered}</td>
      <td className="py-2 text-right text-xl font-semibold tabular-nums text-violet-400">{r.postponed || '-'}</td>
      <td className="py-2 text-right text-xl font-semibold tabular-nums text-amber-500">{r.notReached || '-'}</td>
      <td className="py-2 text-right text-xl font-semibold tabular-nums text-red-500">{r.refused || '-'}</td>
      <td className="py-2 text-right text-xl font-semibold tabular-nums text-sky-400">{r.out || '-'}</td>
      <td className="py-2 pl-3 text-right tabular-nums">
        {p ? <PayCell p={p} period={period} /> : <span className="text-muted-foreground">-</span>}
      </td>
    </tr>
  )
}

function RiderCard({ r, c, p, live, period }: { r: TvRider; c: RiderClock | undefined; p: RiderPayout | undefined; live: boolean; period: Period }) {
  const finished = r.out === 0 && r.orders > 0
  const deliveredPct = pct(r.delivered, r.orders)
  return <article className={tvStyles.riderCard}>
    <header><div><h3>{r.name}</h3><Stars value={riderStars({ total: r.orders, delivered: r.delivered, undelivered: r.notReached + r.refused, postponed: r.postponed })} /><p>{r.orders} orders · {r.units} units</p></div><strong className={cn('text-2xl tabular-nums', BAND_TONE[deliveredBand(deliveredPct)])}>{deliveredPct}%</strong></header>
    <RoundBar delivered={r.delivered} postponed={r.postponed} notReached={r.notReached} refused={r.refused} out={r.out} duePct={live && !finished ? c?.duePct : null} className="h-3" />
    <div className="mt-2 text-xs">{finished ? <span className="text-emerald-500">Round finished</span> : <PaceChip c={c} live={live} />}</div>
    <p>{r.donePct}% with a result{c && live && !finished ? ` · ${c.due} due by now` : ''}{c?.lastResult ? ` · last ${c.lastResult}` : ''}</p>
    {live && !finished && c?.finishAt && <p>{c.finishAt === NOT_TODAY ? 'At this pace not finished today' : `At this pace done by ${c.finishAt}`}</p>}
    <dl className={tvStyles.riderMetrics}>{[
      ['Delivered', r.delivered, 'text-emerald-500'], ['Postponed', r.postponed, 'text-violet-400'], ['Not reached', r.notReached, 'text-amber-500'], ['Refused', r.refused, 'text-red-500'], ['Still out', r.out, 'text-sky-400'],
    ].map(([label, value, tone]) => <div key={label}><dt>{label}</dt><dd className={String(tone)}>{value}</dd></div>)}</dl>
    {p && <PayCell p={p} period={period} />}
  </article>
}

function PreparationPanel({ preparation }: { preparation: DeliveryPreparation }) {
  const { scheduled, movedIn, withRider, needsRider, stockCheck, stockFlagged, cancellationReview, cancelled } = preparation
  const overlappingFlags = stockFlagged - stockCheck
  return (
    <section aria-labelledby="delivery-prep-heading" className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card/60 p-3 sm:px-4">
      <h2 id="delivery-prep-heading" className="flex items-center gap-2 text-sm font-semibold"><Truck className="size-4 text-emerald-400" aria-hidden="true" />Delivery preparation</h2>
      <dl className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
        <div className="flex items-baseline gap-2">
          <dt className="order-last text-sm font-medium">Scheduled orders</dt>
          <dd className="text-3xl font-bold leading-none tabular-nums xl:text-4xl">{scheduled.toLocaleString('en-US')}</dd>
        </div>
        <div className="flex items-baseline gap-1 text-xs text-muted-foreground">
          <dt className="order-last">moved from another date</dt>
          <dd className="font-semibold tabular-nums">{movedIn.toLocaleString('en-US')}</dd>
        </div>
      </dl>
      <dl aria-label="Scheduled orders by preparation status" className="grid gap-2 min-[360px]:grid-cols-2">
        <PreparationFigure label="Rider assigned" value={withRider} />
        <PreparationFigure label="Needs rider" value={needsRider} attention />
        <PreparationFigure label="Stock check" value={stockCheck} attention />
        {cancellationReview !== null && <PreparationFigure label="Cancellation review" value={cancellationReview} attention />}
      </dl>
      <p className="text-xs text-muted-foreground">Rider assigned does not mean confirmed or loaded.{overlappingFlags > 0 && ` ${overlappingFlags} stock-flagged orders are counted under cancellation review.`}{cancelled > 0 && ` ${cancelled} already cancelled ${cancelled === 1 ? 'order is' : 'orders are'} excluded.`}</p>
    </section>
  )
}

function PreparationFigure({ label, value, attention }: { label: string; value: number; attention?: boolean }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border bg-background/60 px-2.5 py-2 sm:px-3">
      <dt className="text-xs leading-tight text-muted-foreground">{label}</dt>
      <dd className={cn('text-lg font-semibold leading-none tabular-nums xl:text-xl', attention && value > 0 && 'text-amber-400')}>{value.toLocaleString('en-US')}</dd>
    </div>
  )
}

export function DeliveriesTvWall({ exitHref, canSeeDeliveries, canSeeCalls }: { exitHref: string; canSeeDeliveries: boolean; canSeeCalls: boolean }) {
  const { actualRole, viewAsRole } = useRoleSwitcher()
  const store = actualRole === 'storekeeper'
  const responsive = store || (actualRole === 'admin' && (!viewAsRole || viewAsRole === 'admin'))
  const [day, setDay] = useState<string | null>(null)
  const [now, setNow] = useState<Date | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const pay = usePayPeriod()
  const { data: deliveryData, error, isLoading, isValidating, mutate } = useSWR<DeliveriesTvData>(canSeeDeliveries ? `/api/deliveries/tv${day ? `?day=${day}` : ''}` : null, fetcher, {
    refreshInterval: REFRESH_MS, revalidateOnFocus: true, keepPreviousData: true,
  })
  const calls = useConfirmationWall(canSeeCalls)

  useEffect(() => {
    setNow(new Date())
    const id = window.setInterval(() => setNow(new Date()), 1000)
    const onFs = () => setFullscreen(!!document.fullscreenElement)
    onFs()
    document.addEventListener('fullscreenchange', onFs)
    return () => { window.clearInterval(id); document.removeEventListener('fullscreenchange', onFs) }
  }, [])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.documentElement.requestFullscreen?.().catch(() => undefined)
  }

  const today = deliveryData?.today ?? calls.data?.today
  const callRounds = calls.data?.rounds ?? []
  const callDay = today ? callRounds.find((entry) => entry.day >= today)?.day ?? today : null
  const defaultDay = deliveryData?.defaultDay ?? (!canSeeDeliveries || error ? callDay : null)
  const activeDay = day ?? defaultDay
  const cancellationDay = canSeeDeliveries && canSeeCalls ? reviewDay(activeDay) : null
  const { mutate: refreshTv } = useSWRConfig()
  const data = deliveryData?.day === activeDay ? deliveryData : undefined
  const days = [...new Set([activeDay, deliveryData?.upcomingDay, ...(deliveryData?.recentDays ?? []), ...callRounds.map((entry) => entry.day)].filter((value): value is string => Boolean(value)))].sort().reverse()
  const at = activeDay ? days.indexOf(activeDay) : -1
  const older = at >= 0 ? days[at + 1] : undefined
  const newer = at > 0 ? days[at - 1] : undefined
  const coming = Boolean(activeDay && today && activeDay > today)
  const preparation = coming ? data?.preparation : null
  const nextCalls = canSeeCalls && calls.data && data ? callRounds.find((entry) => entry.day === data.nextDay.day)?.queue.toCall ?? 0 : undefined
  const r = data?.round
  const clock = data?.clock as RoundClock
  const live = data?.isToday === true && clock?.now != null
  const callStale = Boolean(calls.error || (calls.data && now && now.getTime() - Date.parse(calls.data.updatedAt) > 45_000))
  const clockOf = new Map((clock?.riders ?? []).map((c) => [c.riderId, c]))
  const maxHour = Math.max(1, ...(r?.hourly.map((h) => h.delivered) ?? [1]))
  const results = r ? r.delivered + r.postponed + r.notReached + r.refused : 0
  const iconBtn = 'inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30'

  const stockPanel = r && (<Panel title="Vans and stock">
                <dl>
                  <Line label="Out, not ticked on a van" value={String(r.notLoaded)} tone={r.notLoaded ? 'text-amber-500' : undefined} />
                  <Line label="Out, no stock" value={String(r.noStock)} tone={r.noStock ? 'text-red-500' : undefined} />
                  <Line label="Orders without a rider" value={String(r.unassigned)} tone={r.unassigned ? 'text-red-500' : undefined} />
                </dl>
              </Panel>)

  return (
    <main data-tv-wall data-store-tv={store || undefined} className={cn('fixed inset-0 z-50 flex flex-col gap-3 overflow-y-auto bg-background p-4 text-foreground lg:px-5', canSeeDeliveries && !coming && 'lg:overflow-hidden', responsive && tvStyles.operations, store && tvStyles.storeWall)}>
      <header className="flex shrink-0 flex-wrap items-center gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500"><Truck className="size-6" aria-hidden="true" /></span>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold leading-tight">Operations TV</h1>
            <p className="text-xs text-muted-foreground">{canSeeDeliveries && canSeeCalls ? 'Deliveries and confirmation calls' : store ? data ? `Store · Updated ${timeMU(data.generatedAt)}` : 'Store operations' : canSeeDeliveries ? 'Delivery rounds' : 'Confirmation calls by delivery date'}</p>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="mr-2 text-right">
            <p className="text-3xl font-bold tabular-nums leading-none" suppressHydrationWarning>{now ? timeMU(now.toISOString()) : '--:--'}</p>
            <p className="text-xs text-muted-foreground">Mauritius time</p>
          </div>
          <button type="button" className={iconBtn} onClick={() => { if (canSeeDeliveries) void mutate(); if (canSeeCalls) void calls.mutate(); if (cancellationDay) void refreshTv(cancellationTvKey(cancellationDay)) }} aria-label="Refresh Operations TV"><RefreshCw className={cn('h-5 w-5', (isValidating || calls.isValidating) && 'animate-spin')} aria-hidden="true" /></button>
          <button type="button" className={iconBtn} onClick={toggleFullscreen} aria-label={fullscreen ? 'Leave full screen' : 'Full screen'}>{fullscreen ? <Minimize2 className="h-5 w-5" aria-hidden="true" /> : <Expand className="h-5 w-5" aria-hidden="true" />}</button>
          {!store && <Link href="/dashboard/ads?view=tv" className={cn(iconBtn, 'w-auto gap-2 px-3 text-sm font-medium')}><Tv className="h-4 w-4" aria-hidden="true" />Sales TV</Link>}
          <Link href={exitHref} onClick={() => { if (store && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined) }} className={iconBtn} aria-label="Exit Operations TV"><X className="h-5 w-5" aria-hidden="true" /></Link>
        </div>
      </header>

      <section aria-label="Selected delivery date" className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/60 px-4 py-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{!activeDay ? 'Delivery date' : coming ? (activeDay === defaultDay || activeDay === deliveryData?.upcomingDay ? 'Next delivery round' : 'Upcoming delivery round') : activeDay === today ? 'Today’s delivery round' : 'Earlier delivery round'}</p>
          <h2 className="text-2xl font-bold leading-tight sm:text-3xl">{activeDay ? dayLong(activeDay) : 'Finding the delivery round…'}</h2>
        </div>
        {days.length > 1 && <nav aria-label="Delivery date" className="flex flex-wrap items-center gap-1.5">
          {store && deliveryData && [deliveryData.today, deliveryData.upcomingDay].map(target => target && days.includes(target) ? (
            <button key={target} type="button" aria-pressed={activeDay === target}
              className={cn(iconBtn, 'w-auto px-3 text-sm font-medium', activeDay === target && 'border-emerald-300/50 bg-emerald-300/15 text-emerald-200')}
              onClick={() => setDay(target === defaultDay ? null : target)}>{target === deliveryData.today ? 'Today' : 'Next round'}</button>
          ) : null)}
          {day && (!store || !days.includes(defaultDay ?? '')) && <button type="button" onClick={() => setDay(null)} className={cn(iconBtn, 'w-auto px-3 text-sm font-medium')}>Current focus</button>}
          <button type="button" className={iconBtn} disabled={!older} onClick={() => older && setDay(older)} aria-label={older ? `Previous round, ${dayShort(older)}` : 'No earlier round'}><ChevronLeft className="size-5" aria-hidden="true" /></button>
          <button type="button" className={iconBtn} disabled={!newer} onClick={() => newer && setDay(newer)} aria-label={newer ? `Next round, ${dayShort(newer)}` : 'No later round'}><ChevronRight className="size-5" aria-hidden="true" /></button>
        </nav>}
      </section>

      {canSeeDeliveries && error && <p role="alert" className="shrink-0 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-400">{data ? 'Delivery refresh delayed. Showing the last available figures.' : 'Delivery figures unavailable. Retrying every minute.'}</p>}
      {(canSeeCalls || preparation) && <div className={cn('grid shrink-0 gap-3', preparation && canSeeCalls && 'lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]', cancellationDay && (preparation ? 'xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,2fr)]' : 'lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'))}>
        {preparation && <PreparationPanel preparation={preparation} />}
        {canSeeCalls && <ConfirmationTvPanel day={activeDay} data={calls.data} delayed={callStale} showCancellationReview={preparation?.cancellationReview == null} />}
        {cancellationDay && <CancellationTvPanel day={cancellationDay} className={cn(preparation && 'lg:col-span-2 xl:col-span-1')} />}
      </div>}
      {store && data && r && (
        <section className={tvStyles.storeActions} aria-label="Store tasks for selected date">
          {[
            { label: 'Assign riders', value: preparation?.needsRider ?? r.unassigned, detail: 'need a rider', path: 'assign-day' },
            { label: 'Stock out', value: preparation?.stockCheck ?? r.noStock, detail: preparation ? 'stock checks' : 'out without stock', path: 'stock-out' },
            { label: 'Opening stock', value: r.units, detail: 'round units', path: 'opening-stock' },
            { label: 'Round details', value: preparation?.scheduled ?? r.out, detail: preparation ? 'scheduled' : 'still out', path: 'round' },
          ].map(item => <Link key={item.path} prefetch={false} href={`/dashboard/storekeeper/${item.path}?date=${data.day}`}>
            <span>{item.label}<ChevronRight size={16} aria-hidden="true" /></span>
            <strong>{item.value.toLocaleString('en-US')}</strong> {item.detail}
          </Link>)}
        </section>
      )}
      {canSeeDeliveries && !error && (isLoading || !data) && <div role="status" className="flex items-center justify-center py-4 text-sm text-muted-foreground"><Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />Loading delivery figures</div>}

      {!coming && r && data && (
        <>
          <dl aria-label="Delivery round metrics" className="grid shrink-0 grid-cols-2 divide-x divide-border rounded-xl border border-border bg-card/60 sm:grid-cols-4 lg:grid-cols-8">
            <Kpi label="Opening round" value={r.opening.toLocaleString('en-US')} sub={r.added ? `printed sheets · +${r.added} added since` : `${r.units} units · ${rs(r.value)}`} />
            <Kpi label="Day result" value={`${r.dayPct}%`} sub={`${r.delivered} delivered of ${r.orders}`} tone={r.dayPct >= 70 ? 'text-emerald-500' : r.dayPct >= 50 ? 'text-amber-500' : 'text-red-500'} />
            <Kpi label="Delivered" value={r.delivered.toLocaleString('en-US')} sub={`${data.payTotals.dayDeliveries} paid · rider pay ${rs(data.payTotals.day)}`} tone="text-emerald-500" />
            <Kpi label="Postponed" value={r.postponed.toLocaleString('en-US')} sub={r.postponedTo[0] ? `${pct(r.postponed, r.orders)}% · most to ${dayShort(r.postponedTo[0].day)}` : 'to a later day'} tone="text-violet-400" />
            <Kpi label="Not reached" value={r.notReached.toLocaleString('en-US')} sub={`${pct(r.notReached, r.orders)}% · CMS`} tone="text-amber-500" />
            <Kpi label="Refused" value={r.refused.toLocaleString('en-US')} sub={`${pct(r.refused, r.orders)}% · NWD`} tone="text-red-500" />
            <Kpi label="Still out" value={r.out.toLocaleString('en-US')} sub={`${pct(r.out, r.orders)}% to go`} tone="text-sky-400" />
            <Kpi label="Results in" value={`${pct(results, r.orders)}%`} sub={r.cancelled ? `${results} of ${r.orders} · ${r.cancelled} cancelled` : `${results} of ${r.orders}`} />
          </dl>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-sm tabular-nums">
              <p>
                <span className="font-semibold">{live ? `Delivery day ${clock.start} - ${clock.end}: ${clock.elapsedPct}% gone` : 'Round over'}</span>
                <span className="text-muted-foreground"> · {clock.due} of {r.orders} orders due by {live ? 'now' : 'the end of the day'} · {clock.done} results in</span>
              </p>
              <p className={cn('font-semibold', clock.behind > 0 ? 'text-amber-500' : 'text-emerald-500')}>
                {clock.behind > 0 ? `${clock.behind} results due and not entered` : 'Results on pace'}
                {live && clock.finishAt && <span className="font-normal text-muted-foreground"> · {clock.finishAt === NOT_TODAY ? 'at this pace the round does not finish today' : `at this pace the last result comes in at ${clock.finishAt}`}</span>}
              </p>
            </div>
            <RoundBar delivered={r.delivered} postponed={r.postponed} notReached={r.notReached} refused={r.refused} out={r.out} duePct={live ? pct(clock.due, r.orders) : null} className="h-4" />
            <ul className="flex flex-wrap gap-x-5 text-xs text-muted-foreground" aria-label="Bar colours">
              <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-emerald-500" aria-hidden="true" />Delivered</li>
              <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-amber-500" aria-hidden="true" />Not reached</li>
              <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-red-500" aria-hidden="true" />Refused</li>
              <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-violet-500" aria-hidden="true" />Postponed</li>
              <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-sky-500/30" aria-hidden="true" />Still out</li>
              {live && <li className="flex items-center gap-1.5"><span className="h-3 w-0.5 rounded-full bg-foreground" aria-hidden="true" />Where results should be by now</li>}
              <li className="ml-auto">Results are often entered in one go in the evening: &quot;due&quot; means not entered yet, not necessarily not delivered.</li>
            </ul>
          </div>

          <div data-operations-main className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[1fr_22rem]">
            <section aria-label="Riders" className="min-h-0 overflow-auto rounded-xl border border-border bg-card/60 px-4 py-2">
              {responsive && <div className={tvStyles.mobileRiders}>{r.riders.map(rider => <RiderCard key={rider.id} r={rider} c={clockOf.get(rider.id)} p={data.payouts?.[rider.id]} live={live} period={pay.period} />)}</div>}
              <table className={cn("w-full min-w-[43rem] table-fixed", responsive && tvStyles.riderTable)}>
                <caption className="sr-only">{`Riders on the round of ${dayLong(data.day)}: progress, delivered, not reached, refused, still out, value delivered and last delivery time`}</caption>
                <colgroup><col className="w-[14%]" /><col className="w-[10%]" /><col className="w-[26%]" /><col /><col /><col /><col /><col /><col className="w-[19%]" /></colgroup>
                <thead>
                  <tr className="text-xs uppercase tracking-wide text-muted-foreground">
                    <th scope="col" className="py-1 text-left font-medium">Rider</th>
                    <th scope="col" className="py-1 pr-3 text-right font-medium">Delivered %</th>
                    <th scope="col" className="py-1 text-left font-medium">Progress</th>
                    <th scope="col" className="py-1 text-right font-medium">Deliv.</th>
                    <th scope="col" className="py-1 text-right font-medium">Postp.</th>
                    <th scope="col" className="py-1 text-right font-medium">Not reached</th>
                    <th scope="col" className="py-1 text-right font-medium">Refused</th>
                    <th scope="col" className="py-1 text-right font-medium">Out</th>
                    <th scope="col" className="py-1 text-right font-medium">Rider pay · <span className={PERIOD_TONE[pay.period]}>{pay.period === 'day' ? 'today' : pay.period === 'week' ? 'week due' : 'month due'}</span></th>
                  </tr>
                </thead>
                <tbody>{r.riders.map((rider) => <RiderRow key={rider.id} r={rider} c={clockOf.get(rider.id)} p={data.payouts?.[rider.id]} live={live} period={pay.period} />)}</tbody>
              </table>
              {r.riders.length === 0 && <p className="py-10 text-center text-muted-foreground">No rider on this round yet.</p>}
            </section>

            <div className="flex min-h-0 flex-col gap-2 overflow-auto">
              {store && stockPanel}
              <Panel title="Contractor dues">
                {(() => {
                  const weekLabel = 'This week'
                  const total = pay.period === 'day' ? data.dues.day : pay.period === 'week' ? data.dues.weekToPay : data.dues.monthToPay
                  const valueOf = (c: DeliveriesTvData['contractorDues'][number]) => (pay.period === 'day' ? c.day : pay.period === 'week' ? c.weekToPay : c.monthToPay)
                  const all = [...data.contractorDues].sort((a, b) => valueOf(b) - valueOf(a) || a.name.localeCompare(b.name)).filter((c) => valueOf(c) > 0 || (pay.period === 'month' && c.salary > 0))
                  const MAX_ROWS = 6
                  const rows = all.slice(0, MAX_ROWS)
                  const rest = all.slice(MAX_ROWS)
                  return (
                    <>
                      <PeriodSwitch period={pay.period} pinned={pay.pinned} pin={pay.pin} weekLabel={weekLabel} monthLabel={monthName(data.dues.monthKey)} />
                      <p className={cn('mt-1.5 flex items-baseline justify-between gap-3 rounded-lg border px-2.5 py-1.5', PERIOD_TILE[pay.period])}>
                        <span className="text-sm text-muted-foreground">
                          {pay.period === 'day' ? `Earned today · ${data.dues.dayDeliveries} paid del.` : pay.period === 'week' ? `Still to pay · ${dayShort(data.dues.weekFrom)} - ${dayShort(data.dues.weekTo)}` : `Still to pay · ${monthName(data.dues.monthKey)}`}
                        </span>
                        <span className={cn('text-2xl font-bold tabular-nums', PERIOD_TONE[pay.period])}>{rs(total)}</span>
                      </p>
                      <ul className="mt-1 divide-y divide-border text-sm tabular-nums">
                        {rows.map((c) => (
                          <li key={c.name} className="flex items-baseline justify-between gap-3 py-0.5">
                            <span className="min-w-0 truncate font-medium">{c.name}{c.rateMissing ? ' (no rate)' : ''}
                              <span className="text-xs font-normal text-muted-foreground"> · {pay.period === 'day' ? `${c.dayDeliveries} del.` : pay.period === 'month' ? `${c.deliveries} del.` : 'week'}</span>
                            </span>
                            <span className={cn('font-semibold', valueOf(c) > 0 ? PERIOD_TONE[pay.period] : 'text-muted-foreground')}>{pay.period === 'month' && c.salary > 0 && c.monthToPay === 0 ? 'salary' : rs(valueOf(c))}</span>
                          </li>
                        ))}
                        {rest.length > 0 && (
                          <li className="flex items-baseline justify-between gap-3 py-0.5 text-xs text-muted-foreground">
                            <span className="min-w-0 truncate">+{rest.length} more: {rest.map((c) => c.name).join(', ')}</span>
                            <span className="font-semibold">{rs(rest.reduce((n, c) => n + valueOf(c), 0))}</span>
                          </li>
                        )}
                        {rows.length === 0 && <li className="py-1 text-xs text-muted-foreground">{pay.period === 'day' ? 'No paid delivery yet.' : 'Nothing left to pay.'}</li>}
                      </ul>
                      <p className="mt-1 text-[10px] text-muted-foreground">Paid deliveries x rate, less payments in Finance. Tap a period to keep it.</p>
                    </>
                  )
                })()}
              </Panel>

              <Panel title="Time windows">
                {clock.windowsSaved ? (
                  <ul className="space-y-1.5">
                    {clock.windows.map((w) => (
                      <li key={w.start} className={cn('flex items-center justify-between gap-3 rounded-lg border px-2.5 py-1.5', w.state === 'now' ? 'border-sky-500/50 bg-sky-500/10' : 'border-border')}>
                        <span className="text-sm font-semibold tabular-nums">{w.start} - {w.end}{w.state === 'now' && <span className="ml-2 text-xs font-medium text-sky-400">now</span>}</span>
                        <span className="text-sm tabular-nums">
                          <span className="text-emerald-500">{w.done}</span>
                          <span className="text-muted-foreground">/{w.orders}</span>
                          {w.out > 0 && <span className={cn('ml-2 font-semibold', w.state === 'done' ? 'text-red-500' : 'text-sky-400')}>{w.out} {w.state === 'done' ? 'past window' : 'out'}</span>}
                        </span>
                      </li>
                    ))}
                    {clock.noWindow > 0 && <li className="text-xs text-muted-foreground">{clock.noWindow} orders in localities with no window, spread over the day.</li>}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground text-pretty">None saved yet: the round is spread over {clock.start} - {clock.end}. Save them in Store Ops, Times.</p>
                )}
              </Panel>

              <Panel title="Deliveries per hour">
                <div className="flex h-20 items-end gap-1" role="img" aria-label={`Deliveries per hour: ${r.hourly.filter((h) => h.delivered).map((h) => `${h.hour}h ${h.delivered}`).join(', ') || 'none yet'}`}>
                  {r.hourly.map((h) => (
                    <div key={h.hour} className="flex flex-1 flex-col items-center gap-1">
                      <span className="text-[10px] tabular-nums text-muted-foreground">{h.delivered || ''}</span>
                      <div className="w-full rounded-sm bg-emerald-500" style={{ height: `${(h.delivered / maxHour) * 48}px`, minHeight: h.delivered ? 3 : 0 }} />
                      <span className="text-[10px] tabular-nums text-muted-foreground">{h.hour}</span>
                    </div>
                  ))}
                </div>
              </Panel>

              {!store && stockPanel}

              <Panel title={`Next round · ${dayShort(data.nextDay.day)}`}>
                <dl>
                  <Line label="Orders booked" value={data.nextDay.orders.toLocaleString('en-US')} />
                  <Line label="Of which postponed from this round" value={String(r.postponedTo.find((p) => p.day === data.nextDay.day)?.orders ?? 0)} tone="text-violet-400" />
                  <Line label="Not assigned to a rider yet" value={String(data.nextDay.unassigned)} tone={data.nextDay.unassigned ? 'text-amber-500' : 'text-emerald-500'} />
                  {nextCalls !== undefined && <Line label="To call now for this next round" value={String(nextCalls)} tone={nextCalls ? 'text-amber-400' : undefined} />}
                </dl>
              </Panel>

            </div>
          </div>
        </>
      )}
    </main>
  )
}
