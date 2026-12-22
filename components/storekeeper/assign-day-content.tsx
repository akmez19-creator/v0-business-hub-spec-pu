'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { useSWRConfig } from 'swr'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { assignDayRoutes, releaseRiderForDay, assignOrdersToRider, unassignRiderDeliveries } from '@/lib/assign-day-actions'
import { compareRte } from '@/lib/allocation/rte'
import { RouteCheck, routeOrderUrl } from '@/components/route/route-check'
import { ChevronLeft, ChevronRight, ChevronDown, Route, UserCheck, AlertTriangle, Loader2 } from 'lucide-react'

import { DeliveryAddress } from '@/components/deliveries/delivery-address'
import type { DeliveryAddressFields } from '@/lib/delivery-address'

interface Order extends DeliveryAddressFields { id: string; order_code: string | null; customer_name: string; locality: string | null; products: string | null; qty: number; amount: number; rte: string | null }
interface Group { routeId: string; routeName: string; orders: Order[]; scenario: string | null; suggestedRiderId: string | null; manuallyUnassigned: number }
interface Rider { id: string; name: string; contractor: string; load: number }
interface AssignedOrder extends Order { rider_id: string; loaded: boolean }

const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })
// UTC arithmetic on purpose: local midnight + toISOString() lands on the PREVIOUS day in any browser east of UTC
// (Mauritius is UTC+4), so "next day" from Mon 9 Nov resolved to Mon 9 Nov again (owner, 9 Nov).
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }

