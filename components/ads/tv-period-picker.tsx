'use client'

import { useState } from 'react'
import { CalendarDays, ChevronDown } from 'lucide-react'
import { type TvPeriod, periodLabel, mruToday } from '@/lib/ads/tv-period'

const QUICK: { label: string; period: TvPeriod }[] = [
  { label: 'Today', period: { kind: 'today' } },
  { label: 'Yesterday', period: { kind: 'yesterday' } },
  { label: '7 days', period: { kind: 'last_7d' } },
  { label: 'Month', period: { kind: 'this_month' } },
  { label: 'All time', period: { kind: 'all' } },
]

function sameQuick(a: TvPeriod, b: TvPeriod) {
  return a.kind === b.kind && a.kind !== 'day' && a.kind !== 'month'
}

/**
 * The wall's period control: five quick buttons plus "any day" / "any month"
 * inputs. Every tile, row, chip and revenue figure on the wall follows it -
 * spend from Facebook and clients from the system for the SAME days.
 */
export function TvPeriodPicker({ period, onChange }: { period: TvPeriod; onChange: (p: TvPeriod) => void }) {
  const [open, setOpen] = useState(false)
  const today = mruToday()
  const custom = period.kind === 'day' || period.kind === 'month'
  const live = period.kind === 'today'

  return (
    <div className="relative flex items-center gap-1 rounded-lg border border-border bg-card p-1" role="group" aria-label="Period">
      {QUICK.map((q) => {
        const active = sameQuick(period, q.period)
        return (
          <button
            key={q.label}
            type="button"
            onClick={() => onChange(q.period)}
            aria-pressed={active}
            className={`h-7 rounded-md px-2.5 text-xs font-semibold transition-colors ${
              active
                ? q.period.kind === 'today'
                  ? 'bg-emerald-500 text-black'
                  : 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            {q.label}
          </button>
        )
      })}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-semibold transition-colors ${
          custom ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
        }`}
        title="Pick any day or any month"
      >
        <CalendarDays className="h-3.5 w-3.5" />
        {custom ? periodLabel(period) : 'Pick'}
        <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {!live && (
        <span className="ml-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-400" title="Past periods are a fixed picture; Today is the live feed">
          History
        </span>
      )}

      {open && (
        <div
          role="dialog"
          aria-label="Pick a day or a month"
          className="absolute right-0 top-full z-50 mt-2 flex w-72 flex-col gap-3 rounded-xl border border-border bg-popover p-3 shadow-2xl"
        >
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            One day
            <input
              type="date"
              max={today}
              value={period.kind === 'day' ? period.date : ''}
              onChange={(e) => {
                if (!e.target.value) return
                onChange(e.target.value === today ? { kind: 'today' } : { kind: 'day', date: e.target.value })
                setOpen(false)
              }}
              className="h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground [color-scheme:dark]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            Whole month
            <input
              type="month"
              max={today.slice(0, 7)}
              value={period.kind === 'month' ? period.month : ''}
              onChange={(e) => {
                if (!e.target.value) return
                onChange({ kind: 'month', month: e.target.value })
                setOpen(false)
              }}
              className="h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground [color-scheme:dark]"
            />
          </label>
          <p className="text-[11px] leading-snug text-muted-foreground">
            Spend comes from Facebook for those days; clients are the orders the team entered on those days.
            Ads with no spend in the period drop off the wall.
          </p>
        </div>
      )}
    </div>
  )
}
