'use client'

import { useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatDay } from '@/lib/allocation/week'
import { contractorColor } from '@/lib/allocation/contractor-color'
import { overrideKey, type AllocContractor, type AllocRegion, type AllocRoute, type OrderCounts } from './types'

interface Props {
  days: string[]
  today: string
  contractors: AllocContractor[]
  routes: AllocRoute[]
  regions: AllocRegion[]
  overrideMap: Map<string, string>
  counts: OrderCounts
  onSelect: (contractorId: string, date: string) => void
}

const MAX_CHIPS = 3
const NO_ROUTE_KEY = '__none'

interface RouteChange {
  label: string
  delta: number
}

export function WeekGrid({ days, today, contractors, routes, regions, overrideMap, counts, onSelect }: Props) {
  const [showIdle, setShowIdle] = useState(false)

  const { standingLabel, changesFor, drives } = useMemo(() => {
    const routeName = (routeId: string | null) => (routeId ? routes.find((r) => r.id === routeId)?.name ?? 'Unnamed route' : 'No route')
    const routeTotal = new Map<string, number>()
    const standing = new Map<string, number>() // `${contractor}|${route}`
    const effective = new Map<string, number>() // `${contractor}|${route}|${date}`
    const drives = new Set<string>() // contractors holding at least one region, standing or by exception in view
    const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)

    for (const r of regions) {
      const rk = r.route_id ?? NO_ROUTE_KEY
      bump(routeTotal, rk)
      if (r.contractor_id) {
        bump(standing, `${r.contractor_id}|${rk}`)
        drives.add(r.contractor_id)
      }
      for (const d of days) {
        const who = overrideMap.get(overrideKey(d, r.id)) ?? r.contractor_id
        if (who) {
          bump(effective, `${who}|${rk}|${d}`)
          drives.add(who)
        }
      }
    }

    const routeKeys = [NO_ROUTE_KEY, ...routes.map((r) => r.id)]

    const standingLabel = (contractorId: string) => {
      const held = routeKeys
        .map((rk) => ({ rk, n: standing.get(`${contractorId}|${rk}`) ?? 0, total: routeTotal.get(rk) ?? 0 }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n)
      if (held.length === 0) return 'No routes'
      return held
        .map((x) => (x.n === x.total ? routeName(x.rk === NO_ROUTE_KEY ? null : x.rk) : `${routeName(x.rk === NO_ROUTE_KEY ? null : x.rk)} ${x.n}/${x.total}`))
        .join(' · ')
    }

    const changesFor = (contractorId: string, date: string): RouteChange[] => {
      const out: RouteChange[] = []
      for (const rk of routeKeys) {
        const base = standing.get(`${contractorId}|${rk}`) ?? 0
        const eff = effective.get(`${contractorId}|${rk}|${date}`) ?? 0
        if (eff === base) continue
        const total = routeTotal.get(rk) ?? 0
        const delta = eff - base
        const whole = Math.abs(delta) === total
        const name = routeName(rk === NO_ROUTE_KEY ? null : rk)
        out.push({ label: whole ? name : `${name} ${Math.abs(delta)}/${total}`, delta })
      }
      return out.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    }

    return { standingLabel, changesFor, drives }
  }, [regions, routes, days, overrideMap])

  // Working riders first: anyone with a route, most orders at the top; then riders with orders but no route.
  // Contractors with neither are folded away - they may have left long ago.
  const { active, idle } = useMemo(() => {
    const weekOrders = (id: string) => days.reduce((sum, d) => sum + (counts.byContractorDay[`${id}|${d}`] ?? 0), 0)
    const rows = contractors.map((c) => ({ c, hasRoute: drives.has(c.id), orders: weekOrders(c.id) }))
    const active = rows
      .filter((r) => r.hasRoute || r.orders > 0)
      .sort((a, b) => Number(b.hasRoute) - Number(a.hasRoute) || b.orders - a.orders || a.c.name.localeCompare(b.c.name))
    const idle = rows.filter((r) => !r.hasRoute && r.orders === 0).sort((a, b) => a.c.name.localeCompare(b.c.name))
    return { active, idle }
  }, [contractors, drives, days, counts])

  const visibleRows = showIdle ? [...active, ...idle] : active
  const hasUnassigned = days.some((d) => (counts.unassignedByDay[d] ?? 0) > 0)

  return (
    <div className="overflow-x-auto rounded-xl border bg-card shadow-sm">
      <table className="w-full min-w-[1100px] border-separate border-spacing-0 text-sm">
        <thead>
          <tr>
            <th scope="col" className="sticky left-0 z-10 w-56 border-b bg-card px-4 py-3.5 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Contractor · routes
            </th>
            {days.map((d) => (
              <th
                key={d}
                scope="col"
                className={cn('border-b px-2 py-3.5 text-center font-medium', d === today ? 'bg-primary/5 text-primary' : 'text-muted-foreground')}
              >
                <div className="text-xs font-semibold uppercase tracking-wide">{formatDay(d, { weekday: 'short' })}</div>
                <div className={cn('text-base tabular-nums', d === today ? 'font-bold' : 'font-normal text-foreground')}>
                  {formatDay(d, { day: 'numeric' })}
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map(({ c, hasRoute, orders }, rowIndex) => {
            const label = standingLabel(c.id)
            const isIdle = !hasRoute && orders === 0
            const color = contractorColor(c.id)
            return (
              <tr key={c.id} className={cn(isIdle && 'opacity-60', rowIndex % 2 === 1 && 'bg-foreground/[0.015]')}>
                <th scope="row" className="sticky left-0 z-10 w-56 max-w-[14rem] border-b bg-card px-4 py-2.5 text-left font-normal align-top">
                  <div className="flex items-center gap-2">
                    <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', color.dot)} aria-hidden />
                    <span className="truncate font-semibold">{c.name}</span>
                  </div>
                  <div className="mt-0.5 pl-[1.125rem] text-xs leading-snug text-muted-foreground" title={label}>{label}</div>
                </th>
                {days.map((d) => {
                  const n = counts.byContractorDay[`${c.id}|${d}`] ?? 0
                  const changes = changesFor(c.id, d)
                  const past = d < today
                  const shown = changes.slice(0, MAX_CHIPS)
                  const more = changes.length - shown.length
                  return (
                    <td key={d} className={cn('border-b p-1 align-top', d === today && 'bg-primary/5')}>
                      <button
                        type="button"
                        onClick={() => onSelect(c.id, d)}
                        aria-label={`${c.name}, ${formatDay(d, { weekday: 'long', day: 'numeric', month: 'long' })}: ${n} orders${changes.length ? `, ${changes.map((x) => `${x.delta > 0 ? 'plus' : 'minus'} ${x.label}`).join(', ')}` : ''}`}
                        className={cn(
                          'flex min-h-[4rem] w-full flex-col items-center rounded-lg px-1.5 py-1.5 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          past && 'opacity-60',
                        )}
                      >
                        <span className={cn('text-xl font-bold leading-tight tabular-nums', n === 0 && 'text-muted-foreground/40')}>{n}</span>
                        <span className="mt-1 flex w-full flex-col items-center gap-1 text-[11px] leading-4">
                          {shown.map((x) => (
                            <span
                              key={x.label}
                              title={x.label}
                              className={cn(
                                'max-w-full truncate rounded-full px-1.5 py-0.5 font-medium',
                                x.delta > 0 ? 'bg-emerald-500/10 text-emerald-400' : 'bg-amber-500/10 text-amber-400',
                              )}
                            >
                              {x.delta > 0 ? '+' : '−'} {x.label}
                            </span>
                          ))}
                          {more > 0 && <span className="text-muted-foreground">+{more} more</span>}
                        </span>
                      </button>
                    </td>
                  )
                })}
              </tr>
            )
          })}
          {active.length === 0 && (
            <tr>
              <td colSpan={days.length + 1} className="px-4 py-6 text-center text-sm text-muted-foreground">
                No contractor holds a route or has orders in view.
              </td>
            </tr>
          )}
          {idle.length > 0 && (
            <tr className="border-t">
              <td colSpan={days.length + 1} className="px-4 py-2">
                <button
                  type="button"
                  onClick={() => setShowIdle((v) => !v)}
                  aria-expanded={showIdle}
                  className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                >
                  {showIdle ? 'Hide' : 'Show'} {idle.length} contractor{idle.length === 1 ? '' : 's'} with no route and no orders in view
                  {!showIdle && ` · ${idle.map((r) => r.c.name).join(', ')}`}
                </button>
              </td>
            </tr>
          )}
          {hasUnassigned && (
            <tr className="border-t bg-muted/30">
              <th scope="row" className="sticky left-0 z-10 bg-muted/30 px-4 py-2 text-left font-normal text-muted-foreground">
                <div className="font-medium">No contractor</div>
                <div className="text-xs">orders with an unknown region</div>
              </th>
              {days.map((d) => {
                const n = counts.unassignedByDay[d] ?? 0
                return (
                  <td key={d} className="px-2 py-3 text-center">
                    <span className={cn('text-base tabular-nums', n ? 'font-semibold text-amber-500' : 'text-muted-foreground/40')}>{n}</span>
                  </td>
                )
              })}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
