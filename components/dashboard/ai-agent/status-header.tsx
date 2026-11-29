'use client'

import { useState } from 'react'
import { Loader2, OctagonX, Play, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import type { ConsoleData } from '@/lib/inbox-ai-agent/console-data'
import { cn } from '@/lib/utils'
import { describePass, MODE_LABELS, MODE_TONE, timeAgo } from './vocabulary'

export function StatusHeader({ data, now, refreshing, onKill, onRun, onRetryHeld }: {
  data: ConsoleData | null
  now: number
  refreshing: boolean
  onKill: () => Promise<void>
  onRun: () => Promise<void>
  /** Release the last 24 h of sales-offer holds for one re-run through the gate. */
  onRetryHeld: () => Promise<void>
}) {
  const [running, setRunning] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const lastRun = data?.runs[0] ?? null
  const anyOn = data ? Object.values(data.configs).some((c) => c.mode !== 'off') : false
  const anyLive = data ? Object.values(data.configs).some((c) => c.mode === 'live') : false
  const killed = data ? Object.values(data.configs).find((c) => c.killedAt)?.killedAt ?? null : null
  const passDetail = describePass(lastRun?.summary ?? null)

  const run = async () => {
    setRunning(true)
    try { await onRun() } finally { setRunning(false) }
  }

  return (
    <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-2xl font-bold tracking-tight text-foreground">AI Agent</h2>
          <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
            {anyLive ? <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" /> : null}
            <span className={cn('relative inline-flex h-2.5 w-2.5 rounded-full', anyLive ? 'bg-emerald-500' : anyOn ? 'bg-sky-500' : 'bg-muted-foreground/40')} />
          </span>
          <span className="sr-only">{anyLive ? 'Live' : anyOn ? 'Watching' : 'Off'}</span>
        </div>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground text-pretty">
          The same drafts, facts and Quick Order your agents see, sent under its own account when every check passes - and left to the team, with the reason, when one does not.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          {AI_AGENT_BUSINESSES.map((b) => {
            const config = data?.configs[b.code]
            const mode = config?.mode ?? 'off'
            return (
              <span key={b.code} className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium', MODE_TONE[mode])}>
                <span className="font-semibold">{b.code}</span>
                <span aria-hidden="true" className="opacity-50">·</span>
                <span>{MODE_LABELS[mode]}</span>
                {config && mode !== 'off' && !config.orders ? <span className="opacity-70">· replies only</span> : null}
              </span>
            )
          })}
          <span className="inline text-muted-foreground">
            {refreshing ? <Loader2 className="mr-1.5 inline-block h-3 w-3 animate-spin align-[-1px]" aria-hidden="true" /> : null}
            {lastRun ? (
              <>
                Last pass {timeAgo(lastRun.startedAt, now)}
                {lastRun.summary ? <span className="tabular-nums"> · {Math.round(lastRun.summary.durationMs / 1000)}s</span> : lastRun.finishedAt ? null : <span> · running</span>}
                {passDetail ? <span> · {passDetail}</span> : null}
                {lastRun.error ? <span className="text-red-600 dark:text-red-400"> · {lastRun.error}</span> : null}
              </>
            ) : 'No pass yet'}
            {killed && !anyOn ? <span className="text-red-600 dark:text-red-400"> · stopped {timeAgo(killed, now)}</span> : null}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Button
          variant="outline" size="sm"
          onClick={async () => { setRetrying(true); try { await onRetryHeld() } finally { setRetrying(false) } }}
          disabled={retrying || running || !anyOn}
          title={anyOn ? 'Give the holds of the last 24 h (product, locality, offer, repeated reply) one re-run through the gate - for after a fix. Photos and complaints stay with the team.' : 'Switch a business to Watch or Live first'}
        >
          {retrying ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-4 w-4" aria-hidden="true" />}
          Re-run held
        </Button>
        <Button variant="outline" size="sm" onClick={run} disabled={running || !anyOn} title={anyOn ? 'Run one pass now instead of waiting for the next minute' : 'Switch a business to Watch or Live first'}>
          {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
          Run a pass
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="destructive" size="sm" disabled={!anyOn}>
              <OctagonX className="h-4 w-4" aria-hidden="true" />
              Stop everything
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Stop the AI Agent on every business?</AlertDialogTitle>
              <AlertDialogDescription>
                Both businesses go to Off at once. Replies already sent stay sent; nothing more goes out until you switch a business back to Watch or Live.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep running</AlertDialogCancel>
              <AlertDialogAction onClick={() => void onKill()} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Stop everything</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </header>
  )
}
