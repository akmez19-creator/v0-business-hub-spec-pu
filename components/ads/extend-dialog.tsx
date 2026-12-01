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
 * Pick how many days to add, by count or by end date on a calendar, and see
 * per campaign: when it ends now, when it will end, the daily rate the extra
 * days get (its own pace, or $1/day when the pace is under $1), and the money
 * added. One campaign or a whole batch use the same dialog.
 */
export function ExtendDialog({
  targets,
  open,
  busy,
  progress,
  status,
  onOpenChange,
  onConfirm,
}: {
  targets: ExtendTarget[]
  open: boolean
  busy: boolean
  progress?: { done: number; total: number } | null
  /** What is happening right now (waiting for Facebook, retrying in Ns…). */
  status?: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: (days: number) => void
}) {
  const [days, setDays] = useState(MIN_EXTEND_DAYS)
  const now = Date.now()

  // The calendar counts from the LATEST current end date in the batch, so the
  // picked day is the end date of every campaign once they are all extended.
  const anchor = useMemo(() => {
    const ends = targets.map((t) => new Date(t.stopTime).getTime()).filter((t) => !Number.isNaN(t))
    return startOfDay(Math.max(now, ...(ends.length ? ends : [now])))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets])
  const picked = new Date(anchor.getTime() + days * DAY_MS)

  const plans = useMemo(
    () => targets.map((t) => ({ t, plan: planExtension({ lifetime: t.lifetime, remaining: t.remaining, stopTime: t.stopTime, extraDays: days, now }) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [targets, days],
  )
  const total = plans.reduce((sum, p) => sum + (p.plan?.added ?? 0), 0)
  const atMin = plans.filter((p) => p.plan?.minRate).length
  const single = targets.length === 1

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
          <DialogTitle>{single ? `Extend ${targets[0]?.name ?? ''}` : `Extend ${targets.length} ending campaigns`}</DialogTitle>
          <DialogDescription>
            Each extra day is funded at the campaign&apos;s own pace (what is left ÷ days left). When that is under $1 a day, each extra day gets $1.
          </DialogDescription>
        </DialogHeader>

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
                <p className="text-[11px] text-muted-foreground">Adding</p>
                <p className="text-base font-bold">+{days} days</p>
              </div>
              <div className="rounded-lg border border-border p-2">
                <p className="text-[11px] text-muted-foreground">Budget added</p>
                <p className="text-base font-bold text-amber-500">{rs(total)}</p>
              </div>
              <div className="rounded-lg border border-border p-2">
                <p className="text-[11px] text-muted-foreground">At $1/day</p>
                <p className="text-base font-bold">{atMin} of {targets.length}</p>
              </div>
            </div>
            <div className="max-h-80 overflow-y-auto rounded-lg border border-border">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-card text-left text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 font-medium">Campaign</th>
                    <th className="px-2 py-1.5 font-medium">Ends now</th>
                    <th className="px-2 py-1.5 font-medium">New end</th>
                    <th className="px-2 py-1.5 text-right font-medium">Per day</th>
                    <th className="px-2 py-1.5 text-right font-medium">Adds</th>
                  </tr>
                </thead>
                <tbody>
                  {plans.map(({ t, plan }) => (
                    <tr key={t.id} className="border-t border-border/60">
                      <td className="max-w-[12rem] truncate px-2 py-1.5" title={t.name}>{t.name}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">
                        {dayLabel(new Date(t.stopTime))}
                        {plan ? <span className="block text-[10px]">{plan.daysLeft === 0 ? 'ended' : `${plan.daysLeft}d left`}</span> : null}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5">{plan ? dayLabel(new Date(plan.newEnd)) : '-'}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right">
                        {plan ? (
                          <>
                            {usd(plan.perDay)}
                            <span className={`block text-[10px] ${plan.minRate ? 'text-amber-500' : 'text-muted-foreground'}`}>
                              {plan.minRate ? `min $1 (pace ${usd(plan.pace)})` : 'own pace'}
                            </span>
                          </>
                        ) : '-'}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right font-semibold">
                        {plan ? rs(plan.added) : '-'}
                        {plan && plan.topUp > 0 ? (
                          <span className="block text-[10px] font-normal text-muted-foreground" title="Facebook needs at least $1 for each day already scheduled too">
                            incl. {rs(plan.topUp)} catch-up
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {plans.some((p) => p.plan && p.plan.topUp > 0) ? (
              <p className="text-[11px] text-muted-foreground">
                &quot;Catch-up&quot;: Facebook refuses a schedule under $1 for any day, so a campaign whose remaining days are underfunded gets the difference too.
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
          <Button onClick={() => onConfirm(days)} disabled={busy || targets.length === 0} className="gap-2">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {busy && progress ? `Extending ${progress.done}/${progress.total}…` : `Extend ${single ? '' : `${targets.length} `}by ${days} days · ${rs(total)}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
