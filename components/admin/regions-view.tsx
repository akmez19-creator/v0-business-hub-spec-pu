'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { CalendarClock, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { compareRte } from '@/lib/allocation/rte'

export interface RegionRow {
  id: string
  name: string
  district: string | null
  route_code: string | null
  route_name: string | null
  route_order: number | null
  contractor_name: string | null
}

const ALL = '__all'
const NONE = '__none'

type SortKey = 'run' | 'name'

/** Route after route, each in the order the rider drives it. Regions on no route close the list. */
function compareRun(a: RegionRow, b: RegionRow): number {
  if (a.route_name !== b.route_name) {
    if (!a.route_name) return 1
    if (!b.route_name) return -1
    return (a.route_order ?? 0) - (b.route_order ?? 0) || a.route_name.localeCompare(b.route_name)
  }
  return compareRte(a.route_code, b.route_code) || a.name.localeCompare(b.name)
}

export function RegionsView({ regions }: { regions: RegionRow[] }) {
  const [query, setQuery] = useState('')
  const [route, setRoute] = useState(ALL)
  const [district, setDistrict] = useState(ALL)
  const [contractor, setContractor] = useState(ALL)
  const [sort, setSort] = useState<SortKey>('run')

  const routes = useMemo(
    () =>
      [...new Map(regions.filter((r) => r.route_name).map((r) => [r.route_name as string, r.route_order ?? 0])).entries()]
        .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
        .map(([name]) => name),
    [regions],
  )
  const districts = useMemo(() => [...new Set(regions.map((r) => r.district).filter(Boolean) as string[])].sort(), [regions])
  const contractors = useMemo(() => [...new Set(regions.map((r) => r.contractor_name).filter(Boolean) as string[])].sort(), [regions])

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = regions.filter((r) =>
      (!q || r.name.toLowerCase().includes(q) || (r.route_name ?? '').toLowerCase().includes(q) || (r.route_code ?? '').toLowerCase().includes(q)) &&
      (route === ALL || (route === NONE ? !r.route_name : r.route_name === route)) &&
      (district === ALL || r.district === district) &&
      (contractor === ALL || r.contractor_name === contractor),
    )
    return list.sort(sort === 'run' ? compareRun : (a, b) => a.name.localeCompare(b.name))
  }, [regions, query, route, district, contractor, sort])

  const uncovered = regions.filter((r) => !r.contractor_name).length
  const unrouted = regions.filter((r) => !r.route_name).length
  const noStop = regions.filter((r) => !r.route_code).length

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Regions</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {regions.length} regions · {routes.length} routes · {districts.length} districts · {contractors.length} contractors
            {uncovered > 0 ? ` · ${uncovered} with no contractor` : ''}
            {unrouted > 0 ? ` · ${unrouted} on no route` : ''}
            {noStop > 0 ? ` · ${noStop} with no stop number` : ''}
          </p>
        </div>
        <Button asChild size="sm">
          <Link href="/dashboard/admin/allocation">
            <CalendarClock className="mr-2 h-4 w-4" />
            Change who covers what
          </Link>
        </Button>
      </header>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <div className="relative flex-1 sm:min-w-[14rem]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search region, route or stop…" className="pl-8" aria-label="Search regions" />
        </div>
        <Select value={route} onValueChange={setRoute}>
          <SelectTrigger className="sm:w-52" aria-label="Route">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All routes</SelectItem>
            {unrouted > 0 && <SelectItem value={NONE}>No route</SelectItem>}
            {routes.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={district} onValueChange={setDistrict}>
          <SelectTrigger className="sm:w-44" aria-label="District">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All districts</SelectItem>
            {districts.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={contractor} onValueChange={setContractor}>
          <SelectTrigger className="sm:w-44" aria-label="Contractor">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All contractors</SelectItem>
            {contractors.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={(v) => setSort(v as SortKey)}>
          <SelectTrigger className="sm:w-40" aria-label="Sort">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="run">Run order</SelectItem>
            <SelectItem value="name">A to Z</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-24">Stop</TableHead>
              <TableHead>Region</TableHead>
              <TableHead>Route</TableHead>
              <TableHead>District</TableHead>
              <TableHead>Contractor</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">No region matches.</TableCell>
              </TableRow>
            )}
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className={`font-mono text-xs tabular-nums ${r.route_code ? '' : 'text-amber-500'}`}>{r.route_code || 'none'}</TableCell>
                <TableCell className="font-medium">{r.name}</TableCell>
                <TableCell className={r.route_name ? '' : 'text-muted-foreground'}>{r.route_name || 'No route'}</TableCell>
                <TableCell className="text-muted-foreground">{r.district || '—'}</TableCell>
                <TableCell className={r.contractor_name ? '' : 'text-amber-500'}>{r.contractor_name || 'Nobody'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        Showing {rows.length} of {regions.length}. Stop is the RTE number stamped on every order; in run order the
        list reads the way the rider drives. This page is read-only; routes and assignments are made in Allocation.
      </p>
    </div>
  )
}
