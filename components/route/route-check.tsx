'use client'

import { useId, useState } from 'react'
import useSWR from 'swr'
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, ChevronsUp, Loader2, MapPin, RotateCcw, Route, Sparkles, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { sameStopSet } from '@/lib/route-order'
import { AddressDetail } from '@/components/deliveries/delivery-address'

interface Stop { key: string; locality: string; rte: string | null; orders: number; units: number; addedSinceCheck: boolean; clients: { id: string; name: string; product: string; qty: number; address?: string | null; pinRecheck?: boolean }[] }
interface RiderRoute { riderId: string; rider: string; contractor: string; orders: number; units: number; stops: Stop[]; standard: string[]; checkedAt: string | null; checkedBy: string | null; printedAt: string | null }
interface Payload { allowAI: boolean; date: string; editable: boolean; riders: RiderRoute[] }

async function routeRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok && res.headers.get('x-phone-denied') === '1') {
    throw new Error((await res.text()).trim() || 'Check access in the account panel.')
  }
  const body = await res.json().catch(() => null)
  if (!res.ok || !body) throw new Error(body?.error ?? 'Could not complete the route request')
  return body
}

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Mauritius' })
const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i])

export const routeOrderUrl = (date: string, contractorId?: string | null) => `/api/route-order?date=${date}${contractorId ? `&contractor=${contractorId}` : ''}`

/** What still stands between a rider's route and the print: never checked, or regions added after the check. */
export function routeState(r: RiderRoute): 'unchecked' | 'changed' | 'checked' {
  if (!r.checkedAt) return 'unchecked'
  return r.stops.some((s) => s.addedSinceCheck) ? 'changed' : 'checked'
}

/**
 * Route check before printing: each rider's regions in the order he will visit them. Move a region up or down,
 * then confirm; the sheet prints in that order and the Results screens follow it.
 */
