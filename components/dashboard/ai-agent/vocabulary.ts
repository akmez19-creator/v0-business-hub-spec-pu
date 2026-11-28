import type { AgentChannel, AgentMode, Decision, RunSummary, SkipReason } from '@/lib/inbox-ai-agent/contract'

/** Why a pass left a message for the next one - never a verdict, so no row. */
export const SKIP_LABELS: Record<SkipReason, string> = {
  agent_present: 'an agent had it open',
  hands_off: 'an agent replied minutes ago',
  cap_reached: 'hourly or daily draft cap reached (each draft is one paid model call)',
  claimed: 'another pass had it',
  ad_pending: 'ad product still loading',
  context_changed: 'customer wrote again mid-draft',
  escalated: 'starred by an agent',
  no_inbound: 'no customer message to answer',
  provider_down: 'held during the AI outage, retried once the main AI answers again',
  meta_paused: 'Meta is limiting the app - answered as soon as it lifts',
}

/** "3 looked at · 2 left for later: an agent replied minutes ago 2" for the header. */
export function describePass(summary: RunSummary | null): string | null {
  if (!summary) return null
  let candidates = 0
  const skipped = new Map<SkipReason, number>()
  for (const b of Object.values(summary.businesses)) {
    if (!b) continue
    candidates += b.candidates
    for (const [reason, n] of Object.entries(b.skipped) as [SkipReason, number][]) skipped.set(reason, (skipped.get(reason) ?? 0) + n)
  }
  const left = [...skipped.values()].reduce((a, b) => a + b, 0)
  if (!candidates) return 'nothing waiting'
  const parts = [`${candidates} waiting`]
  if (left) parts.push(`${left} left for later: ${[...skipped.entries()].map(([r, n]) => `${SKIP_LABELS[r]}${n > 1 ? ` ${n}` : ''}`).join(', ')}`)
  return parts.join(' · ')
}

export const MODE_LABELS: Record<AgentMode, string> = { off: 'Off', watch: 'Watch', live: 'Live' }

export const MODE_HELP: Record<AgentMode, string> = {
  off: 'The AI does nothing on this business.',
  watch: 'The AI decides every turn and records what it would have sent. Nothing reaches a customer.',
  live: 'The AI sends its replies to customers by itself and holds the rest for the team.',
}

export const DECISION_LABELS: Record<Decision, string> = { pending: 'Deciding', sent: 'Sent', held: 'Held', watched: 'Would send', failed: 'Failed' }

/** Dot, text and surface per decision - emerald sent, amber held, sky watched, red failed. */
export const DECISION_TONE: Record<Decision, { dot: string; text: string; chip: string }> = {
  sent: { dot: 'bg-emerald-500', text: 'text-emerald-600 dark:text-emerald-400', chip: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
  held: { dot: 'bg-amber-500', text: 'text-amber-600 dark:text-amber-400', chip: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  watched: { dot: 'bg-sky-500', text: 'text-sky-600 dark:text-sky-400', chip: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300' },
  failed: { dot: 'bg-red-500', text: 'text-red-600 dark:text-red-400', chip: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300' },
  pending: { dot: 'bg-muted-foreground', text: 'text-muted-foreground', chip: 'border-border bg-muted text-muted-foreground' },
}

export const MODE_TONE: Record<AgentMode, string> = {
  off: 'border-border bg-muted/60 text-muted-foreground',
  watch: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  live: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
}

export const CHANNEL_LABELS: Record<AgentChannel, string> = { messenger: 'Messenger', whatsapp: 'WhatsApp', comment: 'Comments' }
export const CHANNEL_SHORT: Record<AgentChannel, string> = { messenger: 'M', whatsapp: 'W', comment: 'C' }

export function timeAgo(iso: string | null, now: number): string {
  if (!iso) return '-'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '-'
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 5) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

export function duration(seconds: number | null): string {
  if (seconds === null) return '-'
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  if (m < 60) return `${m}m ${seconds % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export function pct(value: number | null): string {
  return value === null ? '-' : `${Math.round(value * 100)}%`
}

export function rupees(amount: number): string {
  return `Rs ${new Intl.NumberFormat('en-MU', { maximumFractionDigits: 0 }).format(amount)}`
}

export function clockTime(iso: string | null): string {
  if (!iso) return ''
  const t = new Date(iso)
  if (!Number.isFinite(t.getTime())) return ''
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Indian/Mauritius', hour: '2-digit', minute: '2-digit' }).format(t)
}

export function initials(name: string | null): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
}
