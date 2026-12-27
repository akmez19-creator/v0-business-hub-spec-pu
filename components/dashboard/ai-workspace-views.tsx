import 'server-only'
import { redirect } from 'next/navigation'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { filtersToQuery } from './ai-agent/links'
import { createClient } from '@/lib/supabase/server'
import { loadConsoleData, parseConsoleFilters } from '@/lib/inbox-ai-agent/console-data'
import { AiAgentConsole } from '@/components/dashboard/ai-agent/console'
import { loadReplyAudits } from '@/lib/inbox/reply-audit-store'
import { REPLY_ORIGINS, type ReplyOrigin } from '@/lib/inbox/reply-audit'
import { loadLatestAdvice, resolvePlanSends } from '@/lib/inbox/reply-review-store'
import { applyShippedFixes, type AppliedFix } from '@/lib/inbox/reply-audit-fixes'
import { isOpenIntervention } from '@/lib/inbox/reply-review'
import { ReplyAuditSummary } from '@/components/dashboard/reply-audit/summary'
import { AUDIT_STATES, PERIODS, auditHref, ReplyAuditFilters, type ReplyAuditQuery, type ReplyAuditState } from '@/components/dashboard/reply-audit/filters'
import { ReplyAuditList } from '@/components/dashboard/reply-audit/audit-list'
import { AiReviewPanel } from '@/components/dashboard/reply-audit/ai-review-panel'

const LIST_LIMIT = 200

type Params = Record<string, string | string[] | undefined>
type ViewProps = { params: Params }

function agentFilters(params: Params) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (typeof value === 'string') query.set(key, value)
  return parseConsoleFilters(query)
}

function auditFilters(params: Params): ReplyAuditQuery {
  const daysParam = Number(typeof params.days === 'string' ? params.days : '')
  return {
    days: (PERIODS as readonly number[]).includes(daysParam) ? daysParam : 3,
    agent: typeof params.agent === 'string' && params.agent ? params.agent : null,
    origin: typeof params.origin === 'string' && REPLY_ORIGINS.includes(params.origin as ReplyOrigin) ? (params.origin as ReplyOrigin) : null,
    state: typeof params.state === 'string' && AUDIT_STATES.includes(params.state as ReplyAuditState) ? (params.state as ReplyAuditState) : null,
  }
}

// The old bookmarks are redirects only. Never forward the raw query or
// let it select a different view.
export async function redirectAiWorkspace(view: 'agent' | 'audit', params: Params) {
  if (await phoneContext()) redirect('/dashboard')
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (!user?.id || error) redirect('/auth/login')
  if (user.app_metadata?.support_view) redirect('/dashboard')
  const { data: profile, error: profileError } = await supabase.from('profiles').select('role,approved').eq('id', user.id).single()
  if (profileError || profile?.approved !== true || profile.role !== 'admin') redirect('/dashboard')

  redirect(view === 'agent'
    ? '/dashboard/mega-ai' + filtersToQuery(agentFilters(params), true)
    : auditHref(auditFilters(params), {}))
}

// Both views are rendered only after the workspace's own admin check.
export async function AgentView({ params }: ViewProps) {
  const filters = agentFilters(params)
  const initial = await loadConsoleData(filters).catch((error: unknown) => {
    console.error('[ai-agent] console data unavailable:', error instanceof Error ? error.message : error)
    return null
  })

  return (
    <div className="mx-auto w-full max-w-[1400px]">
      <AiAgentConsole initial={initial} initialFilters={filters} />
    </div>
  )
}

export async function AuditView({ params }: ViewProps) {
  const query = auditFilters(params)
  // Work v0 shipped marks itself: the first page view on a publish carrying a new fix solves its sends as of the moment it went live.
  const fixes = await applyShippedFixes({ buildAt: process.env.BUILD_AT ?? null, production: process.env.VERCEL_ENV === 'production' }).catch((err: unknown) => {
    console.error('[reply-audit] shipped fixes not applied:', err instanceof Error ? err.message : err)
    return {} as Record<string, AppliedFix>
  })
  const fixLiveAt = Object.fromEntries(Object.values(fixes).map((fix) => [fix.ref, fix.liveAt]))

  const toIso = new Date().toISOString()
  const fromIso = new Date(Date.now() - query.days * 86_400_000).toISOString()
  const [load, report] = await Promise.all([
    loadReplyAudits({ fromIso, toIso, userId: query.agent }),
    loadLatestAdvice({ userId: query.agent }),
  ])
  // The plan covers its own period, which may differ from the one shown; its sends are resolved separately.
  const planSends = report ? await resolvePlanSends(report, new Date(), fixLiveAt) : null

  const counts = { all: load.rows.length, ai: 0, ai_edited: 0, ai_replaced: 0, manual: 0, order_link: 0 }
  const states = { open: 0, solved: 0 }
  let pendingReview = 0
  let reviewedCount = 0
  for (const row of load.rows) {
    counts[row.origin]++
    if (row.solvedAt) states.solved++
    if (!isOpenIntervention(row)) continue
    states.open++
    if (row.review) reviewedCount++
    else pendingReview++
  }
  const byOrigin = query.origin ? load.rows.filter((row) => row.origin === query.origin) : load.rows
  // Solved sends are dealt with: they only show under the "Solved" chip, never in the default list.
  const filtered = query.state === 'open'
    ? byOrigin.filter(isOpenIntervention)
    : query.state === 'solved'
      ? byOrigin.filter((row) => row.solvedAt)
      : byOrigin.filter((row) => !row.solvedAt)
  const visible = filtered.slice(0, LIST_LIMIT)

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-foreground">AI vs Agents</h2>
        <p className="text-muted-foreground text-pretty">
          Compare staff replies with the original AI drafts. Look for corrections to products, prices and order details.
          {' '}<a href="/dashboard/mega-ai?view=fixes" className="font-medium text-teal-800 underline dark:text-teal-300">Test proposed fixes</a>
        </p>
      </div>

      <ReplyAuditSummary rows={load.rows} />

      <ReplyAuditFilters query={query} agents={load.agents} counts={counts} states={states} />

      <AiReviewPanel query={query} pending={pendingReview} reviewed={reviewedCount} solved={states.solved} report={report} planSends={planSends} fixes={fixes} />

      {load.truncated ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">This period has more replies than can be loaded at once. The summary covers the latest {load.rows.length}. Narrow the period or pick an agent.</p>
      ) : null}

      <ReplyAuditList rows={visible} productNames={load.productNames} shown={visible.length} total={filtered.length} />
    </div>
  )
}