export function RouteCheck({ date, contractorId, className }: { date: string; contractorId?: string | null; className?: string }) {
  const titleId = useId()
  const { data, error, isLoading, mutate } = useSWR(routeOrderUrl(date, contractorId), routeRequest<Payload>, { revalidateOnFocus: true })
  const [open, setOpen] = useState<string | null>(null)
  const riders = data?.riders ?? []
  const checked = riders.filter((r) => routeState(r) === 'checked').length

  return (
    <section aria-labelledby={titleId} className={cn('glass-card rounded-xl p-3 space-y-3', className)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={titleId} className="flex items-center gap-1.5 text-sm font-semibold"><Route className="h-4 w-4 text-primary" aria-hidden="true" />Route check before printing · {fmtDay(date)}</h2>
          <p className="text-[11px] leading-relaxed text-muted-foreground">Open a rider to review the stops. Confirm changes before printing in run order.</p>
        </div>
        {riders.length > 0 && (
          <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs font-medium', checked === riders.length ? 'bg-emerald-500/15 text-emerald-500' : 'bg-amber-500/15 text-amber-500')}>
            {checked}/{riders.length} routes checked
          </span>
        )}
      </div>

      {isLoading && <p className="flex items-center gap-2 py-4 text-xs text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading the routes…</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error instanceof Error ? error.message : 'The routes could not be loaded.'} <button type="button" className="underline" onClick={() => mutate()}>Try again</button></p>}
      {data && riders.length === 0 && <p className="py-3 text-xs text-muted-foreground">No rider has orders on this day yet.</p>}
      <ul className="space-y-2">
        {riders.map((r) => (
          <li key={`${date}:${r.riderId}`}>
            <RiderRouteCard allowAI={!!data?.allowAI} route={r} date={date} editable={data?.editable ?? false} open={open === r.riderId} onToggle={() => setOpen(open === r.riderId ? null : r.riderId)} onSaved={() => mutate()} />
          </li>
        ))}
      </ul>
    </section>
  )
}

type RouteDraft = {
  base: string
  stops: string[]
  source: 'openai' | 'guess' | 'distance' | 'manual'
  edited?: boolean
  missing?: number
}

function RiderRouteCard({ allowAI, route, date, editable, open, onToggle, onSaved }: { allowAI: boolean; route: RiderRoute; date: string; editable: boolean; open: boolean; onToggle: () => void; onSaved: () => Promise<unknown> | void }) {
  const serverOrder = route.stops.map((s) => s.key)
  const base = JSON.stringify([route.checkedAt, serverOrder])
  const [draft, setDraft] = useState<RouteDraft | null>(null)
  const [openStop, setOpenStop] = useState<string | null>(null)
  const [pending, setPending] = useState<'guess' | 'openai' | 'save' | null>(null)
  const [failed, setFailed] = useState('')
  const busy = pending !== null
  const activeDraft = draft?.base === base ? draft : null
  const staleDraft = !!draft && !activeDraft

  const byKey = new Map(route.stops.map((s) => [s.key, s]))
  const order = activeDraft?.stops ?? serverOrder
  const dirty = !sameOrder(order, serverOrder)
  const rearranged = !sameOrder(order, route.standard)
  const state = routeState(route)
  const alreadyConfirmed = !dirty && state === 'checked'
  const draftTitle = activeDraft?.source === 'openai' ? 'OpenAI draft' : activeDraft?.source === 'distance' ? 'Distance estimate' : activeDraft?.source === 'guess' ? 'Suggested route' : 'Manual draft'
  const printedAfterCheck = route.printedAt && route.checkedAt ? route.printedAt >= route.checkedAt : Boolean(route.printedAt)
  const first = byKey.get(order[0])
  const last = byKey.get(order[order.length - 1])

  const move = (index: number, to: number) => {
    if (to < 0 || to >= order.length || to === index) return
    const next = [...order]
    const [item] = next.splice(index, 1)
    next.splice(to, 0, item)
    setFailed('')
    setDraft({ ...activeDraft, base, stops: next, source: activeDraft?.source ?? 'manual', edited: true })
  }
  const post = <T,>(change: { stops: string[] } | { reset: true } | { action: 'guess' | 'openai' }) => routeRequest<T>('/api/route-order', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ date, riderId: route.riderId, ...change }),
  })
  const guess = async (action: 'guess' | 'openai') => {
    setPending(action)
    setFailed('')
    try {
      const result = await post<{ stops: string[]; missing?: number; source?: 'distance' }>({ action })
      if (!sameStopSet(serverOrder, result.stops)) {
        await onSaved()
        throw new Error('The regions changed. Review the current route and try again.')
      }
      setDraft({ base, stops: result.stops, source: result.source ?? action, missing: result.missing })
    } catch (e) {
      setFailed(e instanceof Error ? e.message : 'Could not guess this route')
    } finally {
      setPending(null)
    }
  }
  const send = async (change: { stops: string[] } | { reset: true }) => {
    setPending('save')
    setFailed('')
    try {
      await post(change)
      await onSaved()
      setDraft(null)
    } catch (e) {
      setFailed(e instanceof Error ? e.message : 'Not saved')
    } finally {
      setPending(null)
    }
  }

  return (
    <div className={cn('rounded-xl border', alreadyConfirmed ? 'border-emerald-500/30' : 'border-border/60')}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2.5 text-left">
        {open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{route.rider} <span className="font-normal text-muted-foreground">· {route.stops.length} regions · {route.orders} orders</span></span>
          {first && last && <span className="block truncate text-[11px] text-muted-foreground">First delivery: {first.locality}{order.length > 1 ? ` · last: ${last.locality}` : ''}</span>}
        </span>
        <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', alreadyConfirmed ? 'bg-emerald-500/15 text-emerald-500' : 'bg-amber-500/15 text-amber-500')}>
          {dirty ? 'Unsaved draft' : state === 'checked' ? `Checked ${hhmm(route.checkedAt!)}` : state === 'changed' ? 'New region since check' : 'Not checked'}
        </span>
      </button>

      {open && (
        <div className="space-y-2 border-t border-border/50 p-2">
          {editable && staleDraft && <p role="status" className="text-xs text-muted-foreground">The route changed while you were editing. Review the current order before confirming.</p>}
          {route.printedAt && (
            <p className={cn('flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px]', printedAfterCheck && !dirty ? 'bg-muted/30 text-muted-foreground' : 'bg-amber-500/10 text-amber-500')}>
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {dirty ? `Sheet printed at ${hhmm(route.printedAt)}. If you confirm this draft, print a new sheet.` :
                printedAfterCheck ? `Sheet printed at ${hhmm(route.printedAt)}. A change here needs a new print.` : `Sheet printed at ${hhmm(route.printedAt)} before confirmation. Print it again.`}
            </p>
          )}
          {editable && (activeDraft || (route.stops.length >= 2 && route.stops.length <= 50)) && (
            <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/20 p-2.5">
              {activeDraft ? (
                <>
                  <div role="status" className="space-y-1 rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3">
                    <p className="text-xs font-medium text-foreground">
                      {draftTitle}{activeDraft.edited && activeDraft.source !== 'manual' && ' · Edited by you'}
                    </p>
                    <p className="text-base font-semibold">First stop · {first?.locality}</p>
                    <p className="text-xs">Last stop · {last?.locality}</p>
                    <p className="pt-1 text-xs">
                      {alreadyConfirmed ? 'Matches the confirmed route. No need to save again.' :
                        dirty ? 'Not saved. Review the stops and confirm before printing.' :
                        'Matches the current order. Confirm it before printing.'}
                    </p>
                    {activeDraft.source === 'distance' && <p className="text-xs">Straight-line distances from La Marie. Check roads and delivery windows before confirming.</p>}
                    {!!activeDraft.missing && <p className="text-xs text-amber-300">Check {activeDraft.missing} {activeDraft.missing === 1 ? 'region' : 'regions'} without map points.</p>}
                  </div>
                  {activeDraft.source === 'guess' && (
                    <p className="text-[11px] text-muted-foreground">
                      <a href="https://openrouteservice.org/" target="_blank" rel="noreferrer" className="underline">openrouteservice by HeiGIT</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">OpenStreetMap data</a>
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {!alreadyConfirmed && (
                      <Button type="button" className="min-h-11 flex-1 rounded-xl" disabled={busy} onClick={() => send({ stops: order })}>
                        {pending === 'save' ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Check aria-hidden="true" />}
                        Confirm route
                      </Button>
                    )}
                    <Button type="button" size="sm" variant="outline" className="min-h-11 flex-1 rounded-xl" disabled={busy} onClick={() => { setDraft(null); setFailed('') }}>
                      {alreadyConfirmed ? 'Close draft' : 'Discard draft'}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  {allowAI && <Button type="button" disabled={busy} onClick={() => guess('openai')}
                    className="min-h-11 w-full gap-2 rounded-xl bg-[#a7edd1] font-semibold text-[#12382f] hover:bg-[#c5f8e5]">
                    {pending === 'openai' ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
                    {pending === 'openai' ? 'Planning route…' : 'Suggest with OpenAI'}
                  </Button>}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-36 flex-1">
                      <p className="text-xs font-medium">Start near La Marie</p>
                      <p className="text-[11px] text-muted-foreground">{allowAI ? 'OpenAI considers region points, order counts and saved time windows. No live traffic.' : 'Check rider preferences and delivery windows before confirming.'}</p>
                    </div>
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => guess('guess')}>
                      {pending === 'guess' ? <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" /> : <Route data-icon="inline-start" aria-hidden="true" />}
                      {pending === 'guess' ? 'Guessing…' : 'Guess route'}
                    </Button>
                  </div>
                </>
              )}
              {failed && <p role="alert" className="text-xs text-destructive">{failed}</p>}
            </div>
          )}
          <ol aria-label={`${route.rider}: regions in visiting order`} className="space-y-1">
            {order.map((key, i) => {
              const stop = byKey.get(key)!
              const moved = route.standard.indexOf(key) !== i
              return (
                <li key={key} className={cn('rounded-lg bg-muted/20', stop.addedSinceCheck && 'ring-1 ring-amber-500/50')}>
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold tabular-nums', i === 0 ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground')}>{i + 1}</span>
                    <button type="button" onClick={() => setOpenStop(openStop === key ? null : key)} aria-expanded={openStop === key} className="min-w-0 flex-1 text-left">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <span className="truncate">{stop.locality}</span>
                        {stop.rte && <span className="shrink-0 rounded bg-muted px-1 font-mono text-[10px] text-muted-foreground">{stop.rte}</span>}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        {stop.orders} order{stop.orders > 1 ? 's' : ''} · {stop.units} unit{stop.units > 1 ? 's' : ''}
                        {stop.addedSinceCheck ? <span className="text-amber-500"> · added after the check</span> : moved ? <span className="text-primary"> · moved</span> : null}
                      </span>
                    </button>
                    {editable && (
                      <span className="flex shrink-0 items-center gap-1">
                        <Button type="button" size="icon" variant="ghost" className="h-9 w-9" disabled={busy || i === 0} onClick={() => move(i, 0)} aria-label={`${stop.locality}: make it the first stop`}><ChevronsUp className="h-4 w-4" aria-hidden="true" /></Button>
                        <Button type="button" size="icon" variant="outline" className="h-9 w-9" disabled={busy || i === 0} onClick={() => move(i, i - 1)} aria-label={`${stop.locality}: earlier`}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
                        <Button type="button" size="icon" variant="outline" className="h-9 w-9" disabled={busy || i === order.length - 1} onClick={() => move(i, i + 1)} aria-label={`${stop.locality}: later`}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
                      </span>
                    )}
                  </div>
                  {openStop === key && (
                    <ul className="space-y-0.5 border-t border-border/40 px-3 py-1.5 text-[11px]">
                      {stop.clients.map((c) => (
                        <li key={c.id} className="flex justify-between gap-2"><span className="min-w-0"><span className="flex items-center gap-1"><MapPin className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="truncate">{c.name}</span></span><AddressDetail detail={c.address} pinRecheck={c.pinRecheck} /></span><span className="shrink-0 text-muted-foreground">{c.qty > 1 ? `${c.qty} × ` : ''}{c.product}</span></li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ol>

          {editable ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p className="min-w-0 flex-1 text-[11px] text-muted-foreground" aria-live="polite">
                {failed ? <span className="text-destructive">{failed}</span> : dirty ? 'Order changed, not saved yet.' : state === 'checked' ? `Confirmed${route.checkedBy ? ` by ${route.checkedBy}` : ''} at ${hhmm(route.checkedAt!)}${rearranged ? ' · rearranged' : ' · standard order'}.` : 'Standard order by stop number. Confirm it, or rearrange first.'}
              </p>
              <span className="flex items-center gap-2">
                {(rearranged || route.checkedAt) && (
                  <Button type="button" size="sm" variant="ghost" className="h-9 text-xs" disabled={busy} onClick={() => (route.checkedAt ? send({ reset: true }) : setDraft(null))}><RotateCcw className="mr-1 h-3.5 w-3.5" aria-hidden="true" />Standard order</Button>
                )}
                <Button type="button" size="sm" className="h-9 text-xs" disabled={busy || alreadyConfirmed} onClick={() => send({ stops: order })}>
                  {pending === 'save' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Check className="mr-1 h-3.5 w-3.5" aria-hidden="true" />}Route is OK
                </Button>
              </span>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">Closed day: view only.</p>
          )}
        </div>
      )}
    </div>
  )
}
