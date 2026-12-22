'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronRight, RefreshCw } from 'lucide-react'
import type { CountReferences, LoadReference } from '@/lib/stock/count-reference'
import { cn } from '@/lib/utils'

type Product = { id: string; name: string; shelf_code: string | null; last_counted_at: string | null }
const dateText = (day: string) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', timeZone: 'Indian/Mauritius',
})
const root = '/dashboard/storekeeper'

function LoadNumbers({ line }: { line: LoadReference }) {
  return (
    <div className="space-y-1 text-xs">
      <dl className="grid grid-cols-4 gap-1 rounded-lg bg-muted/70 p-2 text-center">
        {[['Planned', line.planned], ['On van', line.carried], ['Issued', line.issued], ['To issue', line.stillToIssue]].map(([title, value]) =>
          <div key={title} className="min-w-0">
            <dt className="text-[11px] text-muted-foreground">{title}</dt>
            <dd className="text-sm font-semibold tabular-nums">{value}</dd>
          </div>)}
      </dl>
      {line.stillToIssue > 0 && <p className="font-medium text-amber-700 dark:text-amber-300">Check the remaining handover before counting.</p>}
      {(line.notLoaded > 0 || line.priorIssue > 0) && <p>Separate from plan · {line.notLoaded} marked no stock · {line.priorIssue} issued without a current confirmation.</p>}
    </div>
  )
}

export function CountContext({ refs, id }: { refs: CountReferences; id: string }) {
  const history = refs.history?.[id] ?? []
  const load = refs.load?.[id]
  return <div className="mb-3 space-y-2 text-xs">
    {load && <><p className="font-medium">Opening stock · {dateText(refs.day)} · order units</p><LoadNumbers line={load} /></>}
    {!refs.load && <p>Opening stock unavailable. Check the rider sheet.</p>}
    {history.length > 0 && <details>
      <summary className="cursor-pointer py-1 text-primary">Last approved count · {history[0].qty} on {dateText(history[0].day)}</summary>
      {history.map(h => <p key={h.approved} className="py-0.5 text-muted-foreground">{h.day} · {h.qty} counted</p>)}
    </details>}
    {!refs.history && <p>Previous counts unavailable.</p>}
    <p className="text-muted-foreground">Count saleable shelf stock across all locations. Exclude rider boxes, pending returns and damaged goods. Do not subtract the load again.</p>
  </div>
}

export function CountGuide<T extends Product>({ refs, products, counted, onPick }: {
  refs: CountReferences; products: T[]; counted: Set<string>; onPick: (p: T) => void
}) {
  const router = useRouter()
  const [filter, setFilter] = useState<'priority' | 'ads' | 'round'>('priority')
  const [limit, setLimit] = useState(6)
  const advertised = new Set(refs.campaigns?.ids ?? [])
  const queue = products.filter(p => {
    const ad = advertised.has(p.id), round = !!refs.load?.[p.id]
    return filter === 'ads' ? ad : filter === 'round' ? round : ad || round
  }).sort((a,b) => Number(advertised.has(b.id)) - Number(advertised.has(a.id))
    || Number(!!a.last_counted_at) - Number(!!b.last_counted_at)
    || (refs.load?.[b.id]?.planned ?? 0) - (refs.load?.[a.id]?.planned ?? 0)
    || a.name.localeCompare(b.name))
  const remaining = queue.filter(p => !counted.has(p.id))
  const snapshot = refs.campaigns && new Date(refs.campaigns.asOf)
  const previous = new Date(Date.parse(refs.today + 'T00:00:00Z') - 86400000).toISOString().slice(0,10)
  return (
    <section aria-label="Count after dispatch" className="space-y-3 rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">Count after dispatch</h2>
          <p className="text-xs text-muted-foreground">Set aside the rider load first. Count what remains.</p>
        </div>
        <button type="button" onClick={() => router.refresh()} aria-label="Refresh stock references" className="rounded-lg border p-2.5"><RefreshCw className="size-4" /></button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span>Load reference</span>
        {[...new Set([refs.today, refs.next])].map(day =>
          <Link key={day} href={root+'/stock-count?date='+day} scroll={false} prefetch={false}
            aria-current={refs.day === day ? 'date' : undefined}
            className={cn('rounded-lg border px-3 py-2',refs.day === day && 'bg-primary text-primary-foreground')}>
            {day === refs.today && 'Today · '}{dateText(day)}
          </Link>)}
      </div>
      <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
        {(['priority','ads','round'] as const).map(f => <button key={f} type="button" aria-pressed={filter===f}
          className={cn('flex-1 rounded-md px-2 py-2 text-xs font-medium',filter===f && 'bg-background shadow-sm')}
          onClick={() => { setFilter(f); setLimit(6) }}>{f==='priority'?'Priority':f==='ads'?'Advertised':'Round'}</button>)}
      </div>
      <div className="space-y-1 text-xs text-muted-foreground">
        {filter!=='round' && <p>{snapshot ? 'Saved ad list · '+snapshot.toLocaleString('en-GB',{timeZone:'Indian/Mauritius',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' MU'+(refs.campaigns?.unmapped ? ' · '+refs.campaigns.unmapped+' unlinked' : '') : 'Ad links unavailable. Use search to add products.'}</p>}
        {filter!=='ads' && (!refs.load || refs.unresolved>0) && <p>{!refs.load?'Round unavailable. Check Opening stock.':refs.unresolved+(refs.unresolved===1?' order line needs':' order lines need')+' a product match. Check Opening stock.'}</p>}
        <p className="flex justify-between font-medium text-foreground"><span>{remaining.length} left in this list</span><span>{queue.length-remaining.length} of {queue.length} in draft</span></p>
        {queue.length>0 && <progress aria-label="Products in this draft" className="h-1.5 w-full accent-primary" max={queue.length} value={queue.length-remaining.length} />}
      </div>
      <div className="divide-y divide-border">
        {remaining.slice(0,limit).map(p => {
          const l=refs.load?.[p.id]
          return <button type="button" key={p.id} onClick={() => onPick(p)} className="flex w-full items-center gap-2 py-2.5 text-left">
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{p.name}</span>
              <span className="block text-xs text-muted-foreground">
                {[p.shelf_code,advertised.has(p.id)&&'Ad',!p.last_counted_at&&'First count',l && (l.planned+' planned · '+l.issued+' issued'),l?.carried && l.carried+' on van',l?.stillToIssue && l.stillToIssue+' to issue',l?.notLoaded && l.notLoaded+' not loaded'].filter(Boolean).join(' · ')}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        })}
      </div>
      {remaining.length>limit && <button type="button" className="w-full rounded-lg border py-2 text-xs font-medium" onClick={() => setLimit(n => n+12)}>Show more products</button>}
      {!queue.length && <p className="text-xs text-muted-foreground">No matched products in this list. Search above to count any product.</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-medium text-primary underline underline-offset-4">
        <Link href={root+'/opening-stock?date='+refs.day} prefetch={false}>Opening stock</Link>
        <Link href={root+'/opening-stock?date='+previous} prefetch={false}>Past sheets</Link>
        <Link href={root+'/stock-in'} prefetch={false}>Returns</Link>
      </div>
    </section>
  )
}
