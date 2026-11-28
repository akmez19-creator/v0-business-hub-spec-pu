import Link from 'next/link'
import { ORIGIN_LABELS, REPLY_ORIGINS, type ReplyOrigin } from '@/lib/inbox/reply-audit'

export const PERIODS = [1, 3, 7, 14] as const
export const AUDIT_STATES = ['open', 'solved'] as const
/** open = a person stepped in and nobody has marked it solved; solved = marked solved; null = every send that is not solved. */
export type ReplyAuditState = (typeof AUDIT_STATES)[number]
export type ReplyAuditQuery = { days: number; agent: string | null; origin: ReplyOrigin | null; state: ReplyAuditState | null }

export function auditHref(base: ReplyAuditQuery, patch: Partial<ReplyAuditQuery>): string {
  const q = { ...base, ...patch }
  const params = new URLSearchParams()
  if (q.days !== 3) params.set('days', String(q.days))
  if (q.agent) params.set('agent', q.agent)
  if (q.origin) params.set('origin', q.origin)
  if (q.state) params.set('state', q.state)
  const s = params.toString()
  return '/dashboard/reply-audit' + (s ? `?${s}` : '')
}

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground hover:text-foreground'}`}
    >
      {children}
    </Link>
  )
}

export function ReplyAuditFilters({
  query,
  agents,
  counts,
  states,
}: {
  query: ReplyAuditQuery
  agents: { id: string; name: string }[]
  counts: Record<ReplyOrigin, number> & { all: number }
  /** Sends where a person stepped in, split by whether the owner has dealt with them. */
  states: { open: number; solved: number }
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs text-muted-foreground">Period</span>
        {PERIODS.map((d) => (
          <Chip key={d} href={auditHref(query, { days: d })} active={query.days === d}>{d === 1 ? 'Last 24h' : `${d} days`}</Chip>
        ))}
        <span className="ml-3 mr-1 text-xs text-muted-foreground">Status</span>
        <Chip href={auditHref(query, { state: null })} active={!query.state}>All sends</Chip>
        <Chip href={auditHref(query, { state: 'open' })} active={query.state === 'open'}>Still open ({states.open})</Chip>
        <Chip href={auditHref(query, { state: 'solved' })} active={query.state === 'solved'}>Solved ({states.solved})</Chip>
        {states.solved > 0 && query.state !== 'solved' ? <span className="text-xs text-muted-foreground">solved sends are hidden here</span> : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs text-muted-foreground">Reply</span>
        <Chip href={auditHref(query, { origin: null })} active={!query.origin}>All ({counts.all})</Chip>
        {REPLY_ORIGINS.map((o) => (
          <Chip key={o} href={auditHref(query, { origin: o })} active={query.origin === o}>{ORIGIN_LABELS[o]} ({counts[o]})</Chip>
        ))}
      </div>
      {agents.length > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-muted-foreground">Agent</span>
          <Chip href={auditHref(query, { agent: null })} active={!query.agent}>All</Chip>
          {agents.map((a) => (
            <Chip key={a.id} href={auditHref(query, { agent: a.id })} active={query.agent === a.id}>{a.name}</Chip>
          ))}
        </div>
      ) : null}
    </div>
  )
}
