'use client'

import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Undo2 } from 'lucide-react'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { formatDay } from '@/lib/allocation/week'
import {
  clearDayAssignment,
  handOverDay,
  setDayAssignment,
  setRouteDayAssignment,
  setRouteStandingContractor,
  setStandingContractor,
} from '@/lib/allocation-actions'
import { overrideKey, regionKey, type AllocContractor, type AllocRegion, type AllocRoute, type OrderCounts } from './types'
import { ordersWord, useAllocationAction } from './use-allocation-action'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  contractor: AllocContractor | null
  date: string | null
  contractors: AllocContractor[]
  routes: AllocRoute[]
  regions: AllocRegion[]
  overrideMap: Map<string, string>
  counts: OrderCounts
}

interface RouteGroup {
  route: AllocRoute | null
  regions: AllocRegion[]
  total: number
  orders: number
}

export function DaySheet({ open, onOpenChange, contractor, date, contractors, routes, regions, overrideMap, counts }: Props) {
  const { run, pending, message, clearMessage } = useAllocationAction()
  const [permanent, setPermanent] = useState(false)
  const [handOverTo, setHandOverTo] = useState<string>('')

  useEffect(() => {
    if (!open) return
    setPermanent(false)
    setHandOverTo('')
    clearMessage()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the sheet (re)opens
  }, [open, contractor?.id, date])

  const nameOf = (id: string | null | undefined) => contractors.find((c) => c.id === id)?.name ?? 'Nobody'
  const ordersFor = (r: AllocRegion) => (date ? counts.byRegionDay[`${regionKey(r.name)}|${date}`] ?? 0 : 0)

  const { groups, coveredCount, movedOut } = useMemo(() => {
    if (!contractor || !date) return { groups: [] as RouteGroup[], coveredCount: 0, movedOut: [] as AllocRegion[] }
    const effective = (r: AllocRegion) => overrideMap.get(overrideKey(date, r.id)) ?? r.contractor_id

    const totals = new Map<string | null, number>()
    for (const r of regions) totals.set(r.route_id, (totals.get(r.route_id) ?? 0) + 1)

    const byRoute = new Map<string | null, AllocRegion[]>()
    let coveredCount = 0
    for (const r of regions) {
      if (effective(r) !== contractor.id) continue
      coveredCount++
      const list = byRoute.get(r.route_id) ?? []
      list.push(r)
      byRoute.set(r.route_id, list)
    }

    const groups: RouteGroup[] = [...byRoute.entries()].map(([routeId, list]) => ({
      route: routeId ? routes.find((x) => x.id === routeId) ?? null : null,
      regions: list.sort((a, b) => ordersFor(b) - ordersFor(a) || a.name.localeCompare(b.name)),
      total: totals.get(routeId) ?? list.length,
      orders: list.reduce((s, r) => s + ordersFor(r), 0),
    }))
    groups.sort((a, b) => b.orders - a.orders || b.regions.length - a.regions.length)

    const movedOut = regions
      .filter((r) => r.contractor_id === contractor.id && effective(r) !== contractor.id)
      .sort((a, b) => a.name.localeCompare(b.name))
    return { groups, coveredCount, movedOut }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ordersFor is derived from counts/date already listed
  }, [contractor, date, regions, routes, overrideMap, counts])

  if (!contractor || !date) return null

  const totalOrders = counts.byContractorDay[`${contractor.id}|${date}`] ?? 0
  const dayLabel = formatDay(date, { weekday: 'long', day: 'numeric', month: 'long' })
  const routeCount = groups.filter((g) => g.route).length

  const moveRegion = (r: AllocRegion, toId: string) => {
    if (permanent) {
      run(
        () => setStandingContractor({ localityId: r.id, contractorId: toId }),
        (moved) => `${r.name} now belongs to ${nameOf(toId)}. ${ordersWord(moved)} moved.`,
      )
    } else {
      run(
        () => setDayAssignment({ date, localityId: r.id, contractorId: toId }),
        (moved) => `${r.name} goes to ${nameOf(toId)} on ${formatDay(date)}. ${ordersWord(moved)} moved.`,
      )
    }
  }

  const moveRoute = (route: AllocRoute, toId: string) => {
    if (permanent) {
      run(
        () => setRouteStandingContractor({ routeId: route.id, contractorId: toId }),
        (moved) => `${route.name} now belongs to ${nameOf(toId)}. ${ordersWord(moved)} moved.`,
      )
    } else {
      run(
        () => setRouteDayAssignment({ date, routeId: route.id, contractorId: toId }),
        (moved) => `${route.name} goes to ${nameOf(toId)} on ${formatDay(date)}. ${ordersWord(moved)} moved.`,
      )
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
        <SheetHeader className="border-b px-6 py-4 text-left">
          <SheetTitle>{contractor.name}</SheetTitle>
          <SheetDescription>
            {dayLabel} · {ordersWord(totalOrders)} · {routeCount} route{routeCount === 1 ? '' : 's'} · {coveredCount} region{coveredCount === 1 ? '' : 's'}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          <section className="rounded-lg border bg-muted/30 p-4">
            <div className="text-sm font-medium">Hand over the whole day</div>
            <p className="mt-1 text-xs text-muted-foreground">
              {contractor.name} is off on {formatDay(date)}: everything he covers that day goes to one contractor.
            </p>
            <div className="mt-3 flex gap-2">
              <Select value={handOverTo} onValueChange={setHandOverTo} disabled={pending}>
                <SelectTrigger className="flex-1" aria-label="Hand over to">
                  <SelectValue placeholder="Choose contractor" />
                </SelectTrigger>
                <SelectContent>
                  {contractors.filter((c) => c.id !== contractor.id).map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                disabled={!handOverTo || pending || coveredCount === 0}
                onClick={() => run(
                  () => handOverDay({ date, fromContractorId: contractor.id, toContractorId: handOverTo }),
                  (moved) => `${coveredCount} regions handed to ${nameOf(handOverTo)} for ${formatDay(date)}. ${ordersWord(moved)} moved.`,
                )}
              >
                Hand over
              </Button>
            </div>
          </section>

          <section>
            <div className="flex items-center justify-between gap-4">
              <h3 className="text-sm font-medium">Routes on {formatDay(date)}</h3>
              <div className="flex items-center gap-2">
                <Switch id="permanent" checked={permanent} onCheckedChange={setPermanent} disabled={pending} />
                <Label htmlFor="permanent" className="text-xs text-muted-foreground">
                  {permanent ? 'Changes are permanent' : 'This day only'}
                </Label>
              </div>
            </div>

            {groups.length === 0 && (
              <div className="mt-3 rounded-lg border px-3 py-6 text-center text-sm text-muted-foreground">Nothing on this day.</div>
            )}

            <div className="mt-3 space-y-3">
              {groups.map((g) => (
                <div key={g.route?.id ?? 'none'} className="overflow-hidden rounded-lg border">
                  <div className="flex items-center gap-3 border-b bg-muted/30 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold">{g.route?.name ?? 'No route'}</div>
                      <div className="text-xs text-muted-foreground">
                        {g.regions.length === g.total
                          ? `${g.total} region${g.total === 1 ? '' : 's'}`
                          : `${g.regions.length} of ${g.total} regions`}
                        {' · '}
                        {ordersWord(g.orders)}
                      </div>
                    </div>
                    {g.route && (
                      <Select value={contractor.id} onValueChange={(v) => moveRoute(g.route!, v)} disabled={pending}>
                        <SelectTrigger className="h-8 w-[10.5rem]" aria-label={`Contractor for route ${g.route.name}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {contractors.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.id === contractor.id ? c.name : `Whole route → ${c.name}`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                  <ul className="divide-y">
                    {g.regions.map((r) => {
                      const n = ordersFor(r)
                      const movedIn = r.contractor_id !== contractor.id
                      return (
                        <li key={r.id} className="flex items-center gap-3 px-3 py-1.5">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm">{r.name}</div>
                            <div className="truncate text-xs text-muted-foreground">
                              {r.district || '—'}
                              {movedIn && <span className="text-emerald-500"> · from {nameOf(r.contractor_id)} today</span>}
                            </div>
                          </div>
                          <span className={cn('w-8 text-right text-sm tabular-nums', n === 0 && 'text-muted-foreground/40')}>{n}</span>
                          <Select value={contractor.id} onValueChange={(v) => moveRegion(r, v)} disabled={pending}>
                            <SelectTrigger className="h-7 w-[8.5rem] text-xs" aria-label={`Contractor for ${r.name}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {contractors.map((c) => (
                                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          {movedOut.length > 0 && (
            <section>
              <h3 className="text-sm font-medium">Moved away on {formatDay(date)}</h3>
              <ul className="mt-3 divide-y rounded-lg border">
                {movedOut.map((r) => (
                  <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 truncate text-sm">
                        <span className="font-medium">{r.name}</span>
                        <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                        <span className="text-amber-500">{nameOf(overrideMap.get(overrideKey(date, r.id)))}</span>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {routes.find((x) => x.id === r.route_id)?.name ?? 'No route'} · {ordersWord(ordersFor(r))}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={() => run(
                        () => clearDayAssignment({ date, localityId: r.id }),
                        (moved) => `${r.name} is back with ${contractor.name}. ${ordersWord(moved)} moved.`,
                      )}
                    >
                      <Undo2 className="mr-1.5 h-3.5 w-3.5" />
                      Undo
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div
          role="status"
          aria-live="polite"
          className={cn(
            'min-h-[2.75rem] border-t px-6 py-3 text-xs',
            message?.tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {pending ? 'Saving…' : message?.text ?? ''}
        </div>
      </SheetContent>
    </Sheet>
  )
}
