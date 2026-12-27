'use client'

import { useState } from 'react'
import { Eye, Flag, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ConsoleFilters } from '@/lib/inbox-ai-agent/console-data'
import { AGENT_CHANNELS, AI_AGENT_BUSINESSES, type ActionRow, type AgentConfig, type BusinessCode, type Decision } from '@/lib/inbox-ai-agent/contract'
import { cn } from '@/lib/utils'
import { FeedItem } from './feed-item'
import { CHANNEL_LABELS, DECISION_LABELS, DECISION_TONE } from './vocabulary'

const DECISION_FILTERS: Decision[] = ['sent', 'watched', 'held', 'failed']

function Chip({ active, onClick, children, className }: { active: boolean; onClick: () => void; children: React.ReactNode; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors',
        active ? 'border-foreground/60 bg-foreground text-background' : 'border-border bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground',
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Feed({ rows, total, filters, now, loading, configs, onFilters, onFlag, onResume, onStartWatching }: {
  rows: ActionRow[]
  total: number
  filters: ConsoleFilters
  now: number
  loading: boolean
  configs: Record<BusinessCode, AgentConfig> | null
  onFilters: (next: ConsoleFilters) => void
  onFlag: (row: ActionRow, note: string | null) => Promise<void>
  onResume: (threadKey: string) => Promise<void>
  onStartWatching?: (business: BusinessCode) => Promise<void>
}) {
  const [startingWatch, setStartingWatch] = useState(false)
  const anyOn = configs ? Object.values(configs).some((c) => c.mode !== 'off') : false
  const toggle = <K extends 'decision' | 'business' | 'channel'>(key: K, value: ConsoleFilters[K]) =>
    onFilters({ ...filters, [key]: filters[key] === value ? null : value })

  return (
    <section aria-label="Decisions" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by decision">
          {DECISION_FILTERS.map((d) => (
            <Chip key={d} active={filters.decision === d} onClick={() => toggle('decision', d)}>
              <span className={cn('h-1.5 w-1.5 rounded-full', DECISION_TONE[d].dot)} aria-hidden="true" />
              {DECISION_LABELS[d]}
            </Chip>
          ))}
          <Chip active={filters.flagged} onClick={() => onFilters({ ...filters, flagged: !filters.flagged })}>
            <Flag className="h-3 w-3" aria-hidden="true" />
            Wrong
          </Chip>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by business">
          {AI_AGENT_BUSINESSES.map((b) => (
            <Chip key={b.code} active={filters.business === b.code} onClick={() => toggle('business', b.code)}>{b.code}</Chip>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by channel">
          {AGENT_CHANNELS.map((c) => (
            <Chip key={c} active={filters.channel === c} onClick={() => toggle('channel', c)}>{CHANNEL_LABELS[c]}</Chip>
          ))}
        </div>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">
          {loading ? 'Loading' : total > rows.length ? `${rows.length} of ${total} · 7 days` : `${total} · 7 days`}
        </span>
      </div>

      {filters.decision === 'held' && (
        <p className="text-xs text-muted-foreground">
          This history includes repeat holds and messages answered later. See Customer replies in Lead Desk for customers still waiting.
        </p>
      )}

      {loading ? (
        <ul className="space-y-3" aria-busy="true">
          {Array.from({ length: 4 }).map((_, i) => <li key={i} className="h-40 animate-pulse rounded-lg border border-border bg-card" />)}
        </ul>
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card/50 px-6 py-14 text-center">
          <p className="text-sm font-medium text-foreground">
            {filters.decision || filters.business || filters.channel || filters.flagged ? 'Nothing matches these filters.' : anyOn ? 'Waiting for the next customer message.' : 'The AI Agent is off.'}
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground text-pretty">
            {anyOn
              ? 'Every turn it looks at appears here within a minute: what the customer wrote, what it answered or would have answered, and why it held back.'
              : 'Watch decides every turn and records what it would have sent - without sending anything. Live is a separate switch on the right.'}
          </p>
          {!anyOn && !filters.decision && !filters.business && !filters.channel && !filters.flagged && onStartWatching ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-4"
              disabled={startingWatch}
              onClick={() => {
                setStartingWatch(true)
                void onStartWatching('MBM').finally(() => setStartingWatch(false))
              }}
            >
              {startingWatch ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
              Start watching MBM
            </Button>
          ) : null}
        </div>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => <FeedItem key={row.id} row={row} now={now} onFlag={onFlag} onResume={onResume} />)}
        </ul>
      )}
    </section>
  )
}
