'use client'

import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowRight, CalendarDays, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { MAX_EXTEND_DAYS, MIN_EXTEND_DAYS, planExtension } from '@/lib/ads/extension-plan'
import { USD_TO_RS } from '@/lib/ads/currency'
import { MAURITIUS_TZ } from '@/lib/business-date'
import { mruToday } from '@/lib/ads/tv-period'
import s from './extend-tablet.module.css'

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
const muDate = new Intl.DateTimeFormat('en-GB', { timeZone: MAURITIUS_TZ, day: 'numeric', month: 'short', year: 'numeric' })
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
  tablet = false,
  blocked: stale = false,
  candidates,
  initialSelected,
  open,
  busy,
  progress,
  status,
  onOpenChange,
  onConfirm,
}: {
  tablet?: boolean
  /** Ad data is no longer current. An already accepted batch still runs. */
  blocked?: boolean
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
  const [dayDraft, setDayDraft] = useState<string | null>(null)
  const now = Date.now()

  // Ticked first, then the rest by soonest end; the list is short by default.
  const ordered = useMemo(() => {
    const initial = new Set(initialSelected)
    return [...candidates].sort((a, b) => Number(initial.has(b.id)) - Number(initial.has(a.id)) || new Date(a.stopTime).getTime() - new Date(b.stopTime).getTime())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates])
  const visible = showAll ? ordered : ordered.filter((c, i) => selected.has(c.id) || i < Math.max(8, initialSelected.length + 4))
  const targets = ordered.filter((c) => selected.has(c.id))

  // The calendar uses the latest end as its anchor. Every campaign gets
  // the same number of days, so their individual end dates can differ.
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

  if (tablet) {
    const latest = Math.max(now, ...targets.map(t => Date.parse(t.stopTime)).filter(Number.isFinite))
    const endDay = (n: number) => mruToday(new Date(latest + n * DAY_MS))
    const chooseDays = (n: number) => {
      setDayDraft(null)
      setDays(n)
    }
    const allShown = visible.length > 0 && visible.every(c => selected.has(c.id))
    const floor = targets.reduce((sum, t) => sum + (plans.get(t.id)?.topUp ?? 0), 0)
    const minRates = targets.filter(t => plans.get(t.id)?.minRate).length
    // Same absolute target limit as the server. Do not submit a batch
    // that is already known to be only partly applicable.
    const invalidPlan = (t: ExtendTarget) => {
      const plan = plans.get(t.id)
      if (!plan || !Number.isFinite(plan.next)) return 'Budget or date unavailable'
      if (Date.parse(plan.newEnd) > now + (MAX_EXTEND_DAYS + 1) * DAY_MS) return 'New end exceeds the date limit'
      return null
    }
    const invalid = targets.some(t => invalidPlan(t))
    const invalidDays = dayDraft !== null && (!/^\d+$/.test(dayDraft) || Number(dayDraft) < MIN_EXTEND_DAYS || Number(dayDraft) > MAX_EXTEND_DAYS)
    const blocked = !targets.length || invalid || invalidDays || (stale && !busy)

    return (
      <Dialog open={open} onOpenChange={v => !busy && onOpenChange(v)}>
        <DialogContent className={s.dialog} showCloseButton={false}>
          <header className={s.header}>
            <CalendarDays aria-hidden="true" size={24}/>
            <div>
              <DialogTitle className={s.title}>Extend campaigns</DialogTitle>
              <DialogDescription className={s.description}>
                Each selected campaign gets the same number of extra days. Dates use Mauritius time.
              </DialogDescription>
            </div>
            <button type="button" disabled={busy} className={s.close} onClick={() => onOpenChange(false)} aria-label="Close">
              <X aria-hidden="true" size={21}/>
            </button>
          </header>

          <div className={s.body}>
            <fieldset className={s.controls} disabled={busy}>
              <legend>Duration</legend>
              <div className={s.days} role="group" aria-label="Days to add">
                {QUICK_DAYS.map(n => (
                  <button key={n} type="button" onClick={() => chooseDays(n)} aria-pressed={!invalidDays && days === n}>
                    +{n}d
                  </button>
                ))}
              </div>
              <div className={s.inputs}>
                <label>Days to add
                  <input type="number" inputMode="numeric" min={MIN_EXTEND_DAYS} max={MAX_EXTEND_DAYS}
                    value={dayDraft ?? days} aria-invalid={invalidDays}
                    onChange={e => {
                      const value = e.target.value
                      setDayDraft(value)
                      const n = Number(value)
                      if (/^\d+$/.test(value) && n >= MIN_EXTEND_DAYS && n <= MAX_EXTEND_DAYS) setDays(n)
                    }}/>
                </label>
                <label>{single ? 'New end date' : 'Latest new end'}
                  <input type="date" value={endDay(days)} min={endDay(MIN_EXTEND_DAYS)} max={endDay(MAX_EXTEND_DAYS)}
                    onChange={e => {
                      const n = (Date.parse(e.target.value) - Date.parse(endDay(0))) / DAY_MS
                      if (n >= MIN_EXTEND_DAYS && n <= MAX_EXTEND_DAYS) chooseDays(n)
                    }}/>
                </label>
              </div>
              {invalidDays && <p role="alert" className={s.error}>Enter {MIN_EXTEND_DAYS} to {MAX_EXTEND_DAYS} whole days.</p>}
              <fieldset className={s.funding}>
                <legend>Budget for extra days</legend>
                {[true, false].map(add => (
                  <label key={String(add)} data-selected={addBudget === add}>
                    <input type="radio" name="extension-budget" aria-label={add ? 'Fund extra days' : 'Keep budget'}
                      checked={addBudget === add} onChange={() => setAddBudget(add)}/>
                    <span><strong>{add ? 'Fund extra days' : 'Keep budget'}</strong>
                      {add ? 'Add funds at the current pace, at least $1 per extra day.'
                        : 'Spread the balance over more days. Only add funds to meet Meta’s $1 daily minimum.'}
                    </span>
                  </label>
                ))}
              </fieldset>
              <p className={s.note}>Meta checks the remaining balance again when you confirm. Amounts may change.</p>
            </fieldset>

            <section className={s.review} aria-label="Campaigns to extend">
              <div className={s.listHeader}>
                <strong>{targets.length} of {ordered.length} selected</strong>
                <label><input type="checkbox" checked={allShown} disabled={busy || !visible.length}
                  onChange={e => {
                    const checked = e.target.checked
                    setSelected(prev => {
                      const next = new Set(prev)
                      for (const c of visible) if (checked) next.add(c.id); else next.delete(c.id)
                      return next
                    })
                  }}/> Select all shown</label>
              </div>
              {visible.map(t => {
                const plan = plans.get(t.id)
                const problem = invalidPlan(t)
                const checked = selected.has(t.id)
                return (
                  <label key={t.id} className={s.campaign} data-selected={checked}>
                    <input type="checkbox" checked={checked} disabled={busy} onChange={() => toggle(t.id)} aria-label={'Extend ' + t.name}/>
                    <span className={s.campaignBody}>
                      <strong className={s.name}>{t.name}</strong>
                      {plan && <>
                        <span className={s.dates}>
                          <span>Current end<b>{muDate.format(new Date(t.stopTime))}</b></span>
                          <ArrowRight size={18} aria-hidden="true"/>
                          <span>New end<b>{muDate.format(new Date(plan.newEnd))}</b></span>
                        </span>
                        <span className={s.detail}>
                          {plan.daysLeft === 0 ? 'Ended · extends from now' : plan.daysLeft + 'd left'} · {usd(plan.remaining)} remaining
                        </span>
                        <span className={s.budget}>
                          <span>Lifetime budget<b>{usd(plan.lifetime)} → {usd(plan.next)}</b></span>
                          <span>Increase<b>+{usd(plan.added)} · {rs(plan.added)}</b></span>
                        </span>
                        <span className={s.detail}>
                          {addBudget
                            ? usd(plan.forNewDays) + ' for ' + days + ' extra days at ' + usd(plan.perDay) + '/day' + (plan.minRate ? ' minimum' : '')
                            : 'Balance spread over ' + (plan.daysLeft + days) + ' days at ' + usd((plan.remaining + plan.topUp) / (plan.daysLeft + days)) + '/day'}
                        </span>
                        {plan.topUp > 0 && <span className={s.warning}>
                          Includes {usd(plan.topUp)} · {rs(plan.topUp)} to meet the daily minimum
                        </span>}
                      </>}
                      {problem && <span className={s.error}>{problem}</span>}
                    </span>
                  </label>
                )
              })}
              {(ordered.length > visible.length || showAll) && <button className={s.more} type="button" disabled={busy} onClick={() => setShowAll(v => !v)}>
                {showAll ? 'Show fewer' : 'Show all ' + ordered.length + ' campaigns'}
              </button>}
            </section>
          </div>

          <footer className={s.footer}>
            {busy && status ? <div className={s.notice} role="status">{status}</div>
              : stale && !busy ? <div className={s.error} role="alert">Ad data is out of date. Close this window and refresh before extending campaigns.</div>
              : invalid ? <div className={s.error} role="alert">Check the flagged campaigns before confirming.</div>
              : floor > 0 && <div className={s.notice} role="status">
                <AlertTriangle size={16} aria-hidden="true"/>Includes {usd(floor)} · {rs(floor)} minimum top-up for {needFloor} {needFloor === 1 ? 'campaign' : 'campaigns'}.
              </div>}
            <div className={s.summary} aria-live="polite">
              <span>{targets.length} {single ? 'campaign' : 'campaigns'} · {addBudget ? 'Estimated increase' : 'Required minimum top-up'}</span>
              <strong>{blocked ? '—' : usd(total) + ' · ' + rs(total)}</strong>
              {minRates > 0 && !blocked && <span>{minRates} at the $1/day minimum</span>}
            </div>
            <div className={s.actions}>
              <button type="button" className={s.cancel} onClick={() => onOpenChange(false)} disabled={busy}>Cancel</button>
              <button type="button" className={s.confirm} disabled={busy || blocked}
                onClick={() => onConfirm(days, targets.map(t => t.id), addBudget)}>
                {busy && <Loader2 className="animate-spin" size={18} aria-hidden="true"/>}
                {busy && progress ? 'Extending ' + progress.done + '/' + progress.total + '…'
                  : invalidDays ? 'Choose days' : 'Extend by ' + days + ' days'}
              </button>
            </div>
          </footer>
        </DialogContent>
      </Dialog>
    )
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
