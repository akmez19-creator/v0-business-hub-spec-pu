import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { loadReplyAudits } from '@/lib/inbox/reply-audit-store'
import { REPLY_ORIGINS, type ReplyOrigin } from '@/lib/inbox/reply-audit'
import { loadLatestAdvice, resolvePlanSends } from '@/lib/inbox/reply-review-store'
import { applyShippedFixes, type AppliedFix } from '@/lib/inbox/reply-audit-fixes'
import { isOpenIntervention } from '@/lib/inbox/reply-review'
import { ReplyAuditSummary } from '@/components/dashboard/reply-audit/summary'
import { AUDIT_STATES, PERIODS, ReplyAuditFilters, type ReplyAuditQuery, type ReplyAuditState } from '@/components/dashboard/reply-audit/filters'
import { ReplyAuditList } from '@/components/dashboard/reply-audit/audit-list'
import { AiReviewPanel } from '@/components/dashboard/reply-audit/ai-review-panel'

const ALLOWED = ['admin', 'manager']
const LIST_LIMIT = 200

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'AI vs Agents | AKMEZ Business Hub',
  description: 'Every inbox reply next to the AI draft it came from, and the order fields agents still fill by hand.',
}

export default async function ReplyAuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ALLOWED.includes(profile.role)) redirect('/dashboard')

  const params = await searchParams
  const daysParam = Number(typeof params.days === 'string' ? params.days : '')
  const query: ReplyAuditQuery = {
    days: (PERIODS as readonly number[]).includes(daysParam) ? daysParam : 3,
    agent: typeof params.agent === 'string' && params.agent ? params.agent : null,
    origin: typeof params.origin === 'string' && REPLY_ORIGINS.includes(params.origin as ReplyOrigin) ? (params.origin as ReplyOrigin) : null,
    state: typeof params.state === 'string' && AUDIT_STATES.includes(params.state as ReplyAuditState) ? (params.state as ReplyAuditState) : null,
  }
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
          Every reply sent from the inbox, next to the draft the AI proposed for that turn. An edited or replaced draft, or an
          order field set by hand, is a place where the flow still needs a person - fix the logic there and the share sent as-is goes up.
        </p>
      </div>

      <ReplyAuditSummary rows={load.rows} />

      <ReplyAuditFilters query={query} agents={load.agents} counts={counts} states={states} />

      <AiReviewPanel query={query} pending={pendingReview} reviewed={reviewedCount} solved={states.solved} report={report} planSends={planSends} fixes={fixes} />

      {load.truncated ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">This period has more replies than can be loaded at once; the summary covers the latest {load.rows.length}. Narrow the period or pick an agent.</p>
      ) : null}

      <ReplyAuditList rows={visible} productNames={load.productNames} shown={visible.length} total={filtered.length} />
    </div>
  )
}
