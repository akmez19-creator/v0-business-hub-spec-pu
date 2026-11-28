'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { ChevronLeft, ChevronRight, MapPin } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { addWorkingDays, formatRange, HORIZON_WORKING_DAYS, nextWorkingDay, VISIBLE_DAYS, workingDays } from '@/lib/allocation/week'
import { WeekGrid } from './week-grid'
import { DaySheet } from './day-sheet'
import { RoutesPanel } from './routes-panel'
import { overrideKey, type AllocContractor, type AllocRegion, type AllocRoute, type DayOverride, type OrderCounts } from './types'

interface Props {
  /** First working day in view. */
  start: string
  today: string
  contractors: AllocContractor[]
  routes: AllocRoute[]
  regions: AllocRegion[]
  overrides: DayOverride[]
  counts: OrderCounts
}

export function AllocationContent({ start, today, contractors, routes, regions, overrides, counts }: Props) {
  const router = useRouter()
  const days = useMemo(() => workingDays(start), [start])
  const overrideMap = useMemo(
    () => new Map(overrides.map((o) => [overrideKey(o.place_date, o.locality_id), o.contractor_id])),
    [overrides],
  )
  const [selected, setSelected] = useState<{ contractorId: string; date: string } | null>(null)

  const goTo = (from: string) => router.push(`/dashboard/admin/allocation?from=${from}`)
  const showsToday = days.includes(today)
  const lastDay = days[days.length - 1]
  const selectedContractor = selected ? contractors.find((c) => c.id === selected.contractorId) ?? null : null

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Allocation</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Routes first: each route and who drives it, day by day. Open orders follow every change.
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href="/dashboard/admin/regions">
            <MapPin className="mr-2 h-4 w-4" />
            View regions
          </Link>
        </Button>
      </header>

      <Tabs defaultValue="routes" className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <TabsList>
            <TabsTrigger value="routes">Routes</TabsTrigger>
            <TabsTrigger value="calendar">Calendar</TabsTrigger>
          </TabsList>

          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" aria-label={`Earlier ${VISIBLE_DAYS} working days`} onClick={() => goTo(addWorkingDays(start, -VISIBLE_DAYS))}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <div className="min-w-[13rem] text-center">
              <div className="text-sm font-medium tabular-nums">{formatRange(start, lastDay)}</div>
              <div className="text-[11px] text-muted-foreground">
                {showsToday ? `Today + ${HORIZON_WORKING_DAYS} working days` : `${VISIBLE_DAYS} working days`}
              </div>
            </div>
            <Button variant="outline" size="icon" aria-label={`Later ${VISIBLE_DAYS} working days`} onClick={() => goTo(addWorkingDays(start, VISIBLE_DAYS))}>
              <ChevronRight className="h-4 w-4" />
            </Button>
            {!showsToday && (
              <Button variant="ghost" size="sm" onClick={() => goTo(nextWorkingDay(today))}>
                Today
              </Button>
            )}
          </div>
        </div>

        <TabsContent value="routes" className="space-y-3">
          <RoutesPanel
            days={days}
            today={today}
            contractors={contractors}
            routes={routes}
            regions={regions}
            overrideMap={overrideMap}
            counts={counts}
          />
          <p className="text-xs text-muted-foreground">
            One card per route. &ldquo;Standing&rdquo; is who normally drives it; the boxes are who drives it
            each day in view, amber when that differs. Open a route to see its stops in run order.
          </p>
        </TabsContent>

        <TabsContent value="calendar" className="space-y-3">
          <WeekGrid
            days={days}
            today={today}
            contractors={contractors}
            routes={routes}
            regions={regions}
            overrideMap={overrideMap}
            counts={counts}
            onSelect={(contractorId, date) => setSelected({ contractorId, date })}
          />
          <p className="text-xs text-muted-foreground">
            Numbers are orders due that day; the route names underneath are what the rider runs.
            Click a cell to hand over a route or a single region. Starts on today&apos;s working day and runs
            {' '}{HORIZON_WORKING_DAYS} working days ahead; Sunday is not shown: no deliveries.
          </p>
        </TabsContent>
      </Tabs>

      <DaySheet
        open={Boolean(selected && selectedContractor)}
        onOpenChange={(open) => { if (!open) setSelected(null) }}
        contractor={selectedContractor}
        date={selected?.date ?? null}
        contractors={contractors}
        routes={routes}
        regions={regions}
        overrideMap={overrideMap}
        counts={counts}
      />
    </div>
  )
}
