'use client'

import { useMemo, useState } from 'react'
import { CalendarDays, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { MAX_EXTEND_DAYS, MIN_EXTEND_DAYS, planExtension } from '@/lib/ads/extension-plan'
import { USD_TO_RS } from '@/lib/ads/currency'

export type ExtendTarget = {
  id: string
  name: string
  stopTime: string
  /** USD minor units, as Facebook stores them. */
  lifetime: number
  remaining: number
}

const QUICK_DAYS = [4, 7, 10, 14, 30]
const DAY_MS = 86_400_000

const rs = (minor: number) => `Rs ${Math.round((minor / 100) * USD_TO_RS).toLocaleString('en-US')}`
const usd = (minor: number) => `$${(minor / 100).toFixed(2)}`
const dayLabel = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
const startOfDay = (t: number) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d
}

/**
 * Pick which campaigns (tick several), how many days (count or calendar), and
 * whether the extra days get money:
 *  - Add budget: each extra day at the campaign's own pace, $1/day minimum.
 *  - Keep budget: only the date moves; what is left is spread over more days.
 *    Facebook refuses a schedule under $1/day, so a campaign that cannot cover
 *    that gets exactly the shortfall ("catch-up"), shown before confirming.
 */
export function ExtendDialog({
  candidates,
  initialSelected,
  open,
  busy,
  progress,
  status,
  onOpenChange,
  onConfirm,
}: {
  /** Every campaign that can be extended; the ticked ones are extended. */
  candidates: ExtendTarget[]
  initialSelected: string[]
  open: boolean
  busy: boolean
  progress?: { done: number; total: number } | null
  /** What is happening right now (waiting for Facebook, retrying in Ns…). */
  status?: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: (days: number, ids: string[], addBudget: boolean) => void
}) {
  const [days, setDays] = useState(MIN_EXTEND_DAYS)
  const [addBudget, setAddBudget] = useState(true)
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialSelected))
  const [showAll, setShowAll] = useState(false)
  const now = Date.now()

  // Ticked first, then the rest by soonest end; the list is short by default.
  const ordered = useMemo(() => {
    const initial = new Set(initialSelected)
    return [...candidates].sort((a, b) => Number(initial.has(b.id)) - Number(initial.has(a.id)) || new Date(a.stopTime).getTime() - new Date(b.stopTime).getTime())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates])
  const visible = showAll ? ordered : ordered.filter((c, i) => selected.has(c.id) || i < Math.max(8, initialSelected.length + 4))
  const targets = ordered.filter((c) => selected.has(c.id))

  // The calendar counts from the LATEST current end date among the ticked
  // campaigns, so the picked day is every one's end date once extended.
  const anchor = useMemo(() => {
    const ends = targets.map((t) => new Date(t.stopTime).getTime()).filter((t) => !Number.isNaN(t))
    return startOfDay(Math.max(now, ...(ends.length ? ends : [now])))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, candidates])
  const picked = new Date(anchor.getTime() + days * DAY_MS)

  const plans = useMemo(
    () => new Map(ordered.map((t) => [t.id, planExtension({ lifetime: t.lifetime, remaining: t.remaining, stopTime: t.stopTime, extraDays: days, now, addBudget })])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ordered, days, addBudget],
  )
  const total = targets.reduce((sum, t) => sum + (plans.get(t.id)?.added ?? 0), 0)
  const needFloor = targets.filter((t) => (plans.get(t.id)?.topUp ?? 0) > 0).length
  const single = targets.length === 1

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const setFromDate = (d: Date | undefined) => {
    if (!d) return
    const n = Math.round((startOfDay(d.getTime()).getTime() - anchor.getTime()) / DAY_MS)
    setDays(Math.min(MAX_EXTEND_DAYS, Math.max(MIN_EXTEND_DAYS, n)))
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      {/* sm:max-w-3xl, not max-w-3xl: the base dialog's own sm:max-w-lg won at
          every screen size and squeezed the table into a sliver. */}
      <DialogContent className="max-h-[92dvh] w-[calc(100vw-1.5rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{single ? `Extend ${targets[0]?.name ?? ''}` : `Extend ${targets.length} campaign${targets.length === 1 ? '' : 's'}`}</DialogTitle>
          <DialogDescription>Tick the campaigns, choose the days, and whether the extra days get money.</DialogDescription>
        </DialogHeader>

        {/* Money mode */}
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Budget for the extra days">
          <button
            type="button"
            role="radio"
            aria-checked={addBudget}
            onClick={() => setAddBudget(true)}
            className={`rounded-lg border p-2.5 text-left transition-colors ${addBudget ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted'}`}
          >
            <p className="text-sm font-semibold">Add budget</p>
            <p className="text-[11px] text-muted-foreground">Extra days at the campaign&apos;s own pace, at least $1 a day</p>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!addBudget}
            onClick={() => setAddBudget(false)}
            className={`rounded-lg border p-2.5 text-left transition-colors ${!addBudget ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted'}`}
          >
            <p className="text-sm font-semibold">Keep budget</p>
            <p className="text-[11px] text-muted-foreground">Only the date moves; what is left is spread over more days</p>
          </button>
        </div>

        <div className="grid gap-4 md:grid-cols-[auto_1fr]">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days to add">
              {QUICK_DAYS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setDays(n)}
                  aria-pressed={days === n}
                  className={`h-8 rounded-md border px-3 text-xs font-semibold transition-colors ${
                    days === n ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  +{n}d
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Days to add
              <input
                type="number"
                min={MIN_EXTEND_DAYS}
                max={MAX_EXTEND_DAYS}
                value={days}
                onChange={(e) => {
                  const n = Number.parseInt(e.target.value, 10)
                  if (Number.isFinite(n)) setDays(Math.min(MAX_EXTEND_DAYS, Math.max(MIN_EXTEND_DAYS, n)))
                }}
                className="h-8 w-20 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              />
            </label>
            <div className="w-fit max-w-full overflow-hidden rounded-lg border border-border">
              <Calendar
                mode="single"
                selected={picked}
                onSelect={setFromDate}
                defaultMonth={picked}
                disabled={[{ before: new Date(anchor.getTime() + MIN_EXTEND_DAYS * DAY_MS) }, { after: new Date(anchor.getTime() + MAX_EXTEND_DAYS * DAY_MS) }]}
              />
            </div>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
              {single ? 'New end' : 'Latest new end'}: <span className="font-semibold text-foreground">{dayLabel(picked)}</span>
            </p>
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border border-border p-2">
                <p className="text-[11px] text-muted-foreground">Campaigns</p>
                <p className="text-base font-bold">{targets.length}</p>
              </div>
              <div className="rounded-lg border border-border p-2">
                <p className="text-[11px] text-muted-foreground">Budget added</p>
                <p className="text-base font-bold text-amber-500">{rs(total)}</p>
              </div>
              <div className="rounded-lg border border-border p-2">
                <p className="text-[11px] text-muted-foreground">{addBudget ? 'At $1/day' : 'Need FB minimum'}</p>
                <p className="text-base font-bold">{addBudget ? targets.filter((t) => plans.get(t.id)?.minRate).length : needFloor} of {targets.length}</p>
              </div>
            </div>

            <div className="max-h-80 overflow-y-auto rounded-lg border border-border">
              <table className="w-full text-xs">
                <thead className="sticky top-0 z-10 bg-card text-left text-muted-foreground">
                  <tr>
                    <th className="w-8 px-2 py-1.5">
                      <input
                        type="checkbox"
                        aria-label="Tick all shown"
                        checked={visible.length > 0 && visible.every((c) => selected.has(c.id))}
                        onChange={(e) => setSelected((prev) => {
                          const next = new Set(prev)
                          for (const c of visible) if (e.target.checked) next.add(c.id); else next.delete(c.id)
                          return next
                        })}
                        className="h-3.5 w-3.5 accent-amber-500"
                      />
                    </th>
                    <th className="px-2 py-1.5 font-medium">Campaign</th>
                    <th className="px-2 py-1.5 font-medium">Ends now</th>
                    <th className="px-2 py-1.5 font-medium">New end</th>
                    <th className="px-2 py-1.5 text-right font-medium">Per day</th>
                    <th className="px-2 py-1.5 text-right font-medium">Adds</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((t) => {
                    const plan = plans.get(t.id) ?? null
                    const on = selected.has(t.id)
                    return (
                      <tr key={t.id} className={`border-t border-border/60 ${on ? '' : 'opacity-55'}`} onClick={() => !busy && toggle(t.id)}>
                        <td className="px-2 py-1.5">
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => toggle(t.id)}
                            onClick={(e) => e.stopPropagation()}
                            aria-label={`Extend ${t.name}`}
                            disabled={busy}
                            className="h-3.5 w-3.5 accent-amber-500"
                          />
                        </td>
                        <td className="max-w-[12rem] cursor-pointer truncate px-2 py-1.5" title={t.name}>{t.name}</td>
                        <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">
                          {dayLabel(new Date(t.stopTime))}
                          {plan ? <span className="block text-[10px]">{plan.daysLeft === 0 ? 'ended' : `${plan.daysLeft}d left`}</span> : null}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5">{plan ? dayLabel(new Date(plan.newEnd)) : '-'}</td>
                        <td className="whitespace-nowrap px-2 py-1.5 text-right">
                          {plan ? (
                            <>
                              {usd(plan.perDay)}
                              <span className={`block text-[10px] ${plan.minRate || (!addBudget && plan.topUp > 0) ? 'text-amber-500' : 'text-muted-foreground'}`}>
                                {addBudget ? (plan.minRate ? `min $1 (pace ${usd(plan.pace)})` : 'own pace') : 'spread'}
                              </span>
                            </>
                          ) : '-'}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5 text-right font-semibold">
                          {plan ? rs(plan.added) : '-'}
                          {plan && plan.topUp > 0 ? (
                            <span className="block text-[10px] font-normal text-muted-foreground" title="Facebook needs at least $1 for every scheduled day">
                              {addBudget ? `incl. ${rs(plan.topUp)} catch-up` : 'FB minimum'}
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {ordered.length > visible.length || showAll ? (
              <button type="button" onClick={() => setShowAll((v) => !v)} className="w-fit text-xs font-medium text-primary hover:underline">
                {showAll ? 'Show fewer' : `Show all ${ordered.length} running campaigns`}
              </button>
            ) : null}
            {targets.some((t) => (plans.get(t.id)?.topUp ?? 0) > 0) ? (
              <p className="text-[11px] text-muted-foreground">
                {addBudget
                  ? '"Catch-up": Facebook refuses a schedule under $1 for any day, so a campaign whose remaining days are underfunded gets the difference too.'
                  : '"FB minimum": these campaigns have less than $1 a day left for the new dates, and Facebook refuses that, so they get exactly the missing amount. The others get no money.'}
              </p>
            ) : null}
          </div>
        </div>

        {busy && status ? (
          <p role="status" className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
            {status}
          </p>
        ) : null}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => onConfirm(days, targets.map((t) => t.id), addBudget)} disabled={busy || targets.length === 0} className="gap-2">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {busy && progress
              ? `Extending ${progress.done}/${progress.total}…`
              : `Extend ${targets.length > 1 ? `${targets.length} ` : ''}by ${days} days · ${total > 0 ? rs(total) : 'no extra money'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
