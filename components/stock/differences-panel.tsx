'use client'

import { useState, useTransition } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'

type Stats = { total: number; since: string; byProduct: [string, number][]; byVan: [string, number][]; byKind: [string, number][]; byStage: [string, number][]; byWeekday: [string, number][]; byVanProduct: [string, number][] }
type Line = { day: string; stage: string; van: string; product: string; kind: string; diff: number; note: string | null }

const KIND_LABEL: Record<string, string> = { short: 'short', over: 'over', wrong_box: 'wrong box', wrong_product: 'wrong product', damaged: 'damaged', other: 'other' }

/** Exact counts first, the model's reading of them second - the facts never depend on the AI being up. */
export function DifferencesPanel({ initial }: { initial: { stats: Stats; lines: Line[] } }) {
  const [days, setDays] = useState(30)
  const [data, setData] = useState<{ stats: Stats; lines: Line[]; summary?: string }>(initial)
  const [busy, start] = useTransition()
  const [error, setError] = useState('')
  const analyse = () => start(async () => {
    setError('')
    const res = await fetch('/api/stock/discrepancy', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ days }) })
    const json = (await res.json().catch(() => ({}))) as { error?: string; stats?: Stats; lines?: Line[]; summary?: string }
    if (!res.ok || !json.stats) { setError(json.error ?? `Could not analyse (${res.status})`); return }
    setData({ stats: json.stats, lines: json.lines ?? [], summary: json.summary })
  })
  const s = data.stats
  const Top = ({ title, rows }: { title: string; rows: [string, number][] }) => (
    <div className="glass-card rounded-xl p-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      {rows.length === 0 ? <p className="mt-1 text-xs text-muted-foreground">none</p> : (
        <ul className="mt-1 space-y-0.5 text-xs">
          {rows.map(([k, n]) => <li key={k} className="flex justify-between gap-2"><span className="truncate">{KIND_LABEL[k] ?? k}</span><span className={cn('shrink-0 font-semibold tabular-nums', n >= 3 ? 'text-amber-500' : '')}>{n}</span></li>)}
        </ul>
      )}
    </div>
  )
  return (
    <div className="space-y-3">
      <div className="glass-card rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">{s.total} difference{s.total === 1 ? '' : 's'} since {new Date(`${s.since}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</p>
          <p className="text-[11px] text-muted-foreground">Logged on Stock Out and Returns, plus every shortfall found in the returns checks.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-8 rounded-lg border border-border bg-background px-2 text-xs" aria-label="Period">
            {[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>last {d} days</option>)}
          </select>
          <button type="button" disabled={busy} onClick={analyse} className={cn('inline-flex h-8 items-center gap-1.5 rounded-lg bg-violet-600 px-3 text-xs font-semibold text-white', busy && 'opacity-60')}>{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />}Find the pattern</button>
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {data.summary && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/5 p-3">
          <p className="text-[11px] font-medium uppercase tracking-wide text-violet-400">What keeps going wrong</p>
          <div className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{data.summary}</div>
        </div>
      )}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <Top title="By product" rows={s.byProduct} />
        <Top title="By van (contractor)" rows={s.byVan} />
        <Top title="Van · product" rows={s.byVanProduct} />
        <Top title="By kind" rows={s.byKind} />
        <Top title="Morning vs evening" rows={s.byStage.map(([k, n]) => [k === 'issue' ? 'stock out (morning)' : 'returns (evening)', n])} />
        <Top title="By weekday" rows={s.byWeekday} />
      </div>
      <div className="glass-card rounded-xl p-3">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Latest lines</p>
        {data.lines.length === 0 ? <p className="mt-1 text-xs text-muted-foreground">Nothing logged yet. Use "Log a difference" on a van in Stock Out, or the red button in a returns check.</p> : (
          <ul className="mt-1 divide-y divide-border/40 text-xs">
            {data.lines.map((l, i) => (
              <li key={i} className="flex flex-wrap items-center gap-x-2 py-1">
                <span className="text-muted-foreground">{new Date(`${l.day}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                <span className={cn('rounded px-1 py-0.5 text-[10px]', l.stage === 'issue' ? 'bg-sky-500/15 text-sky-500' : 'bg-amber-500/15 text-amber-500')}>{l.stage === 'issue' ? 'stock out' : 'returns'}</span>
                <span className="font-medium">{l.van}</span>
                <span>· {l.product}</span>
                <span className={cn('font-semibold', l.diff < 0 ? 'text-red-500' : l.diff > 0 ? 'text-sky-500' : 'text-muted-foreground')}>{KIND_LABEL[l.kind] ?? l.kind}{l.diff ? ` ${l.diff > 0 ? '+' : ''}${l.diff}` : ''}</span>
                {l.note && <span className="text-muted-foreground">· {l.note}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
