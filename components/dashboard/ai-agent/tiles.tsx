import type { Tiles as TileData, DayPoint } from '@/lib/inbox-ai-agent/metrics'
import { HOLD_LABELS } from '@/lib/inbox-ai-agent/contract'
import { cn } from '@/lib/utils'
import { duration, pct } from './vocabulary'

function Bars({ series, pick, tone, label }: { series: DayPoint[]; pick: (p: DayPoint) => number; tone: string; label: string }) {
  const values = series.map(pick)
  const max = Math.max(1, ...values)
  return (
    <div className="flex h-8 items-end gap-1" role="img" aria-label={`${label}, last 7 days: ${values.join(', ')}`}>
      {series.map((p, i) => {
        const v = values[i]
        const h = v === 0 ? 2 : Math.max(3, Math.round((v / max) * 32))
        const isToday = i === series.length - 1
        return (
          <span
            key={p.day}
            title={`${p.day}: ${v}`}
            className={cn('w-full rounded-sm transition-[height] duration-300', v === 0 ? 'bg-border' : tone, isToday ? 'opacity-100' : 'opacity-60')}
            style={{ height: h }}
          />
        )
      })}
    </div>
  )
}

function Tile({ label, value, hint, tone, children }: { label: string; value: string; hint?: string; tone?: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-border bg-card p-4">
      <div className="min-w-0">
        <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</dt>
        <dd className={cn('mt-1 text-2xl font-semibold tabular-nums tracking-tight text-foreground', tone)}>{value}</dd>
        {hint ? <p className="mt-1 truncate text-xs text-muted-foreground" title={hint}>{hint}</p> : null}
      </div>
      {children}
    </div>
  )
}

function Skeleton() {
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" aria-busy="true" aria-label="Loading">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="h-[124px] animate-pulse rounded-lg border border-border bg-card" />
      ))}
    </dl>
  )
}

export function Tiles({ tiles, live }: { tiles: TileData | null; live: boolean }) {
  if (!tiles) return <Skeleton />
  const t = tiles.today
  const w = tiles.week
  // Until a business is Live, the week is read in Watch terms: what the AI would have handled.
  const watching = !live && w.sent === 0
  const handledLabel = watching ? 'Would handle' : 'Handled alone'
  const handledHint = watching
    ? `${t.watched} of ${t.watched + t.held} turns today · ${w.watched} of ${w.watched + w.held} this week`
    : `${t.sent} of ${t.sent + t.held} turns today · ${w.sent} of ${w.sent + w.held} this week`
  const topHold = w.heldByReason[0]
  const heldHint = w.heldByReason.length
    ? w.heldByReason.map((r) => `${HOLD_LABELS[r.reason]} ${r.count}`).join(' · ')
    : 'nothing held this week'
  const sameAsAi = w.sameAsAi.all

  return (
    <section aria-label="This week at a glance">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Tile label={handledLabel} value={pct(t.handledShare ?? w.handledShare)} hint={handledHint} tone={watching ? 'text-sky-600 dark:text-sky-400' : 'text-emerald-600 dark:text-emerald-400'}>
          <Bars series={tiles.series} pick={(p) => (watching ? p.watched : p.sent)} tone={watching ? 'bg-sky-500' : 'bg-emerald-500'} label={handledLabel} />
        </Tile>
        <Tile label="Held for the team" value={String(t.held)} hint={topHold ? `mostly ${HOLD_LABELS[topHold.reason]} · ${heldHint}` : heldHint} tone="text-amber-600 dark:text-amber-400">
          <Bars series={tiles.series} pick={(p) => p.held} tone="bg-amber-500" label="Held" />
        </Tile>
        <Tile
          label={watching ? 'Agents said the same' : 'Agent stepped in'}
          value={watching ? (sameAsAi.compared ? pct(sameAsAi.same / sameAsAi.compared) : '-') : pct(w.steppedInRate)}
          hint={watching ? `${sameAsAi.same} of ${sameAsAi.compared} answered turns matched the AI` : `${w.steppedInAfterSend} of ${w.sent} AI sends followed by an agent before the customer replied`}
          tone={watching ? undefined : w.steppedInRate !== null && w.steppedInRate > 0.2 ? 'text-amber-600 dark:text-amber-400' : undefined}
        >
          <Bars series={tiles.series} pick={(p) => p.steppedIn} tone="bg-foreground/60" label="Agent stepped in" />
        </Tile>
        <Tile label="Marked wrong" value={String(w.flagged)} hint={w.flagged ? 'this week, each one pauses the AI on that customer' : 'none this week'} tone={w.flagged ? 'text-red-600 dark:text-red-400' : undefined} />
        <Tile
          label="Time to reply"
          value={duration(w.aiResponseSeconds)}
          hint={w.agentResponseSeconds !== null ? `AI median · agents ${duration(w.agentResponseSeconds)} on held turns` : 'median, customer message to AI reply'}
        />
      </dl>
    </section>
  )
}
