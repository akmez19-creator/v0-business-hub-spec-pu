'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { juiceIsDue, juiceShort, type JuiceDay } from '@/lib/juice-shortage'

/** The store's count of one round: what the orders said vs what was in the bag. */
export interface StoreCount {
  /** Round day (the deliveries' day). */
  date: string
  expected: number
  counted: number
  note: string | null
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const fmtRs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`

/** The reason the store wrote ("Fuel", "to be settled by the rider"), without the amount or the edit log. */
function reasonFrom(note: string | null) {
  const part = note?.split('|').map((p) => p.trim()).find((p) => /^SHORTAGE/i.test(p))
  return part?.replace(/^SHORTAGE\s+Rs\s*[\d,.]+\s*(acknowledged)?:?\s*/i, '').trim() || null
}

function dayLabel(ymd: string) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
}

interface Day {
  date: string
  cash: StoreCount | null
  cashShort: number
  juice: JuiceDay | null
  /** Juice not sent, counted as due (the round is older than yesterday). */
  juiceShort: number
  /** Juice not sent yet but still inside its day of grace. */
  juiceAwaiting: number
}

/**
 * Every shortage, month by month (owner, 5 Dec: "only the shortage as a calendar ... the shortage from past
 * month is still due", then "need to consider the shortage for juice also"). CASH = what the store counted
 * below what the orders said. JUICE = Juice the delivered orders say was paid that never went into the
 * contractor's transfer (lib/juice-shortage.ts). Nothing records a shortage being paid back, so every short
 * round since the first is still owed; surpluses are not netted.
 */
export function ShortageCalendar({ counts, juice = [], today, roundBase, settled = 0, settledThrough }: {
  /** Admin marked every cash / Juice shortage on or before these days as settled outside the app. */
  settledThrough?: { cash: string | null; juice: string | null }
  /** Shortages already taken off a payout (Rider pay > Pay & settle): lowers the "still due" total; the days stay as history. */
  settled?: number
  counts: StoreCount[]
  juice?: JuiceDay[]
  /** Mauritius day, for the Juice day of grace. */
  today: string
  /** Round page; `?date=<day>` is appended. */
  roundBase?: string
}) {
  const { flagged, months, cashTotal, juiceTotal, awaitingTotal } = useMemo(() => {
    const all = new Map<string, Day>()
    const at = (date: string) => all.get(date) ?? { date, cash: null, cashShort: 0, juice: null, juiceShort: 0, juiceAwaiting: 0 }
    const cashCleared = (d: string) => !!settledThrough?.cash && d <= settledThrough.cash
    const juiceCleared = (d: string) => !!settledThrough?.juice && d <= settledThrough.juice
    for (const c of counts) all.set(c.date, { ...at(c.date), cash: c, cashShort: cashCleared(c.date) ? 0 : Math.max(0, c.expected - c.counted) })
    for (const j of juice) {
      const gap = juiceCleared(j.date) ? 0 : juiceShort(j)
      const due = juiceIsDue(j.date, today)
      all.set(j.date, { ...at(j.date), juice: j, juiceShort: due ? gap : 0, juiceAwaiting: due ? 0 : gap })
    }
    const flagged = new Map([...all].filter(([, d]) => d.cashShort + d.juiceShort + d.juiceAwaiting > 0))
    const keys = [...new Set([...flagged.keys()].map((d) => d.slice(0, 7)))].sort((a, b) => b.localeCompare(a))
    const months = keys.map((key) => {
      const [y, m] = key.split('-').map(Number)
      const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
      const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7
      const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${key}-${String(i + 1).padStart(2, '0')}`)]
      while (cells.length % 7) cells.push(null)
      const rows = [...flagged.values()].filter((d) => d.date.startsWith(key) && d.cashShort + d.juiceShort > 0)
      return {
        key,
        label: new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
        cells,
        total: rows.reduce((s, d) => s + d.cashShort + d.juiceShort, 0),
        days: rows.length,
      }
    })
    const list = [...flagged.values()]
    return {
      flagged,
      months,
      cashTotal: list.reduce((s, d) => s + d.cashShort, 0),
      juiceTotal: list.reduce((s, d) => s + d.juiceShort, 0),
      awaitingTotal: list.reduce((s, d) => s + d.juiceAwaiting, 0),
    }
  }, [counts, juice, today, settledThrough?.cash, settledThrough?.juice])
  const [picked, setPicked] = useState<string | null>(null)
  const cleanDays = useMemo(() => new Set([...counts.map((c) => c.date), ...juice.map((j) => j.date)]), [counts, juice])

  if (!flagged.size) return null
  const sel = picked ? flagged.get(picked) ?? null : null
  const total = Math.max(0, cashTotal + juiceTotal - settled)
  const shortRounds = [...flagged.values()].filter((d) => d.cashShort + d.juiceShort > 0).length

  return (
    <section aria-labelledby="shortage-title" className="flex flex-col gap-3 rounded-xl border border-red-500/30 bg-red-500/5 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="shortage-title" className="flex items-center gap-1.5 text-sm font-semibold text-red-500">
            <AlertTriangle className="size-4" aria-hidden="true" />
            Shortage still due
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {shortRounds} {shortRounds === 1 ? 'round' : 'rounds'} short · Cash {fmtRs(cashTotal)} · Juice {fmtRs(juiceTotal)}
          </p>
          {settled > 0 && <p className="text-xs text-emerald-500">{fmtRs(settled)} already taken off his pay</p>}
          {(settledThrough?.cash || settledThrough?.juice) && (
            <p className="text-xs text-emerald-500">
              Settled outside the app: {[settledThrough.cash && `cash up to ${settledThrough.cash.slice(8)}/${settledThrough.cash.slice(5, 7)}`, settledThrough.juice && `Juice up to ${settledThrough.juice.slice(8)}/${settledThrough.juice.slice(5, 7)}`].filter(Boolean).join(' · ')}
            </p>
          )}
          {awaitingTotal > 0 && <p className="text-xs text-amber-500">{fmtRs(awaitingTotal)} Juice awaiting transfer (not due yet)</p>}
        </div>
        <p className="text-xl font-bold tabular-nums text-red-500">{fmtRs(total)}</p>
      </div>

      {months.map((month) => (
        <div key={month.key} className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between">
            <h3 className="text-xs font-semibold">{month.label}</h3>
            <p className="text-xs tabular-nums text-red-500">
              {fmtRs(month.total)} <span className="text-muted-foreground">· {month.days} {month.days === 1 ? 'day' : 'days'}</span>
            </p>
          </div>
          <div className="grid grid-cols-7 gap-1" role="grid" aria-label={`Shortages in ${month.label}`}>
            {WEEKDAYS.map((w) => (
              <div key={w} role="columnheader" className="text-center text-[10px] font-medium uppercase text-muted-foreground">{w}</div>
            ))}
            {month.cells.map((day, i) => {
              if (!day) return <div key={`blank-${i}`} aria-hidden="true" />
              const d = flagged.get(day)
              const n = Number(day.slice(8))
              if (!d) {
                return (
                  <div key={day} role="gridcell" aria-label={`${dayLabel(day)}${cleanDays.has(day) ? ': no shortage' : ''}`} className="flex h-12 flex-col items-center justify-center rounded-md bg-background/40 text-[11px] text-muted-foreground">
                    {n}
                    {cleanDays.has(day) && <span className="mt-0.5 size-1 rounded-full bg-emerald-500" aria-hidden="true" />}
                  </div>
                )
              }
              const due = d.cashShort + d.juiceShort
              const waiting = due === 0
              return (
                <button
                  key={day}
                  type="button"
                  role="gridcell"
                  aria-pressed={picked === day}
                  aria-label={waiting ? `${dayLabel(day)}: ${fmtRs(d.juiceAwaiting)} Juice awaiting transfer` : `${dayLabel(day)}: short ${fmtRs(due)}${d.juiceShort ? `, of which Juice ${fmtRs(d.juiceShort)}` : ''}`}
                  onClick={() => setPicked(picked === day ? null : day)}
                  className={cn(
                    'relative flex h-12 flex-col items-center justify-center rounded-md border text-[11px] font-semibold transition-colors',
                    waiting ? 'border-amber-500/40 bg-amber-500/10 text-amber-500 hover:bg-amber-500/20' : 'border-red-500/40 bg-red-500/15 text-red-500 hover:bg-red-500/25',
                    picked === day && (waiting ? 'border-amber-500 bg-amber-500/25' : 'border-red-500 bg-red-500/30'),
                  )}
                >
                  {n}
                  <span className="text-[10px] font-medium tabular-nums leading-tight">{waiting ? 'Juice' : `-${Math.round(due).toLocaleString('en-US')}`}</span>
                  {d.juiceShort > 0 && <span className="absolute right-0.5 top-0.5 rounded-sm bg-sky-500/20 px-0.5 text-[8px] font-bold leading-tight text-sky-500" aria-hidden="true">J</span>}
                </button>
              )
            })}
          </div>
        </div>
      ))}

      {sel ? (
        <div role="status" className="flex flex-col gap-1 rounded-lg bg-background/60 px-3 py-2.5 text-xs">
          <p className="font-semibold">{dayLabel(sel.date)} round</p>
          <p className="pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Cash</p>
          {sel.cash ? (
            <>
              <div className="flex justify-between"><span className="text-muted-foreground">Expected from the orders</span><span className="tabular-nums">{fmtRs(sel.cash.expected)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Counted by the store</span><span className="tabular-nums">{fmtRs(sel.cash.counted)}</span></div>
              <div className={cn('flex justify-between font-semibold', sel.cashShort ? 'text-red-500' : 'text-emerald-500')}><span>{sel.cashShort ? 'Short' : 'Matched'}</span><span className="tabular-nums">{sel.cashShort ? `-${fmtRs(sel.cashShort)}` : fmtRs(0)}</span></div>
              {reasonFrom(sel.cash.note) && <p className="leading-relaxed text-amber-500 text-pretty">Store note: {reasonFrom(sel.cash.note)}</p>}
            </>
          ) : (
            <p className="text-muted-foreground">Not counted by the store.</p>
          )}
          <p className="pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Juice</p>
          {sel.juice ? (
            <>
              <div className="flex justify-between"><span className="text-muted-foreground">Juice from the orders</span><span className="tabular-nums">{fmtRs(sel.juice.expected)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">In the contractor&apos;s transfer</span><span className="tabular-nums">{fmtRs(sel.juice.sent)}</span></div>
              {sel.juiceShort > 0 ? (
                <div className="flex justify-between font-semibold text-red-500"><span>Short</span><span className="tabular-nums">-{fmtRs(sel.juiceShort)}</span></div>
              ) : sel.juiceAwaiting > 0 ? (
                <div className="flex justify-between font-semibold text-amber-500"><span>Awaiting transfer (due after tomorrow)</span><span className="tabular-nums">{fmtRs(sel.juiceAwaiting)}</span></div>
              ) : (
                <div className="flex justify-between font-semibold text-emerald-500"><span>All sent</span><span className="tabular-nums">{fmtRs(0)}</span></div>
              )}
            </>
          ) : (
            <p className="text-muted-foreground">No Juice payment this round.</p>
          )}
          <div className="mt-1 flex justify-between border-t border-border pt-1.5 font-semibold text-red-500"><span>Total short</span><span className="tabular-nums">-{fmtRs(sel.cashShort + sel.juiceShort)}</span></div>
          {roundBase && (
            <Link href={`${roundBase}?date=${sel.date}`} className="mt-1 flex min-h-11 items-center justify-center rounded-md border border-red-500/40 text-xs font-semibold text-red-500 hover:bg-red-500/10">
              Open the round sheet: every order and its money
            </Link>
          )}
        </div>
      ) : (
        <p className="text-[11px] leading-relaxed text-muted-foreground">Tap a day: red = short (J = Juice not sent), amber = Juice of the last round not sent yet. A green dot is a round with nothing short.</p>
      )}
    </section>
  )
}
