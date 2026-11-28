'use client'

import { useMemo, useState, useTransition } from 'react'
import { Clock, Wand2, Save, Loader2, Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { IDEAL_DAY_ORDERS, START_TIMES, STANDARD_SLOTS, autoSplit, windowLabel } from '@/lib/time-windows'
import { saveLocalityWindows } from '@/lib/time-window-actions'

export type RouteWindows = {
  routeId: string
  name: string
  stops: { localityId: string; name: string; code: string | null; orders: number; start: string | null }[]
}

const NONE = 'none'
const SLOT_STYLE: Record<string, string> = {
  '09:00': 'bg-sky-500/15 text-sky-400 border-sky-500/30',
  '12:00': 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  '15:00': 'bg-violet-500/15 text-violet-400 border-violet-500/30',
}

export function TimeWindowsContent({ routes }: { routes: RouteWindows[] }) {
  const [starts, setStarts] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(routes.flatMap((r) => r.stops.map((s) => [s.localityId, s.start]))),
  )
  const saved = useMemo(() => Object.fromEntries(routes.flatMap((r) => r.stops.map((s) => [s.localityId, s.start]))), [routes])
  const [savedNow, setSavedNow] = useState<Record<string, string | null>>(saved)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  const dirtyIds = Object.keys(starts).filter((id) => (starts[id] ?? null) !== (savedNow[id] ?? null))
  const slotTotals = useMemo(() => {
    const totals = new Map<string, number>()
    let unset = 0
    for (const r of routes) for (const s of r.stops) {
      const start = starts[s.localityId]
      if (start) totals.set(start, (totals.get(start) ?? 0) + s.orders)
      else unset += s.orders
    }
    return { totals, unset }
  }, [routes, starts])

  const splitRoute = (r: RouteWindows) => setStarts((prev) => ({ ...prev, ...autoSplit(r.stops) }))
  const splitAll = () => setStarts((prev) => routes.reduce((acc, r) => ({ ...acc, ...autoSplit(r.stops) }), { ...prev }))

  const save = () => {
    setMessage(null)
    startTransition(async () => {
      const res = await saveLocalityWindows(dirtyIds.map((id) => ({ localityId: id, start: starts[id] ?? null })))
      if ('error' in res && res.error) { setMessage({ ok: false, text: res.error }); return }
      setSavedNow({ ...starts })
      setMessage({ ok: true, text: `Saved ${dirtyIds.length} localit${dirtyIds.length === 1 ? 'y' : 'ies'}.` })
    })
  }

  return (
    <div className="px-3 pt-3 pb-28 space-y-3">
      <header className="glass-card rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="flex items-center gap-2 text-lg font-semibold"><Clock className="h-5 w-5 text-primary" aria-hidden="true" />Delivery time windows</h1>
            <p className="text-sm text-muted-foreground text-pretty max-w-2xl">
              Each locality gets a 3-hour window in the rider&apos;s run order. Agents read it on the confirmation call.
              Order counts are a typical share of an ideal {IDEAL_DAY_ORDERS}-order day.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={splitAll} disabled={pending}><Wand2 className="mr-1.5 h-4 w-4" aria-hidden="true" />Auto-split all routes</Button>
            <Button size="sm" onClick={save} disabled={pending || dirtyIds.length === 0}>
              {pending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="mr-1.5 h-4 w-4" aria-hidden="true" />}
              Save{dirtyIds.length ? ` (${dirtyIds.length})` : ''}
            </Button>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {STANDARD_SLOTS.map((slot) => (
            <div key={slot} className={cn('rounded-lg border px-3 py-2', SLOT_STYLE[slot])}>
              <dt className="text-xs">{windowLabel(slot)}</dt>
              <dd className="text-lg font-semibold tabular-nums">{Math.round(slotTotals.totals.get(slot) ?? 0)}<span className="text-xs font-normal"> orders</span></dd>
            </div>
          ))}
          <div className="rounded-lg border border-border px-3 py-2">
            <dt className="text-xs text-muted-foreground">No window yet</dt>
            <dd className="text-lg font-semibold tabular-nums">{Math.round(slotTotals.unset)}<span className="text-xs font-normal text-muted-foreground"> orders</span></dd>
          </div>
        </dl>
        {message && <p role="status" className={cn('text-sm', message.ok ? 'text-emerald-500' : 'text-destructive')}>{message.ok && <Check className="mr-1 inline h-4 w-4" aria-hidden="true" />}{message.text}</p>}
      </header>

      {routes.map((r) => {
        const total = r.stops.reduce((n, s) => n + s.orders, 0)
        return (
          <section key={r.routeId} className="glass-card rounded-xl p-3 space-y-2" aria-labelledby={`route-${r.routeId}`}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 id={`route-${r.routeId}`} className="font-semibold">{r.name}</h2>
                <p className="text-xs text-muted-foreground">{r.stops.length} localities · about {Math.round(total)} orders on a {IDEAL_DAY_ORDERS}-order day</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => splitRoute(r)} disabled={pending}><Wand2 className="mr-1.5 h-4 w-4" aria-hidden="true" />Auto-split</Button>
            </div>
            <ul className="divide-y divide-border">
              {r.stops.map((s, i) => {
                const start = starts[s.localityId] ?? null
                return (
                  <li key={s.localityId} className="flex items-center gap-3 py-1.5">
                    <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">{s.name}</p>
                      <p className="text-[11px] text-muted-foreground">{s.code ?? 'no stop code'} · ~{s.orders} orders</p>
                    </div>
                    <Select value={start ?? NONE} onValueChange={(v) => setStarts((prev) => ({ ...prev, [s.localityId]: v === NONE ? null : v }))}>
                      <SelectTrigger className={cn('h-8 w-[150px] text-xs', start && SLOT_STYLE[start])} aria-label={`Time window for ${s.name}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>No window</SelectItem>
                        {START_TIMES.map((t) => <SelectItem key={t} value={t}>{windowLabel(t)}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
