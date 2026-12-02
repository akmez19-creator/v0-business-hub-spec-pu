'use client'

import { useMemo, useState } from 'react'
import useSWR from 'swr'
import { CalendarDays, ChevronLeft, ChevronRight, Info, Loader2, Package } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { PayCalendarClient, PayCalendarResponse } from '@/app/api/pay-calendar/route'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const NOT_PAID_LABEL: Record<string, string> = {
  exchange: 'Exchange',
  trade_in: 'Trade-in',
  drop_off: 'Drop-off',
  refund: 'Refund',
  free_item: 'Free item',
}

const fetcher = async (url: string): Promise<PayCalendarResponse> => {
  const res = await fetch(url)
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error(body?.error || 'Could not load the calendar')
  return body
}

const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`

function shiftMonth(month: string, by: number) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + by, 1))
  return d.toISOString().slice(0, 7)
}

function monthTitle(month: string) {
  return new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

function dayTitle(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
}

function shortDay(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

/** Month grid starting Monday: leading blanks then every day of the month. */
function monthCells(month: string): (string | null)[] {
  const first = new Date(`${month}-01T12:00:00Z`)
  const lead = (first.getUTCDay() + 6) % 7
  const cells: (string | null)[] = Array.from({ length: lead }, () => null)
  const d = new Date(first)
  while (d.toISOString().slice(0, 7) === month) {
    cells.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  while (cells.length % 7) cells.push(null)
  return cells
}

export function PayCalendar({ title = 'Pay calendar' }: { title?: string }) {
  const [month, setMonth] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [showRules, setShowRules] = useState(false)
  const { data, error, isLoading } = useSWR(`/api/pay-calendar${month ? `?month=${month}` : ''}`, fetcher, { keepPreviousData: true })

  const shown = data?.month ?? month
  const cells = useMemo(() => (shown ? monthCells(shown) : []), [shown])
  const maxPaid = useMemo(() => Math.max(1, ...Object.values(data?.days || {}).map((d) => d.paid)), [data])

  const go = (by: number) => {
    if (!data) return
    setMonth(shiftMonth(data.month, by))
    setSelected(null)
  }

  const activeDay = selected ?? (data && data.days[data.today] ? data.today : null)
  const detail = activeDay && data ? data.days[activeDay] : null
  const unit = data?.payMode === 'daily' ? 'day' : 'del.'

  return (
    <section className="glass-card rounded-2xl p-4" aria-labelledby="pay-calendar-title">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <CalendarDays className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <h2 id="pay-calendar-title" className="text-sm font-semibold text-foreground">{title}</h2>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => go(-1)}
            disabled={!data || data.month <= data.minMonth}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-muted/30 text-foreground transition-colors hover:bg-muted/50 disabled:opacity-30"
            aria-label="Previous month"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <p className="min-w-[7.5rem] text-center text-sm font-semibold text-foreground" aria-live="polite">
            {shown ? monthTitle(shown) : '...'}
          </p>
          <button
            type="button"
            onClick={() => go(1)}
            disabled={!data || data.month >= data.maxMonth}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-muted/30 text-foreground transition-colors hover:bg-muted/50 disabled:opacity-30"
            aria-label="Next month"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Month totals */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        <div className="rounded-xl bg-primary/10 p-2.5 text-center">
          <p className="text-lg font-bold leading-none text-primary tabular-nums">{data?.totals.paid ?? '-'}</p>
          <p className="mt-1 text-[10px] text-muted-foreground">Paid deliveries</p>
        </div>
        <div className="rounded-xl bg-emerald-500/10 p-2.5 text-center">
          <p className="text-lg font-bold leading-none text-emerald-500 tabular-nums">{data ? rs(data.totals.amount) : '-'}</p>
          <p className="mt-1 text-[10px] text-muted-foreground">
            {data ? (data.payMode === 'daily' ? `${data.totals.daysWorked} days x ${rs(data.rate)}` : `x ${rs(data.rate)} / del.`) : 'Earned'}
          </p>
        </div>
        <div className="rounded-xl bg-muted/30 p-2.5 text-center">
          <p className="text-lg font-bold leading-none text-foreground tabular-nums">{data?.totals.daysWorked ?? '-'}</p>
          <p className="mt-1 text-[10px] text-muted-foreground">Days worked</p>
        </div>
      </div>

      {error && <p className="mt-3 rounded-lg bg-destructive/10 p-2 text-xs text-destructive">{error.message}</p>}

      {/* Grid */}
      <div className="relative mt-3">
        {isLoading && !data && (
          <div className="flex h-56 items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading" />
          </div>
        )}
        {data && (
          <>
            <div className="grid grid-cols-7 gap-1" aria-hidden="true">
              {WEEKDAYS.map((w) => (
                <p key={w} className={cn('pb-1 text-center text-[10px] font-medium uppercase tracking-wide', w === 'Sun' ? 'text-destructive/70' : 'text-muted-foreground')}>
                  {w}
                </p>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1" role="grid" aria-label={`Paid deliveries per day, ${monthTitle(data.month)}`}>
              {cells.map((day, i) => {
                if (!day) return <div key={`b${i}`} aria-hidden="true" />
                const d = data.days[day]
                const sunday = new Date(`${day}T12:00:00Z`).getUTCDay() === 0
                const trial = day < data.liveFrom
                const future = day > data.today
                const isToday = day === data.today
                const isSelected = day === activeDay
                const heat = d ? 0.15 + 0.6 * (d.paid / maxPaid) : 0
                const label = d
                  ? `${dayTitle(day)}: ${d.paid} paid ${d.paid === 1 ? 'delivery' : 'deliveries'}, ${rs(d.amount)}`
                  : `${dayTitle(day)}: ${trial ? 'before the system started' : future ? 'not yet' : sunday ? 'Sunday, day off' : 'no work'}`
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => setSelected(day)}
                    disabled={!d}
                    aria-pressed={isSelected}
                    aria-label={label}
                    className={cn(
                      'relative flex aspect-square min-h-11 flex-col items-center justify-center rounded-lg border text-center transition-all',
                      d ? 'border-transparent hover:scale-[1.04]' : 'border-border/20 bg-muted/10',
                      isToday && 'border-primary',
                      isSelected && 'ring-2 ring-primary ring-offset-1 ring-offset-background',
                    )}
                    style={d ? { backgroundColor: `color-mix(in oklab, var(--primary) ${Math.round(heat * 100)}%, transparent)` } : undefined}
                  >
                    <span className={cn('absolute left-1 top-0.5 text-[9px] tabular-nums', d ? 'text-foreground/70' : sunday ? 'text-destructive/60' : 'text-muted-foreground/60')}>
                      {Number(day.slice(8))}
                    </span>
                    {d ? (
                      <>
                        <span className="text-base font-bold leading-none text-foreground tabular-nums sm:text-lg">{d.paid}</span>
                        <span className="mt-0.5 hidden text-[8px] leading-none text-foreground/70 tabular-nums sm:block">{rs(d.amount)}</span>
                      </>
                    ) : (
                      <span className="mt-2 text-[8px] leading-none text-muted-foreground/70">
                        {trial ? 'Trial' : future ? '' : sunday ? 'Off' : 'No work'}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </>
        )}
      </div>

      {/* Day detail */}
      {data && detail && activeDay && (
        <div className="mt-4 rounded-xl border border-border/40 bg-muted/10">
          <div className="flex items-baseline justify-between gap-2 border-b border-border/30 px-3 py-2.5">
            <p className="text-xs font-semibold text-foreground">{dayTitle(activeDay)}</p>
            <p className="text-xs tabular-nums text-muted-foreground">
              <span className="font-bold text-primary">{detail.paid}</span> paid {unit === 'day' ? 'clients' : unit}
              {detail.orders !== detail.paid && <> · {detail.orders} orders</>}
              {' · '}
              <span className="font-bold text-emerald-500">{rs(detail.amount)}</span>
            </p>
          </div>
          <ol className="max-h-96 divide-y divide-border/20 overflow-y-auto">
            {detail.clients.map((c, i) => (
              <ClientRow key={`${c.name}|${c.phone}|${c.rider}|${i}`} client={c} index={c.paid ? i + 1 : null} day={activeDay} />
            ))}
          </ol>
        </div>
      )}
      {data && !detail && (
        <p className="mt-4 rounded-xl bg-muted/10 p-3 text-center text-xs text-muted-foreground">Tap a day to see its clients.</p>
      )}

      {/* How it is counted */}
      <button
        type="button"
        onClick={() => setShowRules((v) => !v)}
        className="mt-3 flex w-full items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground"
        aria-expanded={showRules}
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
        How each day is counted
      </button>
      {showRules && data && (
        <ul className="mt-2 space-y-1.5 rounded-xl bg-muted/10 p-3 text-[11px] leading-relaxed text-muted-foreground">
          <li><span className="font-semibold text-foreground">The day you delivered.</span> A client postponed from another day is paid on the day you hand it over.</li>
          <li><span className="font-semibold text-foreground">One client = one paid delivery a day,</span> even with several orders or products for the same name and number.</li>
          <li><span className="font-semibold text-foreground">Not paid:</span> exchange, trade-in, drop-off, refund, free item.</li>
          <li><span className="font-semibold text-foreground">From {shortDay(data.liveFrom)}:</span> the days before were a trial.</li>
          {data.viewer === 'contractor' && data.ridersCount > 1 && (
            <li><span className="font-semibold text-foreground">All your riders together,</span> at your rate of {rs(data.rate)}; each client shows which rider delivered.</li>
          )}
          <li>If a day does not match your notebook, tap it and send the office the client that is missing or extra.</li>
        </ul>
      )}
    </section>
  )
}

function ClientRow({ client, index, day }: { client: PayCalendarClient; index: number | null; day: string }) {
  const notPaidType = client.orders.find((o) => o.salesType && NOT_PAID_LABEL[o.salesType])?.salesType
  return (
    <li className={cn('flex gap-2.5 px-3 py-2.5', !client.paid && 'opacity-70')}>
      <span
        className={cn(
          'mt-0.5 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums',
          client.paid ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground',
        )}
        aria-hidden="true"
      >
        {index ?? '-'}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-xs font-semibold text-foreground">{client.name}</p>
          {client.paid ? (
            <span className="shrink-0 text-[10px] font-semibold text-emerald-500">Paid</span>
          ) : (
            <span className="shrink-0 text-[10px] font-semibold text-muted-foreground">Not paid{notPaidType ? ` · ${NOT_PAID_LABEL[notPaidType]}` : ''}</span>
          )}
        </div>
        <p className="truncate text-[10px] text-muted-foreground">
          {[client.locality, client.phone, client.rider].filter(Boolean).join(' · ')}
        </p>
        <ul className="mt-1 space-y-0.5">
          {client.orders.map((o, j) => (
            <li key={`${o.code}-${j}`} className="flex items-center gap-1.5 text-[10px] text-foreground/80">
              <Package className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate">
                {o.qty && o.qty > 1 ? `${o.qty} x ` : ''}{o.products || 'Order'}
                {o.code && <span className="text-muted-foreground"> · {o.code}</span>}
              </span>
              {o.booked && o.booked !== day && (
                <span className="shrink-0 rounded bg-violet-500/15 px-1 text-[9px] font-medium text-violet-400">booked {shortDay(o.booked)}</span>
              )}
            </li>
          ))}
        </ul>
        {client.orders.length > 1 && client.paid && (
          <p className="mt-1 text-[10px] font-medium text-amber-500">{client.orders.length} orders, same client = 1 paid delivery</p>
        )}
      </div>
    </li>
  )
}
