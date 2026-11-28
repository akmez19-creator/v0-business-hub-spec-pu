'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { Download, FileText, FilePenLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { RiderChanges } from '@/lib/rider-sheet-changes'
import { RouteCheck } from '@/components/route/route-check'

const fetcher = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : { changes: [] }))
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Mauritius' })

/** Storekeeper: the day's rider sheets (AD-list columns) for every contractor, or one - and what changed since they were printed. */
export function RiderSheetDownload({ date, contractors }: { date: string; contractors: { id: string; name: string }[] }) {
  const [contractor, setContractor] = useState('')
  const [sort, setSort] = useState<'name' | 'rte'>('rte')
  const [open, setOpen] = useState(false)
  const href = `/api/storekeeper/rider-sheet?date=${date}&sort=${sort}${contractor ? `&contractor=${contractor}` : ''}`
  const changesHref = `/api/storekeeper/rider-sheet/changes?date=${date}${contractor ? `&contractor=${contractor}` : ''}`
  const { data, mutate } = useSWR<{ changes: RiderChanges[] }>(changesHref, fetcher, { refreshInterval: 30_000 })
  const changes = data?.changes ?? []
  return (
    <div className="space-y-2">
      <RouteCheck date={date} contractorId={contractor || null} />
      <div className="glass-card rounded-xl p-3 flex flex-wrap items-center gap-2">
        <p className="text-xs font-medium text-muted-foreground flex-1 min-w-[10rem]">Rider sheets for this day (PDF one page per rider · Excel one tab per rider)</p>
        <label className="sr-only" htmlFor="rider-sheet-contractor">Contractor</label>
        <select id="rider-sheet-contractor" value={contractor} onChange={(e) => setContractor(e.target.value)} className="h-8 rounded-md border border-border bg-background px-2 text-xs">
          <option value="">All contractors</option>
          {contractors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="sr-only" htmlFor="rider-sheet-sort">Sort</label>
        <select id="rider-sheet-sort" value={sort} onChange={(e) => setSort(e.target.value as 'name' | 'rte')} className="h-8 rounded-md border border-border bg-background px-2 text-xs">
          <option value="rte">Run order (RTE)</option>
          <option value="name">Name A–Z</option>
        </select>
        <Button asChild size="sm" className="h-8 text-xs" onClick={() => setTimeout(() => mutate(), 2000)}>
          <a href={`${href}&format=pdf`} download><FileText className="w-3.5 h-3.5 mr-1" aria-hidden="true" />PDF</a>
        </Button>
        <Button asChild size="sm" variant="outline" className="h-8 text-xs" onClick={() => setTimeout(() => mutate(), 2000)}>
          <a href={href} download><Download className="w-3.5 h-3.5 mr-1" aria-hidden="true" />Excel</a>
        </Button>
      </div>

      {changes.length > 0 && (
        <div role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setOpen((o) => !o)} className="flex-1 min-w-[10rem] text-left text-xs font-semibold text-amber-500" aria-expanded={open}>
              {changes.length} rider{changes.length > 1 ? 's' : ''} changed since the sheet was printed: {changes.map((c) => `${c.rider} (+${c.added.length} −${c.removed.length}${c.changed.length ? ` ~${c.changed.length}` : ''}${c.addresses?.length ? ` · ${c.addresses.length} address` : ''})`).join(' · ')}
            </button>
            <Button asChild size="sm" variant="outline" className="h-8 text-xs border-amber-500/50" onClick={() => setTimeout(() => mutate(), 2500)}>
              <a href={`${changesHref}&format=pdf`} download><FilePenLine className="w-3.5 h-3.5 mr-1" aria-hidden="true" />Print changes</a>
            </Button>
          </div>
          {open && (
            <ul className="space-y-2 text-[11px]">
              {changes.map((c) => (
                <li key={c.riderId} className="rounded-lg bg-background/60 p-2">
                  <p className="font-semibold">{c.rider} <span className="font-normal text-muted-foreground">· printed {hhmm(c.issuedAt)}</span></p>
                  {c.added.map((o) => <p key={o.id} className="text-emerald-500">+ {o.customer} · {o.product} ×{o.qty}{o.locality ? ` · ${o.locality}` : ''}</p>)}
                  {c.removed.map((o) => <p key={o.id} className="text-red-500">− {o.customer} · {o.product} ×{o.qty} ({o.reason})</p>)}
                  {c.changed.map(({ before, after }) => <p key={after.id} className="text-amber-500">~ {after.customer}: {before.product} ×{before.qty} → {after.product} ×{after.qty}</p>)}
                  {c.addresses?.map(({ before, after }) => <p key={`address-${after.id}`} className="break-words">Address for {after.customer}: {before.address ?? before.locality ?? 'Not recorded'} → {[after.locality, after.address].filter(Boolean).join(' · ') || 'No verified address'} <span className="text-muted-foreground">· no stock movement</span></p>)}
                  {c.net.length > 0 && <p className="mt-1 text-muted-foreground">Load: {c.net.map((n) => `${n.delta > 0 ? '+' : ''}${n.delta} ${n.product}`).join(' · ')}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
