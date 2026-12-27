'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import useSWR from 'swr'
import { usePathname, useRouter } from 'next/navigation'
import type { ConsoleData, ConsoleFilters } from '@/lib/inbox-ai-agent/console-data'
import type { ActionRow, AgentConfig, BusinessCode, ConfigPatch } from '@/lib/inbox-ai-agent/contract'
import { filtersToQuery } from './links'
import { StatusHeader } from './status-header'
import { Tiles } from './tiles'
import { Feed } from './feed'
import { Controls } from './controls'
import { AutopilotLauncher } from '@/components/inbox/autopilot-launcher'
import { ReplyPromptLauncher } from '@/components/inbox/reply-prompt-launcher'

const REFRESH_MS = 15_000

async function fetcher(url: string): Promise<ConsoleData> {
  const res = await fetch(url, { cache: 'no-store' })
  const json = await res.json().catch(() => null)
  if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`)
  return json as ConsoleData
}

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch('/api/inbox/ai-agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok) throw new Error(typeof json?.error === 'string' ? json.error : `HTTP ${res.status}`)
  return json ?? {}
}

export function AiAgentConsole({ initial, initialFilters }: { initial: ConsoleData | null; initialFilters: ConsoleFilters }) {
  const router = useRouter()
  const pathname = usePathname()
  const [filters, setFilters] = useState<ConsoleFilters>(initialFilters)
  const [notice, setNotice] = useState<string | null>(null)
  // Seeded from the server's clock so the first client render matches the HTML; the tick below takes over.
  const [now, setNow] = useState(() => (initial ? Date.parse(initial.serverNow) : Date.now()))

  const key = `/api/inbox/ai-agent${filtersToQuery(filters)}`
  const { data, error, mutate, isValidating } = useSWR<ConsoleData>(key, fetcher, {
    fallbackData: initial ?? undefined,
    refreshInterval: REFRESH_MS,
    revalidateOnFocus: true,
    keepPreviousData: true,
  })

  // One clock for every "x ago" on the page, ticking once a second.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  const updateFilters = useCallback((next: ConsoleFilters) => {
    setFilters(next)
    router.replace(`${pathname}${filtersToQuery(next, true)}`, { scroll: false })
  }, [pathname, router])

  const flash = useCallback((message: string) => {
    setNotice(message)
    window.setTimeout(() => setNotice((current) => (current === message ? null : current)), 4000)
  }, [])

  const saveConfig = useCallback(async (business: BusinessCode, patch: ConfigPatch) => {
    const current = data
    if (current) {
      const optimistic: ConsoleData = { ...current, configs: { ...current.configs, [business]: { ...current.configs[business], ...patch } as AgentConfig } }
      await mutate(optimistic, { revalidate: false })
    }
    try {
      await post({ action: 'config', business, patch })
      await mutate()
    } catch (e) {
      await mutate()
      flash(e instanceof Error ? e.message : 'Could not save')
    }
  }, [data, mutate, flash])

  const kill = useCallback(async () => {
    try {
      await post({ action: 'kill' })
      await mutate()
      flash('Every business is Off. Nothing more goes out until you switch it back on.')
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not stop')
    }
  }, [mutate, flash])

  const runNow = useCallback(async () => {
    try {
      flash('Running a pass...')
      const res = await post({ action: 'run' })
      await mutate()
      const summary = res.summary as { businesses?: Record<string, { sent: number; watched: number; held: number }> } | undefined
      const totals = Object.values(summary?.businesses ?? {}).reduce((acc, b) => ({ sent: acc.sent + b.sent, watched: acc.watched + b.watched, held: acc.held + b.held }), { sent: 0, watched: 0, held: 0 })
      flash(`Pass done: ${totals.sent} sent, ${totals.watched} would send, ${totals.held} held.`)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Pass failed')
    }
  }, [mutate, flash])

  // After a gate fix: release the sales-offer holds of the last 24h for one
  // re-run, then run a pass so the waiting customers start getting answered.
  const retryHeld = useCallback(async () => {
    try {
      flash('Releasing held turns of the last 24 h...')
      const res = await post({ action: 'retry_held', hours: 24 })
      const released = Number(res.released ?? 0)
      if (!released) { flash('No held turns from the last 24 h to re-run.'); return }
      flash(`${released} held ${released === 1 ? 'turn' : 'turns'} released - the next passes take them 30 at a time, newest first. Running one now...`)
      await runNow()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not release the holds')
    }
  }, [flash, runNow])

  const flag = useCallback(async (row: ActionRow, note: string | null) => {
    try {
      await post({ action: row.flaggedAt ? 'unflag' : 'flag', id: row.id, note })
      await mutate()
      if (!row.flaggedAt) flash(`Marked wrong. The AI leaves ${row.customerName ?? 'this customer'} to the team from now on.`)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not flag')
    }
  }, [mutate, flash])

  const resume = useCallback(async (threadKey: string) => {
    try {
      await post({ action: 'resume', threadKey })
      await mutate()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not resume')
    }
  }, [mutate, flash])

  const configs = useMemo(() => data?.configs ?? null, [data])

  return (
    <div className="space-y-6">
      <StatusHeader data={data ?? null} now={now} refreshing={isValidating} onKill={kill} onRun={runNow} onRetryHeld={retryHeld} />

      {error && !data ? (
        <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300">
          The AI Agent data could not be loaded: {error.message}
        </div>
      ) : null}

      {notice ? (
        <div role="status" aria-live="polite" className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm text-foreground shadow-sm">{notice}</div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-3">
        <p className="mr-auto text-sm font-medium">Lead Desk settings</p>
        <ReplyPromptLauncher />
        <AutopilotLauncher />
      </div>
      <Tiles tiles={data?.tiles ?? null} live={configs ? Object.values(configs).some((c) => c.mode === 'live') : false} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Feed
          rows={data?.actions ?? []}
          total={data?.total ?? 0}
          filters={filters}
          now={now}
          loading={!data}
          configs={configs}
          onFilters={updateFilters}
          onFlag={flag}
          onResume={resume}
          onStartWatching={(business) => saveConfig(business, { mode: 'watch' })}
        />
        <Controls
          configs={configs}
          controls={data?.controls ?? []}
          now={now}
          onSave={saveConfig}
          onResume={resume}
        />
      </div>
    </div>
  )
}