export function AssignDayContent({ date, today, tomorrow, groups, riders, alreadyAssigned, excludedCount = 0, callSummary, assigned = [], localityInfo = {}, offRiderIds = [] }: { offRiderIds?: string[]; date: string; today: string; tomorrow: string; groups: Group[]; riders: Rider[]; alreadyAssigned: number; excludedCount?: number; callSummary?: React.ReactNode; assigned?: AssignedOrder[]; localityInfo?: Record<string, { route: string; routeOrder: number; scenario: string | null }> }) {
  const router = useRouter()
  const { mutate } = useSWRConfig()
  const [explicitChoices, setExplicitChoices] = useState<Record<string, string>>({})
  const choice = useMemo(() => Object.fromEntries(groups.map((g) => [g.routeId, explicitChoices[g.routeId] ?? g.suggestedRiderId ?? ''])), [groups, explicitChoices])
  const [unassign, setUnassign] = useState<{ riderId: string; ids: string[]; kept: number } | null>(null)
  const [unassignNotice, setUnassignNotice] = useState('')
  const [unassignError, setUnassignError] = useState('')
  const [openRoute, setOpenRoute] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [releasing, setReleasing] = useState<string | null>(null)
  const [openRider, setOpenRider] = useState<string | null>(null)
  const [moveTo, setMoveTo] = useState<Record<string, string>>({})
  const [pending, start] = useTransition()

  const refreshAssignments = async () => {
    router.refresh()
    // The print preview has its own cache; refreshing server props does not invalidate it.
    const key = routeOrderUrl(date)
    if (alreadyAssigned === 0) await mutate(key, undefined, { revalidate: true })
    else await mutate(key)
  }

  const saveAssignment = (save: () => Promise<{ error?: string }>) => start(async () => {
    setError('')
    setUnassignError('')
    setUnassignNotice('')
    setUnassign(null)
    try {
      const result = await save()
      if (result.error) { setError(result.error); return }
      setReleasing(null)
      await refreshAssignments()
    } catch {
      setError('Could not complete the request. Check the current assignments before trying again.')
    }
  })

  const move = (ids: string[], riderId: string) => saveAssignment(() => assignOrdersToRider(ids, riderId))

  const reviewOrUnassign = (rider: Rider, ids?: string[]) => start(async () => {
    setError('')
    setUnassignError('')
    setUnassignNotice('')
    setReleasing(null)
    try {
      const result = await unassignRiderDeliveries(date, rider.id, ids)
      if ('error' in result && result.error) {
        setUnassign(null)
        setUnassignError(result.error)
      } else if ('ids' in result && result.ids) {
        setUnassign({ riderId: rider.id, ids: result.ids, kept: result.kept })
      } else if ('released' in result) {
        setUnassign(null)
        setUnassignNotice(`${result.released} ${result.released === 1 ? 'order' : 'orders'} moved to the unassigned pool from ${rider.name}.${result.kept ? ` ${result.kept} printed or loaded ${result.kept === 1 ? 'order stayed' : 'orders stayed'} with this rider.` : ''}`)
        await refreshAssignments()
      }
    } catch {
      setUnassignError('Could not complete the request. Refresh the day to check the current assignments.')
    }
  })

  const totalOpen = groups.reduce((s, g) => s + g.orders.length, 0)
  const unchosen = groups.filter((g) => !choice[g.routeId]).reduce((s, g) => s + g.orders.length, 0)
  // Load preview per rider = already assigned + what this screen would add.
  const preview = useMemo(() => {
    const m = new Map(riders.map((r) => [r.id, r.load]))
    for (const g of groups) if (choice[g.routeId]) m.set(choice[g.routeId], (m.get(choice[g.routeId]) || 0) + g.orders.length)
    return m
  }, [choice, groups, riders])

  const apply = () => {
    const selected = groups.filter((g) => choice[g.routeId]).map((g) => ({ routeId: g.routeId, riderId: choice[g.routeId] }))
    saveAssignment(async () => {
      const result = await assignDayRoutes(date, selected)
      if (result.success) {
        setExplicitChoices((current) => {
          const next = { ...current }
          for (const { routeId, riderId } of selected) if (next[routeId] === riderId) delete next[routeId]
          return next
        })
      }
      return result
    })
  }

  // DAY ARROWS (owner, 9 Nov: "cannot load the next day - it is frozen when I click"): the old screen stayed on
  // with no sign that anything was happening. Now the arrow spins while the day loads, and if the navigation has
  // not landed within 6 s (dead session, stuck tab) the page is reloaded on the target URL, which also sends an
  // expired session to the login screen instead of leaving it silent.
  const [navPending, startNav] = useTransition()
  const [navTarget, setNavTarget] = useState<string | null>(null)
  // A FULL page navigation, not the client router: on the agent's PC the router request reached the server (three
  // 200s in the logs) and the screen never changed. A plain navigation cannot be left hanging by router state, a
  // stale tab or a dead session (that one lands on the login screen instead of a silent click).
  const goTo = (target: string) => {
    const href = `/dashboard/storekeeper/assign-day?date=${target}`
    setNavTarget(target)
    startNav(() => { window.location.assign(href) })
  }
  useEffect(() => { if (!navPending) setNavTarget(null) }, [navPending])

  return (
    <div className="px-3 pb-24 space-y-4">
      <div>
        <h1 className="text-xl font-bold">Assign day</h1>
        <p className="text-sm text-muted-foreground">Orders ready for this round, grouped by route. For unassigned orders, review the suggested rider before applying.</p>
      </div>

      <div className="flex items-center justify-between glass-card rounded-xl px-2 py-2">
        {/* Assignment is planned from TODAY forward: no browsing into closed days (where every order already has
            its rider and nothing can be assigned), which also made each tap slow. */}
        <button type="button" disabled={date <= today || navPending} onClick={() => goTo(addDays(date, -1))} className="p-2 rounded-lg disabled:opacity-30" aria-label="Previous day">{navPending && navTarget && navTarget < date ? <Loader2 className="w-5 h-5 animate-spin" /> : <ChevronLeft className="w-5 h-5" />}</button>
        <div className="text-center">
          <p className="font-semibold">{fmtDay(date)} {date === today ? '· today' : date === tomorrow ? '· tomorrow' : ''}</p>
          <p className="text-[11px] text-muted-foreground">{navPending && navTarget ? `Loading ${fmtDay(navTarget)}…` : `${totalOpen} ready to assign · ${alreadyAssigned} assigned · ${excludedCount} excluded`}</p>
        </div>
        <button type="button" disabled={navPending} onClick={() => goTo(addDays(date, 1))} className="p-2 rounded-lg disabled:opacity-60" aria-label="Next day">{navPending && navTarget && navTarget > date ? <Loader2 className="w-5 h-5 animate-spin" /> : <ChevronRight className="w-5 h-5" />}</button>
      </div>
      {date < today && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-600">
          {fmtDay(date)} is a closed day - view only. <button type="button" className="underline font-medium" onClick={() => router.push('/dashboard/storekeeper/assign-day')}>Back to the planning day</button>
        </p>
      )}

      {callSummary}
      <div role="status" className={unassignNotice ? 'rounded-xl border border-border p-3 text-sm' : 'sr-only'}>{unassignNotice}</div>
      {(error || unassignError) && <p role="alert" className="rounded-xl border border-destructive p-3 text-sm text-destructive">{error || unassignError}</p>}
      {riders.some((r) => r.load > 0) && (
        <div className="glass-card rounded-xl p-3 space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Riders with orders on this day</p>
          <p className="text-[11px] text-muted-foreground">Tap a rider to move a route, area or individual order. <strong>Unassign all</strong> returns eligible orders to the pool without marking the rider off duty.</p>
          <ul className="divide-y divide-border/40">
            {riders.filter((r) => r.load > 0).map((r) => (
              <li key={r.id} className="py-1.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={() => setOpenRider(openRider === r.id ? null : r.id)} className="flex items-center gap-1 text-left" aria-expanded={openRider === r.id}>
                  {openRider === r.id ? <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" /> : <ChevronRight className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />}
                  <span>{r.name} <span className="text-muted-foreground text-xs">· {r.load} orders</span></span>
                </button>
                {releasing === r.id ? (
                  <span className="flex items-center gap-1.5">
                    <span className="text-[11px] text-muted-foreground">Not working on {fmtDay(date)}: release his {r.load} orders of THAT day to the pool?</span>
                    <Button type="button" size="sm" variant="destructive" className="h-7 text-xs" disabled={pending} onClick={() => saveAssignment(() => releaseRiderForDay(date, r.id))}>Yes, not working</Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setReleasing(null)}>Cancel</Button>
                  </span>
                ) : (
                  // The viewed date, never "today": Assign opens on the planning day (tomorrow), and a generic
                  // "today" released Divesh's whole 6 Nov round by mistake (5 Nov).
                  <div className="flex flex-wrap items-center gap-1.5">
                    {date >= today && <Button type="button" size="sm" variant="outline" disabled={pending} aria-label={`Unassign all orders for ${r.name}`} aria-expanded={unassign?.riderId === r.id} onClick={() => unassign?.riderId === r.id ? setUnassign(null) : reviewOrUnassign(r)}>Unassign all</Button>}
                    <Button type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={pending} onClick={() => { setUnassign(null); setReleasing(r.id) }}>Not working {date === today ? 'today' : fmtDay(date)}</Button>
                  </div>
                )}
              </div>
              {unassign?.riderId === r.id && (
                <div className="mt-2 flex flex-col gap-2 rounded-lg border border-border px-3 py-2">
                  <p className="text-xs" role="status">
                    {unassign.ids.length
                      ? `Move ${unassign.ids.length} ${unassign.ids.length === 1 ? 'order' : 'orders'} from ${r.name} to the unassigned pool for ${fmtDay(date)}?`
                      : `No eligible orders to unassign for ${r.name} on ${fmtDay(date)}.`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {unassign.kept > 0 && `${unassign.kept} printed or loaded ${unassign.kept === 1 ? 'order will stay' : 'orders will stay'} with this rider. `}
                    {unassign.ids.length > 0 && 'Orders in the pool stay unassigned until you choose a rider. This does not mark the rider off duty.'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {unassign.ids.length > 0 && <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => reviewOrUnassign(r, unassign.ids)}>Unassign {unassign.ids.length} {unassign.ids.length === 1 ? 'order' : 'orders'}</Button>}
                    <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setUnassign(null)}>{unassign.ids.length ? 'Cancel' : 'Close'}</Button>
                  </div>
                </div>
              )}
              {openRider === r.id && (() => {
                const mine = assigned.filter((o) => o.rider_id === r.id)
                // Same grouping as the admin's Allocation page: ROUTE (named group of regions) -> regions inside, in
                // stop order; the scenario contractor is shown so a region that is not his stands out.
                const info = (loc: string | null) => localityInfo[(loc ?? '').toLowerCase()] ?? { route: 'No route', routeOrder: 999, scenario: null }
                const routesMap = new Map<string, { order: number; areas: Map<string, AssignedOrder[]> }>()
                for (const o of mine) {
                  const i = info(o.locality)
                  if (!routesMap.has(i.route)) routesMap.set(i.route, { order: i.routeOrder, areas: new Map() })
                  const a = routesMap.get(i.route)!.areas
                  a.set(o.locality ?? 'No region', [...(a.get(o.locality ?? 'No region') ?? []), o])
                }
                const others = riders.filter((x) => x.id !== r.id)
                const Picker = ({ k, onGo, label }: { k: string; onGo: (rid: string) => void; label: string }) => (
                  <span className="inline-flex items-center gap-1">
                    <select value={moveTo[k] ?? ''} onChange={(e) => setMoveTo((m) => ({ ...m, [k]: e.target.value }))} className="h-7 max-w-[9rem] rounded-md border border-border bg-background px-1.5 text-[11px]" aria-label={`Move ${label} to`}>
                      <option value="">Move to…</option>
                      {others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </select>
                    <Button type="button" size="sm" className="h-7 px-2 text-[11px]" disabled={pending || !moveTo[k]} onClick={() => onGo(moveTo[k])}>Go</Button>
                  </span>
                )
                return (
                  <div className="mt-2 ml-4 space-y-2">
                    {[...routesMap.entries()].sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0])).map(([routeName, rt]) => {
                      const all = [...rt.areas.values()].flat()
                      return (
                        <div key={routeName} className="rounded-lg border border-border/50 p-1.5 space-y-1">
                          <div className="flex items-center justify-between gap-2 px-1">
                            <span className="text-xs font-semibold">{routeName} <span className="font-normal text-muted-foreground">· {all.length} orders</span></span>
                            <Picker k={`${r.id}|route|${routeName}`} label={routeName} onGo={(rid) => move(all.map((o) => o.id), rid)} />
                          </div>
                    {[...rt.areas.entries()].sort((a, b) => compareRte(a[1][0]?.rte, b[1][0]?.rte) || a[0].localeCompare(b[0])).map(([area, list]) => (
                      <details key={area} className="rounded-lg bg-muted/20 px-2 py-1.5">
                        <summary className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                          <span className="font-medium">{list[0]?.rte && <span className="mr-1 rounded bg-muted px-1 font-mono text-[10px]">{list[0].rte}</span>}{area} <span className="font-normal text-muted-foreground">· {list.length}{list.some((o) => o.loaded) ? ' · loaded' : ''}</span>{info(area).scenario && info(area).scenario!.toLowerCase() !== r.contractor.toLowerCase() && info(area).scenario!.toLowerCase() !== r.name.toLowerCase() ? <span className="ml-1 rounded bg-amber-500/15 px-1 text-[10px] text-amber-500">scenario: {info(area).scenario}</span> : null}</span>
                          <Picker k={`${r.id}|${area}`} label={area} onGo={(rid) => move(list.map((o) => o.id), rid)} />
                        </summary>
                        <ul className="mt-1.5 space-y-1">
                          {list.sort((a, b) => compareRte(a.rte, b.rte)).map((o) => (
                            <li key={o.id} className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="min-w-0">{o.rte && <span className="mr-1 rounded bg-muted px-1 font-mono text-[10px]">{o.rte}</span>}{o.customer_name} <span className="text-muted-foreground">· {o.products}{o.qty > 1 ? ` ×${o.qty}` : ''}</span><DeliveryAddress order={o} /></span>
                              <Picker k={o.id} label={o.customer_name} onGo={(rid) => move([o.id], rid)} />
                            </li>
                          ))}
                        </ul>
                      </details>
                    ))}
                        </div>
                      )
                    })}
                  </div>
                )
              })()}
              </li>
            ))}
          </ul>
        </div>
      )}

      {alreadyAssigned > 0 && <RouteCheck date={date} />}

      {totalOpen === 0 ? (
        <p role="status" className="text-sm text-muted-foreground text-center py-8">
          {excludedCount > 0
            ? `No more orders are ready to assign. Review the ${excludedCount} excluded ${excludedCount === 1 ? 'order' : 'orders'} above.`
            : alreadyAssigned > 0 ? 'All orders ready for dispatch have a rider.' : 'No orders ready for assignment.'}
        </p>
      ) : (
        <>
          <section className="space-y-2" aria-label="Routes">
            {groups.map((g) => {
              const units = g.orders.reduce((s, o) => s + o.qty, 0)
              const chosen = riders.find((r) => r.id === choice[g.routeId])
              return (
                <div key={g.routeId} className="glass-card rounded-xl p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <button type="button" onClick={() => setOpenRoute(openRoute === g.routeId ? null : g.routeId)} className="text-left min-w-0">
                      <p className="font-semibold text-sm flex items-center gap-1.5"><Route className="w-4 h-4 text-primary" aria-hidden="true" />{g.routeName}</p>
                      <p className="text-[11px] text-muted-foreground">{g.orders.length} orders · {units} units{g.scenario ? ` · scenario: ${g.scenario}` : ' · no scenario'}</p>
                      {g.manuallyUnassigned > 0 && <p className="mt-1 text-xs font-medium">{g.manuallyUnassigned} manually unassigned</p>}
                    </button>
                    <select
                      aria-label={`Rider for ${g.routeName}`}
                      value={choice[g.routeId] ?? ''}
                      onChange={(e) => setExplicitChoices((c) => ({ ...c, [g.routeId]: e.target.value }))}
                      className={cn('h-9 rounded-lg border bg-background px-2 text-sm max-w-[55%]', !choice[g.routeId] && 'border-amber-500/60')}
                    >
                      <option value="">— choose rider —</option>
                      {riders.map((r) => <option key={r.id} value={r.id}>{r.name}{r.contractor && r.contractor.toLowerCase() !== r.name.toLowerCase() ? ` (${r.contractor})` : ''} · {preview.get(r.id) ?? 0}{offRiderIds.includes(r.id) ? ' · not working' : ''}</option>)}
                    </select>
                  </div>
                  {chosen && chosen.name.toLowerCase() !== (g.scenario ?? '').toLowerCase() && g.scenario && (
                    <p className="text-[11px] text-amber-500 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> Different from the weekly scenario ({g.scenario}) — the calendar will record this day for {chosen.name}.</p>
                  )}
                  {chosen && offRiderIds.includes(chosen.id) && (
                    <p className="text-[11px] text-amber-500 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {chosen.name} is marked not working on {fmtDay(date)}. Assigning puts him back on the road for that day.</p>
                  )}
                  {openRoute === g.routeId && (
                    <ul className="text-xs divide-y divide-border/40">
                      {[...g.orders].sort((a, b) => compareRte(a.rte, b.rte) || (a.locality ?? '').localeCompare(b.locality ?? '')).map((o) => (
                        <li key={o.id} className="py-1 flex justify-between gap-2"><span className="min-w-0">{o.rte && <span className="font-mono text-muted-foreground mr-1">{o.rte}</span>}{o.locality} · {o.customer_name}<DeliveryAddress order={o} /></span><span className="shrink-0 text-muted-foreground">{o.qty > 1 ? `${o.qty}× ` : ''}{o.products}</span></li>
                      ))}
                    </ul>
                  )}
                </div>
              )
            })}
          </section>

          <div className="glass-card rounded-xl p-3 space-y-2">
            <p className="text-xs font-medium text-muted-foreground">Load after applying</p>
            <div className="flex flex-wrap gap-1.5">
              {riders.filter((r) => (preview.get(r.id) ?? 0) > 0).sort((a, b) => (preview.get(b.id) ?? 0) - (preview.get(a.id) ?? 0)).map((r) => (
                <span key={r.id} className="text-xs rounded-full bg-muted/40 px-2 py-1">{r.name} <strong>{preview.get(r.id)}</strong></span>
              ))}
            </div>
          </div>

          <div className="fixed bottom-20 left-0 right-0 px-3">
            <div className="max-w-4xl mx-auto flex items-center justify-between gap-3 glass-card rounded-xl p-3 border border-border">
              <p className="text-xs text-muted-foreground">{unchosen > 0 ? `${unchosen} orders on routes without a rider will stay unassigned` : `Assigning ${totalOpen} ready orders`}{excludedCount > 0 && <span className="block font-medium text-amber-800 dark:text-amber-300">{excludedCount} excluded for review</span>}</p>
              <Button type="button" onClick={apply} disabled={pending || totalOpen - unchosen === 0}><UserCheck className="w-4 h-4 mr-1" aria-hidden="true" />{pending ? 'Assigning…' : `Assign ${totalOpen - unchosen}`}</Button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
