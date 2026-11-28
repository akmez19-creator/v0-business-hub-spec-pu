'use client'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { formatDay } from '@/lib/allocation/week'
import { contractorColor } from '@/lib/allocation/contractor-color'
import { overrideKey, regionKey, type AllocContractor, type AllocRegion, type OrderCounts } from './types'

const MIXED = '__mixed'
const NOBODY = '__nobody'

interface Props {
  days: string[]
  today: string
  routeName: string
  regions: AllocRegion[]
  /** Contractor holding every region on the standing map, or null when split. */
  standingContractorId: string | null
  contractors: AllocContractor[]
  overrideMap: Map<string, string>
  counts: OrderCounts
  pending: boolean
  onAssign: (date: string, contractorId: string) => void
}

interface DayState {
  date: string
  contractorId: string | null | undefined
  split: boolean
  orders: number
  past: boolean
  isToday: boolean
}

/**
 * Who runs this route each day. Consecutive days driven by the same
 * contractor are merged into one block, so a steady week reads as one name
 * with a run of dates underneath, instead of the same name repeated in six
 * identical dropdowns. Picking a new contractor on a block reassigns every
 * (non-past) date inside it at once.
 */
export function RouteWeekStrip({ days, today, routeName, regions, standingContractorId, contractors, overrideMap, counts, pending, onAssign }: Props) {
  const nameOf = (id: string | null | undefined) => contractors.find((c) => c.id === id)?.name ?? 'Nobody'

  const dayState = (date: string): DayState => {
    const tally = new Map<string | null, number>()
    let orders = 0
    for (const r of regions) {
      const effective = overrideMap.get(overrideKey(date, r.id)) ?? r.contractor_id
      tally.set(effective, (tally.get(effective) ?? 0) + 1)
      orders += counts.byRegionDay[`${regionKey(r.name)}|${date}`] ?? 0
    }
    const contractorId = tally.size === 1 ? [...tally.keys()][0] : undefined
    return { date, contractorId, split: tally.size > 1, orders, past: date < today, isToday: date === today }
  }

  const states = days.map(dayState)

  const runs: DayState[][] = []
  for (const s of states) {
    const key = s.split ? MIXED : s.contractorId ?? NOBODY
    const last = runs[runs.length - 1]
    const lastKey = last ? (last[0].split ? MIXED : last[0].contractorId ?? NOBODY) : undefined
    if (last && lastKey === key) last.push(s)
    else runs.push([s])
  }

  return (
    <div className="flex gap-2 border-t px-4 py-3" role="group" aria-label={`${routeName}: contractor per day`}>
      {runs.map((run) => {
        const first = run[0]
        const allPast = run.every((d) => d.past)
        const differsFromStanding = !first.split && first.contractorId !== standingContractorId
        const color = first.split ? null : contractorColor(first.contractorId)
        const value = first.split ? MIXED : first.contractorId ?? NOBODY
        const label =
          run.length === 1
            ? formatDay(first.date, { weekday: 'long', day: 'numeric', month: 'long' })
            : `${formatDay(first.date, { weekday: 'long', day: 'numeric' })} to ${formatDay(run[run.length - 1].date, { weekday: 'long', day: 'numeric' })}`

        return (
          <div
            key={first.date}
            style={{ flex: run.length }}
            className={cn(
              'min-w-0 overflow-hidden rounded-xl border transition-colors',
              color ? color.border : 'border-amber-500/50',
              color ? color.bg : 'bg-amber-500/10',
              differsFromStanding && 'ring-2 ring-amber-400/80',
              allPast && 'opacity-50',
            )}
          >
            <Select
              value={value}
              disabled={pending || allPast || regions.length === 0}
              onValueChange={(v) => {
                if (v === MIXED || v === NOBODY) return
                for (const d of run) if (!d.past) onAssign(d.date, v)
              }}
            >
              <SelectTrigger
                className={cn(
                  'h-10 w-full justify-start gap-2 rounded-none border-0 border-b bg-transparent px-3 text-sm font-semibold shadow-none focus:ring-0 focus:ring-offset-0',
                  color ? [color.text, color.border] : ['text-amber-300', 'border-amber-500/40'],
                )}
                aria-label={`${routeName}, ${label}: ${first.split ? 'split between contractors' : nameOf(first.contractorId)}`}
              >
                <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', color ? color.dot : 'bg-amber-400')} aria-hidden />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {first.split && <SelectItem value={MIXED} disabled>Split</SelectItem>}
                {value === NOBODY && <SelectItem value={NOBODY} disabled>Nobody</SelectItem>}
                {contractors.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="flex">
              {run.map((d, i) => (
                <div
                  key={d.date}
                  className={cn(
                    'flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 py-2',
                    i > 0 && 'border-l border-border/40',
                    d.isToday && 'bg-foreground/[0.06]',
                  )}
                >
                  <span className={cn('text-[11px] uppercase tracking-wide leading-none', d.isToday ? 'font-bold text-foreground' : 'text-muted-foreground')}>
                    {formatDay(d.date, { weekday: 'short' })}
                  </span>
                  <span className={cn('text-sm font-semibold tabular-nums leading-none', d.isToday ? 'text-foreground' : 'text-foreground/80')}>
                    {formatDay(d.date, { day: 'numeric' })}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">{d.orders || '–'}</span>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
