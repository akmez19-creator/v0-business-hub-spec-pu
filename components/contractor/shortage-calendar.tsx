'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'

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

/**
 * Every shortage the store counted, month by month (owner, 5 Dec: "only the shortage as a calendar ...
 * the shortage from past month is still due"). Nothing records a shortage being paid back, so every
 * short round since the first count is still owed. Surpluses are not netted against it.
 */
export function ShortageCalendar({ counts, roundBase }: { counts: StoreCount[]; /** Round page; `?date=<day>` is appended. */ roundBase?: string }) {
  const { short, months, total } = useMemo(() => {
    const short = new Map<string, StoreCount>()
    for (const c of counts) if (c.counted < c.expected) short.set(c.date, c)
    const keys = [...new Set([...short.keys()].map((d) => d.slice(0, 7)))].sort((a, b) => b.localeCompare(a))
    const months = keys.map((key) => {
      const [y, m] = key.split('-').map(Number)
      const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
      const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7
      const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${key}-${String(i + 1).padStart(2, '0')}`)]
      while (cells.length % 7) cells.push(null)
      const rows = [...short.values()].filter((c) => c.date.startsWith(key))
      return {
        key,
        label: new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
        cells,
        total: rows.reduce((s, c) => s + c.expected - c.counted, 0),
        days: rows.length,
      }
    })
    const total = [...short.values()].reduce((s, c) => s + c.expected - c.counted, 0)
    return { short, months, total }
  }, [counts])
  const [picked, setPicked] = useState<string | null>(null)
  const countedDays = useMemo(() => new Set(counts.map((c) => c.date)), [counts])

  if (!short.size) return null
  const sel = picked ? short.get(picked) ?? null : null

  return (
    <section aria-labelledby="shortage-title" className="flex flex-col gap-3 rounded-xl border border-red-500/30 bg-red-500/5 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="shortage-title" className="flex items-center gap-1.5 text-sm font-semibold text-red-500">
            <AlertTriangle className="size-4" aria-hidden="true" />
            Cash shortage still due
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {short.size} {short.size === 1 ? 'round' : 'rounds'} short, counted by the store
          </p>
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
              const s = short.get(day)
              const n = Number(day.slice(8))
              if (!s) {
                return (
                  <div key={day} role="gridcell" aria-label={`${dayLabel(day)}${countedDays.has(day) ? ': no shortage' : ''}`} className="flex h-12 flex-col items-center justify-center rounded-md bg-background/40 text-[11px] text-muted-foreground">
                    {n}
                    {countedDays.has(day) && <span className="mt-0.5 size-1 rounded-full bg-emerald-500" aria-hidden="true" />}
                  </div>
                )
              }
              const amount = s.expected - s.counted
              return (
                <button
                  key={day}
                  type="button"
                  role="gridcell"
                  aria-pressed={picked === day}
                  aria-label={`${dayLabel(day)}: short ${fmtRs(amount)}`}
                  onClick={() => setPicked(picked === day ? null : day)}
                  className={cn(
                    'flex h-12 flex-col items-center justify-center rounded-md border border-red-500/40 bg-red-500/15 text-[11px] font-semibold text-red-500 transition-colors hover:bg-red-500/25',
                    picked === day && 'border-red-500 bg-red-500/30',
                  )}
                >
                  {n}
                  <span className="text-[10px] font-medium tabular-nums leading-tight">-{Math.round(amount).toLocaleString('en-US')}</span>
                </button>
              )
            })}
          </div>
        </div>
      ))}

      {sel ? (
        <div role="status" className="flex flex-col gap-1 rounded-lg bg-background/60 px-3 py-2.5 text-xs">
          <p className="font-semibold">{dayLabel(sel.date)} round</p>
          <div className="flex justify-between"><span className="text-muted-foreground">Expected from the orders</span><span className="tabular-nums">{fmtRs(sel.expected)}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Counted by the store</span><span className="tabular-nums">{fmtRs(sel.counted)}</span></div>
          <div className="flex justify-between font-semibold text-red-500"><span>Short</span><span className="tabular-nums">-{fmtRs(sel.expected - sel.counted)}</span></div>
          {reasonFrom(sel.note) && <p className="leading-relaxed text-amber-500 text-pretty">Store note: {reasonFrom(sel.note)}</p>}
          {roundBase && (
            <Link href={`${roundBase}?date=${sel.date}`} className="mt-1 flex min-h-11 items-center justify-center rounded-md border border-red-500/40 text-xs font-semibold text-red-500 hover:bg-red-500/10">
              Open the round sheet: every order and its money
            </Link>
          )}
        </div>
      ) : (
        <p className="text-[11px] leading-relaxed text-muted-foreground">Tap a red day to see what was expected, what the store counted and its note. A green dot is a round counted with no shortage.</p>
      )}
    </section>
  )
}
