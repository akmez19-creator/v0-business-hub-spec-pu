'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { Check, ChevronDown, ChevronRight, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { formatDay } from '@/lib/allocation/week'
import { compareByStop, rteParts } from '@/lib/allocation/rte'
import { contractorColor } from '@/lib/allocation/contractor-color'
import { createRoute, deleteRoute, moveRegionsByPrefix, renameRoute, setRegionRoute, setRouteDayAssignment, setRouteStandingContractor } from '@/lib/allocation-actions'
import { NO_ROUTE, regionKey, type AllocContractor, type AllocRegion, type AllocRoute, type OrderCounts } from './types'
import { ordersWord, useAllocationAction } from './use-allocation-action'
import { RouteWeekStrip } from './route-week-strip'

interface Props {
  days: string[]
  today: string
  contractors: AllocContractor[]
  routes: AllocRoute[]
  regions: AllocRegion[]
  overrideMap: Map<string, string>
  counts: OrderCounts
}

interface RouteCard {
  route: AllocRoute
  regions: AllocRegion[]
  weekOrders: number
  /** Contractor holding every region, or null when the route is split. */
  contractorId: string | null
  split: Array<{ contractorId: string | null; n: number }>
}

const MIXED = '__mixed'

export function RoutesPanel({ days, today, contractors, routes, regions, overrideMap, counts }: Props) {
  const { run, pending, message } = useAllocationAction()
  const [openId, setOpenId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [newName, setNewName] = useState('')
  const [contractorFilter, setContractorFilter] = useState<string>('all')

  const nameOf = (id: string | null | undefined) => contractors.find((c) => c.id === id)?.name ?? 'Nobody'
  const weekOrdersFor = (r: AllocRegion) => days.reduce((s, d) => s + (counts.byRegionDay[`${regionKey(r.name)}|${d}`] ?? 0), 0)

  const { cards, unrouted } = useMemo(() => {
    const byRoute = new Map<string, AllocRegion[]>()
    const unrouted: AllocRegion[] = []
    for (const r of regions) {
      if (!r.route_id) { unrouted.push(r); continue }
      const list = byRoute.get(r.route_id) ?? []
      list.push(r)
      byRoute.set(r.route_id, list)
    }
    const cards: RouteCard[] = routes.map((route) => {
      const list = (byRoute.get(route.id) ?? []).sort(compareByStop)
      const tally = new Map<string | null, number>()
      for (const r of list) tally.set(r.contractor_id, (tally.get(r.contractor_id) ?? 0) + 1)
      const split = [...tally.entries()].map(([contractorId, n]) => ({ contractorId, n })).sort((a, b) => b.n - a.n)
      return {
        route,
        regions: list,
        weekOrders: list.reduce((s, r) => s + weekOrdersFor(r), 0),
        contractorId: split.length === 1 ? split[0].contractorId : null,
        split,
      }
    })
    unrouted.sort(compareByStop)
    return { cards, unrouted }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- weekOrdersFor derives from days/counts listed
  }, [regions, routes, days, counts])

  /** Letter prefixes (SOU, WES ...) with how many of their regions sit OUTSIDE the given route. */
  const prefixesOutside = useMemo(() => {
    const byPrefix = new Map<string, Map<string | null, number>>()
    for (const r of regions) {
      const prefix = rteParts(r.route_code)?.prefix
      if (!prefix) continue
      const perRoute = byPrefix.get(prefix) ?? new Map<string | null, number>()
      perRoute.set(r.route_id, (perRoute.get(r.route_id) ?? 0) + 1)
      byPrefix.set(prefix, perRoute)
    }
    return (routeId: string) =>
      [...byPrefix.entries()]
        .map(([prefix, perRoute]) => ({
          prefix,
          n: [...perRoute.entries()].reduce((sum, [rid, n]) => (rid === routeId ? sum : sum + n), 0),
        }))
        .filter((p) => p.n > 0)
        .sort((a, b) => a.prefix.localeCompare(b.prefix))
  }, [regions])

  // Grouped by contractor so every route a contractor drives sits together, one block of color
  // at a time; within a contractor's block, routes are A-Z. Split/unassigned routes trail at the end.
  const visibleCards = useMemo(() => {
    const visible = contractorFilter === 'all' ? cards : cards.filter((c) => c.contractorId === contractorFilter || c.split.some((s) => s.contractorId === contractorFilter))
    const order = new Map(contractors.map((c, i) => [c.id, i]))
    const groupRank = (c: RouteCard) => (c.contractorId === null ? (c.split.length > 1 ? contractors.length + 1 : contractors.length) : order.get(c.contractorId) ?? contractors.length)
    return [...visible].sort((a, b) => {
      const rank = groupRank(a) - groupRank(b)
      if (rank !== 0) return rank
      return a.route.name.localeCompare(b.route.name, undefined, { numeric: true, sensitivity: 'base' })
    })
  }, [cards, contractorFilter, contractors])

  const submitNew = (e: FormEvent) => {
    e.preventDefault()
    const name = newName.trim()
    if (!name) return
    run(() => createRoute({ name }), () => `Route "${name}" created. Add regions to it below.`)
    setNewName('')
  }

  const startRename = (card: RouteCard) => {
    setEditingId(card.route.id)
    setDraftName(card.route.name)
  }

  const submitRename = (e: FormEvent, card: RouteCard) => {
    e.preventDefault()
    const name = draftName.trim()
    setEditingId(null)
    if (!name || name === card.route.name) return
    run(() => renameRoute({ routeId: card.route.id, name }), () => `"${card.route.name}" is now "${name}".`)
  }

  const assignDay = (card: RouteCard, date: string, contractorId: string) =>
    run(
      () => setRouteDayAssignment({ date, routeId: card.route.id, contractorId }),
      (moved) => `${card.route.name} on ${formatDay(date, { weekday: 'long', day: 'numeric' })}: ${nameOf(contractorId)}. ${ordersWord(moved)} moved.`,
    )

  const RouteSelect = ({ region, className }: { region: AllocRegion; className?: string }) => (
    <Select
      value={region.route_id ?? NO_ROUTE}
      disabled={pending}
      onValueChange={(v) => {
        const routeId = v === NO_ROUTE ? null : v
        const target = routeId ? routes.find((x) => x.id === routeId)?.name ?? 'route' : 'no route'
        run(() => setRegionRoute({ localityId: region.id, routeId }), () => `${region.name} moved to ${target}.`)
      }}
    >
      <SelectTrigger className={cn('h-7 w-[11rem] text-xs', className)} aria-label={`Route for ${region.name}`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_ROUTE}>No route</SelectItem>
        {routes.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}
      </SelectContent>
    </Select>
  )

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-sm font-medium">
            {routes.length} route{routes.length === 1 ? '' : 's'}
            <span className="font-normal text-muted-foreground">
              {' '}· {ordersWord(cards.reduce((s, c) => s + c.weekOrders, 0))} in view
              {unrouted.length > 0 ? ` · ${unrouted.length} region${unrouted.length === 1 ? '' : 's'} on no route` : ''}
            </span>
          </p>
          <Select value={contractorFilter} onValueChange={setContractorFilter}>
            <SelectTrigger className="h-8 w-[11rem] text-xs" aria-label="Narrow to routes driven by one contractor">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Driven by anyone</SelectItem>
              {contractors.map((c) => <SelectItem key={c.id} value={c.id}>Driven by {c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <form onSubmit={submitNew} className="flex gap-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New route name"
            className="h-9 sm:w-56"
            aria-label="New route name"
            maxLength={60}
            disabled={pending}
          />
          <Button type="submit" size="sm" disabled={pending || !newName.trim()}>
            <Plus className="mr-1.5 h-4 w-4" />
            Add
          </Button>
        </form>
      </div>

      <section aria-label="Routes" className="space-y-3">
          {visibleCards.map((card) => {
            const isOpen = openId === card.route.id
            const isEditing = editingId === card.route.id
            const standingColor = contractorColor(card.contractorId)
            return (
              <div key={card.route.id} className={cn('overflow-hidden rounded-xl border-l-4 border bg-card shadow-sm transition-shadow hover:shadow-md', standingColor.border)}>
                <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                  <button
                    type="button"
                    onClick={() => setOpenId(isOpen ? null : card.route.id)}
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? 'Hide' : 'Show'} regions of ${card.route.name}`}
                    className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  </button>

                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <form onSubmit={(e) => submitRename(e, card)} className="flex items-center gap-1.5">
                        <Input
                          autoFocus
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Escape') setEditingId(null) }}
                          className="h-8 max-w-xs"
                          aria-label="Route name"
                          maxLength={60}
                        />
                        <Button type="submit" size="icon" variant="ghost" className="h-8 w-8" aria-label="Save name">
                          <Check className="h-4 w-4" />
                        </Button>
                        <Button type="button" size="icon" variant="ghost" className="h-8 w-8" aria-label="Cancel" onClick={() => setEditingId(null)}>
                          <X className="h-4 w-4" />
                        </Button>
                      </form>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-base font-semibold">{card.route.name}</span>
                        <button
                          type="button"
                          onClick={() => startRename(card)}
                          aria-label={`Rename ${card.route.name}`}
                          className="rounded p-1 text-muted-foreground opacity-70 hover:bg-accent hover:text-foreground hover:opacity-100"
                          disabled={pending}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    <div className="mt-0.5 text-sm text-muted-foreground">
                      {card.regions.length} region{card.regions.length === 1 ? '' : 's'} · {ordersWord(card.weekOrders)} in view
                      {card.contractorId === null && card.split.length > 1 && (
                        <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-400">
                          split: {card.split.map((s) => `${nameOf(s.contractorId)} ${s.n}`).join(', ')}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="hidden text-xs font-medium uppercase tracking-wide text-muted-foreground sm:inline">Standing</span>
                    <Select
                      value={card.contractorId ?? (card.split.length > 1 ? MIXED : '')}
                      disabled={pending || card.regions.length === 0}
                      onValueChange={(v) => {
                        if (v === MIXED) return
                        run(
                          () => setRouteStandingContractor({ routeId: card.route.id, contractorId: v }),
                          (moved) => `${card.route.name} now belongs to ${nameOf(v)}. ${ordersWord(moved)} moved.`,
                        )
                      }}
                    >
                      <SelectTrigger
                        className={cn(
                          'h-9 w-[12rem] gap-2 font-medium',
                          card.contractorId === null && card.split.length > 1 ? 'border-amber-500/60 text-amber-500' : [standingColor.text, standingColor.border],
                        )}
                        aria-label={`Standing contractor for ${card.route.name}`}
                      >
                        <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', card.contractorId === null && card.split.length > 1 ? 'bg-amber-400' : standingColor.dot)} aria-hidden />
                        <SelectValue placeholder="Nobody" />
                      </SelectTrigger>
                      <SelectContent>
                        {card.split.length > 1 && <SelectItem value={MIXED} disabled>Split between contractors</SelectItem>}
                        {contractors.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {card.regions.length === 0 && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        aria-label={`Remove empty route ${card.route.name}`}
                        disabled={pending}
                        onClick={() => run(() => deleteRoute({ routeId: card.route.id }), () => `Route "${card.route.name}" removed.`)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>

                <RouteWeekStrip
                  days={days}
                  today={today}
                  routeName={card.route.name}
                  regions={card.regions}
                  standingContractorId={card.contractorId}
                  contractors={contractors}
                  overrideMap={overrideMap}
                  counts={counts}
                  pending={pending}
                  onAssign={(date, contractorId) => assignDay(card, date, contractorId)}
                />

                {isOpen && (
                  <ul className="divide-y border-t">
                    {prefixesOutside(card.route.id).length > 0 && (
                      <li className="flex flex-wrap items-center gap-2 px-3 py-2 pl-11 text-xs text-muted-foreground">
                        <span>Pull in every stop coded</span>
                        <Select
                          value=""
                          disabled={pending}
                          onValueChange={(prefix) =>
                            run(
                              () => moveRegionsByPrefix({ prefix, routeId: card.route.id }),
                              (moved) => `${moved} ${prefix} region${moved === 1 ? '' : 's'} moved to ${card.route.name}.`,
                            )
                          }
                        >
                          <SelectTrigger className="h-7 w-[9.5rem] text-xs" aria-label={`Pull regions into ${card.route.name} by stop code prefix`}>
                            <SelectValue placeholder="code prefix…" />
                          </SelectTrigger>
                          <SelectContent>
                            {prefixesOutside(card.route.id).map((p) => (
                              <SelectItem key={p.prefix} value={p.prefix}>
                                {p.prefix} · {p.n} elsewhere
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <span>into this route</span>
                      </li>
                    )}
                    {card.regions.length === 0 && (
                      <li className="px-3 py-4 text-center text-sm text-muted-foreground">
                        No regions yet. Pick a code prefix above, or open another route and move regions here one by one.
                      </li>
                    )}
                    {card.regions.map((r) => (
                      <li key={r.id} className="flex items-center gap-3 px-3 py-1.5 pl-11">
                        <span className="w-14 shrink-0 font-mono text-xs tabular-nums text-muted-foreground" title="Stop number in the run">
                          {r.route_code || '—'}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm">{r.name}</div>
                          <div className="truncate text-xs text-muted-foreground">
                            {r.district || '—'}
                            {card.contractorId === null && <span> · {nameOf(r.contractor_id)}</span>}
                          </div>
                        </div>
                        <span className="w-8 text-right text-xs tabular-nums text-muted-foreground">{weekOrdersFor(r)}</span>
                        <RouteSelect region={r} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
      </section>

      {visibleCards.length === 0 && (
        <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
          {contractorFilter === 'all' ? 'No routes yet. Name one above, then pull its regions in by stop code.' : 'This contractor drives no route in view.'}
        </p>
      )}

      {unrouted.length > 0 && contractorFilter === 'all' && (
        <div className="rounded-lg border border-dashed bg-card">
          <div className="px-3 py-2.5">
            <div className="font-medium">Regions on no route</div>
            <div className="text-xs text-muted-foreground">
              {unrouted.length} region{unrouted.length === 1 ? '' : 's'}. Pick a route for each so the rider knows the run.
            </div>
          </div>
          <ul className="max-h-80 divide-y overflow-y-auto border-t">
            {unrouted.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">{r.name}</div>
                  <div className="truncate text-xs text-muted-foreground">{r.district || '—'} · {nameOf(r.contractor_id)}</div>
                </div>
                <span className="w-8 text-right text-xs tabular-nums text-muted-foreground">{weekOrdersFor(r)}</span>
                <RouteSelect region={r} />
              </li>
            ))}
          </ul>
        </div>
      )}

      <div
        role="status"
        aria-live="polite"
        className={cn('min-h-[1.25rem] text-xs', message?.tone === 'error' ? 'text-destructive' : 'text-muted-foreground')}
      >
        {pending ? 'Saving…' : message?.text ?? ''}
      </div>
    </div>
  )
}
