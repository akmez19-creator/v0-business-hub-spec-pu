'use client'

import { DeliveryAddress } from '@/components/deliveries/delivery-address'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { CalendarClock, CheckCircle2, Loader2, PhoneCall, Truck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import { confirmationCallTime, telFor } from '@/lib/confirmation-calls'
import { scheduleOpenOrderBatch } from '@/lib/stale-open-orders-actions'
import { canScheduleOpenOrder, OPEN_ORDER_BATCH_LIMIT, type OpenOrderBatchMode, type OpenOrderCallStatus, type StaleOpenOrders, type StaleOrder } from '@/lib/stale-open-orders'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const utc = (day: string) => new Date(`${day}T00:00:00Z`)
const dayLabel = (day: string) => `${WEEKDAYS[utc(day).getUTCDay()]} ${utc(day).getUTCDate()} ${MONTHS[utc(day).getUTCMonth()]}`
const longDayLabel = (day: string) => utc(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })
const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`
const dayDiff = (a: string, b: string) => Math.round((utc(a).getTime() - utc(b).getTime()) / 86400000)
const FILTERS = [
  ['all', 'All open'], ['to_call', 'To call'], ['scheduled', 'Call scheduled'], ['confirmed', 'Confirmed'], ['review', 'Needs review'],
] as const satisfies readonly (readonly ['all' | OpenOrderCallStatus, string])[]
type Filter = (typeof FILTERS)[number][0]
const selectable = (order: StaleOrder) => !order.onVan && order.callStatus !== 'review'
type BatchReview = { mode: OpenOrderBatchMode; target: string; orders: StaleOrder[] }

export function OpenOrdersContent({ data, focusId }: { data: StaleOpenOrders; focusId?: string }) {
  const router = useRouter()
  const focused = focusId ? data.orders.find(o => o.id === focusId) : undefined
  const linkedRow = useRef<HTMLLIElement>(null)
  useEffect(() => {
    // Focus the row itself, never its batch checkbox or the call link.
    linkedRow.current?.focus({ preventScroll: true })
    linkedRow.current?.scrollIntoView({ block: 'center' })
  }, [focusId])
  const [pending, start] = useTransition()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState(data.suggestedDay)
  const [filter, setFilter] = useState<Filter>('all')
  const [review, setReview] = useState<BatchReview | null>(null)
  const [agreed, setAgreed] = useState(false)
  const focusReview = useCallback((node: HTMLHeadingElement | null) => node?.focus(), [])
  const [result, setResult] = useState<{ ok: boolean; text: string; blockedIds?: string[] } | null>(null)

  const counts = useMemo(() => {
    const total = { all: data.orders.length, to_call: 0, scheduled: 0, confirmed: 0, review: 0, not_required: 0 }
    for (const order of data.orders) total[order.callStatus]++
    return total
  }, [data.orders])
  const { past, ahead } = useMemo(() => {
    const build = (orders: StaleOrder[], newestFirst: boolean) => {
      const map = new Map<string, StaleOrder[]>()
      for (const o of orders) map.set(o.day, [...(map.get(o.day) ?? []), o])
      return [...map.entries()].sort((a, b) => (newestFirst ? b[0].localeCompare(a[0]) : a[0].localeCompare(b[0])))
    }
    const visible = data.orders.filter((o) => filter === 'all' || o.callStatus === filter)
    return { past: build(visible.filter((o) => o.day < data.today), true), ahead: build(visible.filter((o) => o.day >= data.today), false) }
  }, [data.orders, data.today, filter])

  const onVanCount = data.orders.filter((o) => o.onVan).length
  const pastCount = past.reduce((n, [, o]) => n + o.length, 0)
  const aheadCount = ahead.reduce((n, [, o]) => n + o.length, 0)
  const picked = data.orders.filter((order) => selected.has(order.id))
  const confirmable = picked.filter((o) => canScheduleOpenOrder(o, target, 'confirm'))
  const postponable = picked.filter((o) => canScheduleOpenOrder(o, target, 'request_call'))

  const toggle = (ids: string[], on: boolean) => setSelected((prev) => { const next = new Set(prev); for (const id of ids) on ? next.add(id) : next.delete(id); return next })
  const beginReview = (mode: OpenOrderBatchMode, orders: StaleOrder[]) => {
    setResult(null)
    setAgreed(false)
    setReview({ mode, target, orders })
  }
  const saveBatch = () => {
    if (!review || pending || (review.mode === 'confirm' && !agreed)) return
    start(async () => {
      const { mode, target, orders } = review
      try {
        const res = await scheduleOpenOrderBatch({ orders: orders.map((o) => o.revision), target, mode })
        if (!res.ok) return setResult({ ok: false, text: res.error, blockedIds: res.blockedIds })
        setReview(null)
        toggle(orders.map((o) => o.id), false)
        const summary = mode === 'confirm'
          ? `${res.processed} orders confirmed for ${dayLabel(target)} (${res.moved} moved to that date). No repeat call needed.`
          : `${res.moved} orders postponed to ${dayLabel(target)}. ${res.toCall} added to the Lead Desk call list.`
        setResult({ ok: res.processed > 0, text: `${res.processed ? summary : 'No orders were updated.'}${res.skipped ? ` ${res.skipped} skipped because the order or last call changed. Review the refreshed list.` : ''}` })
        router.refresh()
      } catch {
        setResult({ ok: false, text: 'Could not verify the save. Refresh and check the scheduled date and call status before trying again.' })
      }
    })
  }

  const renderDay = ([day, orders]: [string, StaleOrder[]]) => {
    const ids = orders.filter(selectable).map((o) => o.id)
    const selectedCount = ids.filter((id) => selected.has(id)).length
    const all = ids.length > 0 && selectedCount === ids.length
    const offset = dayDiff(day, data.today)
    const label = offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : dayLabel(day)
    const sub = offset < 0 ? (offset === -1 ? 'yesterday' : `${-offset} days ago`) : offset === 0 ? dayLabel(day) : offset === 1 ? dayLabel(day) : `in ${offset} days`
    const waiting = orders.filter((o) => o.callStatus === 'to_call' || o.callStatus === 'scheduled').length
    return (
      <li key={day} className="glass-card overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2.5">
          <Checkbox id={`call-day-${day}`} checked={all || (selectedCount > 0 && 'indeterminate')} onCheckedChange={(v) => toggle(ids, v === true)} disabled={!ids.length || pending || !!review} className="size-5" aria-label={`Select all of ${dayLabel(day)}`} />
          <label htmlFor={`call-day-${day}`} className="min-w-0 flex-1 cursor-pointer">
            <span className="block font-semibold">{label}</span>
            <span className="block text-xs text-muted-foreground">{sub} · {orders.length} {orders.length === 1 ? 'order' : 'orders'}</span>
          </label>
          {waiting > 0 && <Badge variant="secondary">{waiting} awaiting a call</Badge>}
          {offset >= 0 && <Link href={`/dashboard/storekeeper/opening-stock?date=${day}`} aria-label={`Opening stock for ${longDayLabel(day)}`} className="min-h-8 content-center text-xs font-medium text-primary underline underline-offset-4">Opening stock</Link>}
        </div>
        <ul className="divide-y divide-border">
          {orders.map((o) => (
            <li key={o.id} ref={o === focused ? linkedRow : undefined} tabIndex={o === focused ? -1 : undefined}
              className={o === focused ? 'bg-primary/10 ring-2 ring-inset ring-primary' : undefined}>
              {o === focused && <p className="px-3 pt-2 text-xs font-semibold">Linked order{o.code && ` · ${o.code}`} · {longDayLabel(o.day)}</p>}
              <div className="flex items-start gap-3 px-3 py-2.5">
                <Checkbox checked={selected.has(o.id)} onCheckedChange={(v) => toggle([o.id], v === true)} disabled={!selectable(o) || pending || !!review} className="mt-0.5 size-5" aria-label={`${o.customer || 'Order'} ${o.product}`} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-semibold">{o.customer || 'No name'}</span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">{rs(o.amount)}</span>
                  </span>
                  <span className="truncate text-xs">{o.qty} x {o.product}</span>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                    <span>{o.locality || 'no locality'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{o.riderName ?? 'no rider'}</span>
                    {o.postponedBefore && <span className="rounded bg-amber-500/15 px-1.5 text-amber-500">postponed before</span>}
                    {o.onSheet && !o.onVan && <span className="rounded bg-violet-500/15 px-1.5 text-violet-400">on printed sheet</span>}
                    {o.onVan && <span className="rounded bg-sky-500/15 px-1.5 text-sky-500">on a van</span>}
                  </span>
                  <DeliveryAddress order={o} />
                  {o.addressReview && <span className="mt-1 block text-xs font-medium text-amber-600 dark:text-amber-400">{o.addressReview}</span>}
                  <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Badge variant={o.callStatus === 'review' ? 'destructive' : o.callStatus === 'confirmed' ? 'secondary' : 'outline'}>{o.callLabel}</Badge>
                    {o.callStatus === 'scheduled' && o.retryAt && <span className="text-xs text-muted-foreground">{confirmationCallTime(o.retryAt)}</span>}
                    {(o.callStatus === 'to_call' || o.callStatus === 'scheduled') && telFor(o.phone) && (
                      <a href={telFor(o.phone)!} aria-label={`Call ${o.customer || 'customer'} at ${o.phone}`} className="min-h-7 content-center text-xs font-medium text-primary underline underline-offset-2">{o.phone}</a>
                    )}
                  </span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      </li>
    )
  }

  const section = (title: string, hint: string, groups: [string, StaleOrder[]][], count: number) => (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div className="flex items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">{title} <span className="font-normal text-muted-foreground tabular-nums">({count})</span></h2>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        {groups.some(([, orders]) => orders.some(selectable)) && (
          <Button type="button" variant="ghost" size="sm" disabled={pending || !!review} onClick={() => {
            const ids = groups.flatMap(([, orders]) => orders.filter(selectable).map((order) => order.id))
            toggle(ids, !ids.every((id) => selected.has(id)))
          }}>
            {groups.flatMap(([, orders]) => orders.filter(selectable)).every((order) => selected.has(order.id)) ? 'Clear' : 'Select all'}
          </Button>
        )}
      </div>
      {groups.length === 0 ? <p className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">Nothing here.</p> : <ul className="flex flex-col gap-3">{groups.map(renderDay)}</ul>}
    </section>
  )

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 pb-24 pt-3">
      <header className="flex flex-col gap-1">
        {focusId !== undefined && !focused && <p role="status" className="rounded-xl border border-amber-500/40 p-3 text-sm">The linked order is no longer in this list. Check its current date and status in Dispatch.</p>}
        {data.addressCheckUnavailable && <p role="status" className="text-sm text-amber-600 dark:text-amber-400">Some booking history was unavailable. Retry before confirming a batch, or request a call to verify the location.</p>}
        <h1 className="flex items-center gap-2 text-xl font-bold"><PhoneCall className="size-5 text-primary" aria-hidden="true" />Calls &amp; scheduling</h1>
        <p className="text-sm text-muted-foreground text-pretty">See who still needs a call, who has a callback booked, and who has agreed to their delivery date. Select individual orders or a whole day to schedule them together.</p>
      </header>

      <div role="group" aria-label="Filter orders by call status" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {FILTERS.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={filter === value} disabled={pending || !!review}
            onClick={() => { setFilter(value); setSelected(new Set()) }}
            className={cn('flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', filter === value ? 'border-primary bg-primary/10' : 'border-border bg-card hover:bg-muted')}>
            <span className="text-lg font-bold tabular-nums">{counts[value]}</span>
            <span className="text-xs text-muted-foreground">{label}</span>
          </button>
        ))}
      </div>
      {(counts.review > 0 && (filter === 'all' || filter === 'review')) && <p className="text-xs text-muted-foreground">Cancellations and wrong numbers are excluded from batches. Ask Dispatch or Lead Desk to review them.</p>}

      {onVanCount > 0 && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Truck className="size-3.5" aria-hidden="true" />{onVanCount} on a van. Send call-review orders to Dispatch; record actual delivery results in Results.</p>}

      {data.orders.length === 0 ? (
        <div className="glass-card flex flex-col items-center gap-2 rounded-2xl p-8 text-center">
          <CheckCircle2 className="size-8 text-emerald-500" aria-hidden="true" />
          <p className="font-medium">No open order</p>
          <p className="text-sm text-muted-foreground">Nothing is waiting for a result, today or in the coming days.</p>
        </div>
      ) : (
        <>
          {section('Today and coming days', 'Open orders grouped by their current delivery date.', ahead, aheadCount)}
          {section('No result yet', `Open orders still on an earlier date (last ${data.windowDays} days).`, past, pastCount)}
        </>
      )}

      {data.olderThanWindow > 0 && (
        <p className="rounded-xl border border-border px-3 py-2 text-xs text-muted-foreground text-pretty">
          {data.olderThanWindow} more open order{data.olderThanWindow === 1 ? ' is' : 's are'} older than {data.windowDays} days. An admin sorts them in All Deliveries.
        </p>
      )}

      {(picked.length > 0 || result) && (
        <section aria-label="Batch scheduling" className="sticky bottom-20 z-30 flex flex-col gap-2 rounded-2xl border border-border bg-background p-3 shadow-xl">
          {result && <p role="status" className={cn('text-sm font-medium', !result.ok && 'text-destructive')}>{result.text}</p>}
          {review && !!result?.blockedIds?.length && (
            <Button type="button" variant="outline" className="min-h-11" disabled={pending} onClick={() => {
              const omit = new Set(result.blockedIds)
              const rest = review.orders.filter(o => !omit.has(o.id))
              toggle([...omit], false)
              setAgreed(false)
              setReview(rest.length ? { ...review, orders: rest } : null)
              setResult({ ok: true, text: `${omit.size} left out for review. No changes saved.` })
            }}>Exclude {result.blockedIds.length} from this batch</Button>
          )}
          {review ? (
            <>
              <h2 tabIndex={-1} ref={focusReview} className="text-sm font-semibold">{review.mode === 'confirm' ? 'Confirm delivery for' : 'Postpone to'} {longDayLabel(review.target)}</h2>
              <p className="text-xs text-muted-foreground">{review.orders.length} in this batch · {picked.length - review.orders.length} excluded. Riders stay assigned.</p>
              {review.orders.some((o) => o.onSheet && o.day < review.target) && <p className="text-xs text-muted-foreground">Some orders are already on a printed sheet. Tell the assigned riders about the date change.</p>}
              {review.mode === 'confirm' ? (
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox checked={agreed} onCheckedChange={(value) => setAgreed(value === true)} disabled={pending} className="mt-0.5" />
                  <span>These customers already agreed to this delivery date. No new call is needed.</span>
                </label>
              ) : <p className="text-sm text-muted-foreground">Lead Desk will need to call customers about the new date before those orders can go out.</p>}
              <div className="flex flex-wrap gap-2">
                <Button type="button" className="min-h-11" onClick={saveBatch} disabled={pending || (review.mode === 'confirm' && !agreed)}>
                  {pending && <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" />}
                  {review.mode === 'confirm' ? `Confirm ${review.orders.length} as already called` : `Postpone ${review.orders.length} & request calls`}
                </Button>
                <Button type="button" variant="ghost" className="min-h-11" disabled={pending} onClick={() => { setReview(null); setResult(null); requestAnimationFrame(() => document.getElementById('open-orders-day')?.focus()) }}>Back</Button>
              </div>
            </>
          ) : picked.length > 0 ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{picked.length} selected</h2>
                <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear selection</Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="open-orders-day" className="flex items-center gap-1.5 text-xs font-medium"><CalendarClock className="size-4 text-primary" aria-hidden="true" />Delivery date</label>
                <select id="open-orders-day" value={target} onChange={(event) => setTarget(event.target.value)} className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {!data.workingDays.includes(target) && <option value={target}>Choose a working day</option>}
                  {data.workingDays.map((day) => <option key={day} value={day}>{longDayLabel(day)}{day === data.today ? ' (today)' : ''}</option>)}
                </select>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" className="min-h-11 flex-1" disabled={!data.workingDays.includes(target) || !confirmable.length || confirmable.length > OPEN_ORDER_BATCH_LIMIT} onClick={() => beginReview('confirm', confirmable)}>Schedule &amp; confirm ({confirmable.length})</Button>
                <Button type="button" variant="outline" className="min-h-11 flex-1" disabled={!data.workingDays.includes(target) || !postponable.length || postponable.length > OPEN_ORDER_BATCH_LIMIT} onClick={() => beginReview('request_call', postponable)}>Postpone &amp; request calls ({postponable.length})</Button>
              </div>
              {Math.max(confirmable.length, postponable.length) > OPEN_ORDER_BATCH_LIMIT && <p className="text-xs text-muted-foreground">Choose up to {OPEN_ORDER_BATCH_LIMIT.toLocaleString('en-GB')} orders per batch.</p>}
              {picked.some((o) => o.addressReview) && <p className="text-xs text-amber-600 dark:text-amber-400">Orders needing address verification are excluded from Schedule &amp; confirm. Use Confirmation calls or postpone and request a call.</p>}
              {!confirmable.length && !postponable.length && !picked.some((o) => o.addressReview) && <p className="text-xs text-muted-foreground">Nothing can be scheduled for this date. Choose a later working day.</p>}
            </>
          ) : <Button type="button" variant="ghost" size="sm" className="self-end" onClick={() => setResult(null)}>Dismiss</Button>}
        </section>
      )}
    </main>
  )
}
