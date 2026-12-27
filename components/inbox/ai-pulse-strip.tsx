'use client'
import Link from 'next/link'
import useSWR from 'swr'
import { ArrowUpRight, Bot, Eye, Hand, MessageCircle, MessageSquare, Phone, Power, Send, Timer } from 'lucide-react'
import type { ConsoleData } from '@/lib/inbox-ai-agent/console-data'
import { HOLD_LABELS, type AgentConfig, type BusinessCode } from '@/lib/inbox-ai-agent/contract'

const BUSINESS_NAME: Record<BusinessCode, string> = { MBM: 'Made By Moris', DBM: 'Destockage' }

async function fetcher(url: string): Promise<ConsoleData | null> {
  const res = await fetch(url)
  // Marketing agents may read the desk but not the agent console: the strip simply stays away.
  if (res.status === 401 || res.status === 403) return null
  if (!res.ok) throw new Error(`AI agent data ${res.status}`)
  return res.json()
}

function seconds(value: number | null) {
  if (value === null) return '–'
  if (value < 90) return `${Math.round(value)} s`
  if (value < 5400) return `${Math.round(value / 60)} min`
  return `${(value / 3600).toFixed(1)} h`
}

function ModeChip({ config }: { config: AgentConfig }) {
  const live = config.mode === 'live'
  const watch = config.mode === 'watch'
  const Icon = live ? Bot : watch ? Eye : Power
  const tone = live
    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
    : watch
      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
      : 'border-border bg-muted/40 text-muted-foreground'
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide ${tone}`}>
      {live && <span className="relative flex h-1.5 w-1.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" /><span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" /></span>}
      <Icon className="h-3 w-3" aria-hidden="true" />
      {live ? 'Live' : watch ? 'Watching' : 'Off'}
    </span>
  )
}

function Channels({ config }: { config: AgentConfig }) {
  const items: { key: keyof AgentConfig['channels']; label: string; Icon: typeof MessageSquare }[] = [
    { key: 'messenger', label: 'Messenger', Icon: MessageSquare },
    { key: 'whatsapp', label: 'WhatsApp', Icon: Phone },
    { key: 'comment', label: 'Comments', Icon: MessageCircle },
  ]
  return (
    <ul className="flex items-center gap-1" aria-label="Channels the AI answers on">
      {items.map(({ key, label, Icon }) => (
        <li key={key} title={`${label}: ${config.channels[key] ? 'AI answers' : 'team only'}`} className={`inline-flex h-6 w-6 items-center justify-center rounded-md border ${config.channels[key] ? 'border-sky-500/40 bg-sky-500/10 text-sky-300' : 'border-border/60 text-muted-foreground/50'}`}>
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only">{label} {config.channels[key] ? 'on' : 'off'}</span>
        </li>
      ))}
    </ul>
  )
}

function Stat({ icon: Icon, value, label, hint, tone = 'text-foreground' }: { icon: typeof Send; value: string; label: string; hint?: string; tone?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5" title={hint}>
      <span className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background/60 text-muted-foreground sm:inline-flex"><Icon className="h-4 w-4" aria-hidden="true" /></span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className={`truncate whitespace-nowrap text-xs font-semibold tabular-nums sm:text-sm ${tone}`}>{value}</span>
        <span className="truncate text-[11px] text-muted-foreground">{label}</span>
      </span>
    </div>
  )
}

/**
 * How the AI agent is handling the desk right now: mode per business, what it
 * sent today, how often it held a reply today, and how fast it answers
 * next to the team. Read-only; the switches live on the AI Agent console.
 */
export function AiPulseStrip() {
  const { data, error, isLoading } = useSWR('/api/inbox/ai-agent', fetcher, { refreshInterval: 60_000, revalidateOnFocus: true })
  if (data === null || error) return null
  if (isLoading || !data) {
    return <div className="mx-3 mb-2 h-[72px] animate-pulse rounded-2xl border border-border/60 bg-card/40 md:mx-6" aria-hidden="true" />
  }
  const { configs, tiles } = data
  const today = tiles.today
  const businesses = (['MBM', 'DBM'] as BusinessCode[]).filter((b) => configs[b])
  const anyLive = businesses.some((b) => configs[b].mode === 'live')
  const anyWatch = businesses.some((b) => configs[b].mode === 'watch')
  const topHold = [...today.heldByReason].sort((a, b) => b.count - a.count)[0]
  const handled = today.handledShare === null ? '–' : `${Math.round(today.handledShare * 100)}%`
  const ordersOn = businesses.filter((b) => configs[b].orders && configs[b].mode === 'live')

  return (
    <section aria-label="AI agent pulse" className="mx-3 mb-2 overflow-hidden rounded-2xl border border-border/70 bg-gradient-to-r from-card via-card to-sky-950/20 md:mx-6">
      {/* Phone: two short lines (pages + four figures) so the leads list keeps the screen. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 px-3 py-2.5 sm:gap-y-3 sm:px-4 sm:py-3">
        <div className="flex items-center gap-2 sm:flex-wrap sm:gap-3">
          {businesses.map((b) => (
            <div key={b} className="flex items-center gap-2 rounded-xl border border-border/60 bg-background/50 px-2 py-1 sm:px-2.5 sm:py-1.5">
              <span className="text-xs font-semibold" title={BUSINESS_NAME[b]}>{b}</span>
              <ModeChip config={configs[b]} />
              <span className="hidden sm:contents"><Channels config={configs[b]} /></span>
            </div>
          ))}
        </div>

        <div className="hidden h-8 w-px bg-border/70 lg:block" aria-hidden="true" />

        <div className="grid w-full grid-cols-4 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-2">
          <Stat icon={anyLive ? Send : Eye} value={String(anyLive ? today.sent : today.watched)} label={anyLive ? 'replies sent today' : anyWatch ? 'replies drafted today (watching)' : 'agent off today'} hint="Counted from the AI agent ledger since midnight Mauritius" />
          <Stat icon={Hand} value={String(today.held)} label="holds today · includes later replies" hint={topHold ? 'Counts each AI hold, including repeat holds and messages answered later. Most common reason today — ' + HOLD_LABELS[topHold.reason] : 'AI hold decisions since midnight in Mauritius'} tone={today.held ? 'text-amber-300' : 'text-foreground'} />
          <Stat icon={Bot} value={handled} label="handled without the team" hint="Sent ÷ (sent + held) today" />
          <Stat icon={Timer} value={`${seconds(today.aiResponseSeconds)} · ${seconds(today.agentResponseSeconds)}`} label="median reply: AI · team" hint="From the customer's message to the first reply" />
          {today.flagged > 0 && <Stat icon={Hand} value={String(today.flagged)} label="flagged by the team" tone="text-rose-300" />}
        </div>

        <div className="ml-auto hidden items-center gap-3 text-[11px] text-muted-foreground sm:flex">
          <span className="hidden sm:inline">{ordersOn.length ? `Books orders itself on ${ordersOn.join(' & ')}` : 'Orders stay with the team'}</span>
          <Link href="/dashboard/ai-agent" prefetch={false} className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-1 font-medium text-foreground hover:bg-accent">
            Agent console <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  )
}
