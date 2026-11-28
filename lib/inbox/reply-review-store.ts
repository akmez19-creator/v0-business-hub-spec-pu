import { createOpenAI } from '@ai-sdk/openai'
import { generateText, Output } from 'ai'
import { createAdminClient } from '@/lib/supabase/server'
import { isStandbyWorthy } from '@/lib/ai/standby'
import { loadKeyedSends, loadReplyAudits, reopenReplyAuditsByRef, setReplyAuditsSolved, type ReplyAuditRow } from './reply-audit-store'
import {
  actionSends,
  ADVICE_SYSTEM,
  adviceOutputSchema,
  adviceSchema,
  autoReview,
  coachingSends,
  coversFromGroups,
  groupReviews,
  isOpenIntervention,
  needsReview,
  planActionRef,
  REVIEW_SYSTEM,
  reviewBatchSchema,
  reviewPayload,
  type ActionSends,
  type AdviceReport,
  type PlanItem,
  type ReplyAdvice,
  type ReplyReview,
} from './reply-review'

export { planActionRef, type PlanItem }

/**
 * Reviewer model. This is an admin-only analysis, not customer-facing text,
 * so it uses the strongest model on the shop's OpenAI key rather than the
 * gpt-4.1 the drafts use; a capacity error falls back to gpt-4.1 on the same
 * key so a review click still returns something. The Gateway and Gemini
 * tiers are not used here: both were out of credits on 7 Oct and the review
 * has no need for a last-resort model.
 */
export const REVIEW_MODEL = 'gpt-5.5'
const FALLBACK_MODEL = 'gpt-4.1'
const BATCH_SIZE = 6
const BATCH_TIMEOUT_MS = 120_000

function openaiModel(id: string) {
  const key = process.env.OPENAI_API_KEY
  if (!key) throw new Error('OPENAI_API_KEY is not configured.')
  return createOpenAI({ apiKey: key })(id)
}

async function withReviewModel<T>(run: (model: ReturnType<typeof openaiModel>, modelId: string) => Promise<T>): Promise<{ value: T; modelId: string }> {
  try {
    return { value: await run(openaiModel(REVIEW_MODEL), REVIEW_MODEL), modelId: REVIEW_MODEL }
  } catch (err) {
    if (!isStandbyWorthy(err)) throw err
    console.warn('[reply-review] falling back to', FALLBACK_MODEL, (err as Error)?.message?.slice(0, 120))
    return { value: await run(openaiModel(FALLBACK_MODEL), FALLBACK_MODEL), modelId: FALLBACK_MODEL }
  }
}

export type ReviewRun = {
  /** Rows the model explained in this call. */
  reviewed: number
  /** Rows closed without the model because the AI handled them entirely. */
  autoClosed: number
  /** Rows in the period still waiting after this call. */
  remaining: number
  model: string | null
}

/**
 * Explain the next batch of unreviewed sends in the period. Bounded per call
 * (LIMIT rows, BATCH_SIZE per model request) so a click never runs into the
 * function timeout; the page shows how many remain and the admin clicks again.
 */
export async function reviewPendingAudits(filter: { fromIso: string; toIso: string; userId?: string | null; limit?: number }): Promise<ReviewRun> {
  const limit = Math.max(1, Math.min(filter.limit ?? 24, 48))
  const load = await loadReplyAudits({ fromIso: filter.fromIso, toIso: filter.toIso, userId: filter.userId })
  // A send marked solved before it was explained needs no explanation now.
  const pending = load.rows.filter((row) => !row.review && !row.solvedAt)
  const db = createAdminClient()
  const now = new Date()

  // Sends the AI handled entirely are closed in one update: nothing to ask the model.
  const autoRows = pending.filter((row) => !needsReview(row))
  if (autoRows.length) {
    const review = autoReview('rule', now)
    const { error } = await db.from('inbox_reply_audits').update({ review, reviewed_at: now.toISOString() }).in('id', autoRows.map((r) => r.id))
    if (error) console.error('[reply-review] auto-close failed:', error.message)
  }

  const toReview = pending.filter(needsReview).slice(0, limit)
  const batches: ReplyAuditRow[][] = []
  for (let i = 0; i < toReview.length; i += BATCH_SIZE) batches.push(toReview.slice(i, i + BATCH_SIZE))

  // Measured 7 Oct: one batch of 8 takes ~50s at medium reasoning, so the
  // batches run side by side - the key's 2M tokens/minute has room for it.
  let reviewed = 0
  let modelUsed: string | null = null
  const outcomes = await Promise.allSettled(batches.map((batch) => reviewBatch(batch, load.productNames)))
  for (let b = 0; b < batches.length; b++) {
    const outcome = outcomes[b]
    if (outcome.status === 'rejected') {
      // One failed batch must not hide the others' work; rethrow only if nothing landed.
      console.error('[reply-review] batch failed:', outcome.reason instanceof Error ? outcome.reason.message : outcome.reason)
      continue
    }
    const { items, modelId } = outcome.value
    modelUsed = modelId
    const byId = new Map(items.map((item) => [item.id, item]))
    const stamp = new Date().toISOString()
    await Promise.all(
      batches[b].map(async (row) => {
        const item = byId.get(row.id)
        if (!item) {
          console.warn('[reply-review] model skipped row', row.id)
          return
        }
        const review: ReplyReview = { cause: item.cause, target: item.target, why: item.why, fix: item.fix, automatable: item.automatable, severity: item.severity, confidence: item.confidence, model: modelId, reviewedAt: stamp }
        const { error } = await db.from('inbox_reply_audits').update({ review, reviewed_at: stamp }).eq('id', row.id)
        if (error) console.error('[reply-review] save failed for', row.id, error.message)
        else reviewed++
      }),
    )
  }
  if (batches.length && reviewed === 0) {
    const first = outcomes.find((o): o is PromiseRejectedResult => o.status === 'rejected')
    if (first) throw first.reason
  }

  const remaining = pending.filter(needsReview).length - reviewed
  return { reviewed, autoClosed: autoRows.length, remaining: Math.max(0, remaining), model: modelUsed }
}

async function reviewBatch(rows: ReplyAuditRow[], productNames: Record<string, string>) {
  const payload = rows.map((row) => reviewPayload(row, productNames))
  const { value, modelId } = await withReviewModel(async (model) => {
    const result = await generateText({
      model,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
      output: Output.object({ schema: reviewBatchSchema }),
      providerOptions: { openai: { reasoningEffort: 'medium' } },
      system: REVIEW_SYSTEM,
      prompt: JSON.stringify({ sends: payload }),
    })
    return reviewBatchSchema.parse(result.output)
  })
  return { items: value.reviews, modelId }
}

/**
 * Turn the period's reviews into one prioritised plan and store it. Rows
 * without a review yet are counted but not read; the page says how many.
 * Rows the owner marked solved are left out: their fix is made, so the plan
 * only lists what is still open.
 */
export async function generateAdviceReport(filter: { fromIso: string; toIso: string; userId?: string | null; createdBy: string }): Promise<AdviceReport> {
  const load = await loadReplyAudits({ fromIso: filter.fromIso, toIso: filter.toIso, userId: filter.userId })
  const solvedRows = load.rows.filter((row) => row.solvedAt).length
  const openRows = load.rows.filter(isOpenIntervention).length
  const reviewedRows = load.rows.filter((row) => row.review && !row.solvedAt)
  const groups = groupReviews(reviewedRows.map((row) => ({ id: row.id, agent: row.agent, review: row.review })))
  const asIs = load.rows.filter((row) => row.origin === 'ai' && row.touchedFields.length === 0).length

  let advice: ReplyAdvice
  let modelId = 'rule'
  if (groups.length === 0) {
    advice = {
      headline: solvedRows && openRows === 0
        ? `Every intervention in this period is marked solved (${solvedRows}) - nothing open to change.`
        : reviewedRows.length
          ? 'Every reviewed send went out as the AI proposed - nothing to change in this period.'
          : 'No reviewed sends yet - run the AI review first.',
      actions: [],
      coaching: [],
    }
  } else {
    const outcome = await withReviewModel(async (model) => {
      const result = await generateText({
        model,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
        output: Output.object({ schema: adviceOutputSchema }),
        providerOptions: { openai: { reasoningEffort: 'medium' } },
        system: ADVICE_SYSTEM,
        prompt: JSON.stringify({
          period: { from: filter.fromIso, to: filter.toIso },
          sendsInPeriod: load.rows.length,
          sentAsIsWithAllFields: asIs,
          reviewed: reviewedRows.length,
          alreadySolvedAndExcluded: solvedRows,
          groups,
        }),
      })
      return adviceOutputSchema.parse(result.output)
    })
    // The model names the groups it merged; the count it would mark solved is then arithmetic, not an estimate.
    // Only keys it was actually given are kept, so a stored plan never points at a group nobody reviewed.
    const known = new Set(groups.map((group) => group.key))
    advice = {
      ...outcome.value,
      actions: outcome.value.actions.map((action) => {
        const declared = Array.from(new Set(action.groups.filter((key) => known.has(key))))
        return { ...action, groups: declared, covers: declared.length ? coversFromGroups({ ...action, groups: declared }, groups) : action.covers }
      }),
    }
    modelId = outcome.modelId
  }

  const db = createAdminClient()
  const { data, error } = await db
    .from('inbox_reply_audit_reports')
    .insert({
      created_by: filter.createdBy,
      from_at: filter.fromIso,
      to_at: filter.toIso,
      agent_id: filter.userId ?? null,
      rows_total: load.rows.length,
      rows_reviewed: reviewedRows.length,
      model: modelId,
      report: advice,
    })
    .select('id, created_at')
    .single()
  if (error) throw new Error(`Advice could not be saved: ${error.message}`)
  return {
    id: Number(data.id),
    createdAt: String(data.created_at),
    fromAt: filter.fromIso,
    toAt: filter.toIso,
    agentId: filter.userId ?? null,
    rowsTotal: load.rows.length,
    rowsReviewed: reviewedRows.length,
    model: modelId,
    report: advice,
  }
}

/** The newest plan generated for this agent filter (any period), so the page opens on something. */
export async function loadLatestAdvice(filter: { userId?: string | null }): Promise<AdviceReport | null> {
  const db = createAdminClient()
  let query = db.from('inbox_reply_audit_reports').select('*').order('created_at', { ascending: false }).limit(1)
  query = filter.userId ? query.eq('agent_id', filter.userId) : query.is('agent_id', null)
  const { data, error } = await query.maybeSingle()
  if (error) {
    console.error('[reply-review] report load failed:', error.message)
    return null
  }
  if (!data) return null
  const parsed = adviceSchema.safeParse(data.report)
  if (!parsed.success) return null
  return {
    id: Number(data.id),
    createdAt: String(data.created_at),
    fromAt: String(data.from_at),
    toAt: String(data.to_at),
    agentId: (data.agent_id as string | null) ?? null,
    rowsTotal: Number(data.rows_total),
    rowsReviewed: Number(data.rows_reviewed),
    model: String(data.model),
    report: parsed.data,
  }
}

/** The window an action's solve reaches back over: wider than any page period or plan, so no older copy of the issue stays open. */
export const SOLVE_WINDOW_DAYS = 30

/**
 * For each action of a plan: the sends it covers, how many are solved, and
 * whether the same cause has come back since. One light query serves all the
 * actions; the plan's period decides what reads as solved, sends up to now
 * decide what a solve would mark and what has recurred. An action with a
 * shipped fix (ref -> the moment it went live) is solved as of that moment.
 */
export async function resolvePlanSends(report: AdviceReport, now = new Date(), fixLiveAt: Record<string, string> = {}): Promise<PlanSends> {
  const fromIso = new Date(Math.min(new Date(report.fromAt).getTime(), now.getTime() - SOLVE_WINDOW_DAYS * 86_400_000)).toISOString()
  const sends = await loadKeyedSends({ fromIso, toIso: now.toISOString(), userId: report.agentId })
  const period = { fromAt: report.fromAt, toAt: report.toAt }
  return {
    actions: report.report.actions.map((action, index) => actionSends(action, sends, period, fixLiveAt[planActionRef(report.id, index)] ?? null)),
    coaching: coachingSends(sends, period, fixLiveAt[planActionRef(report.id, 'coaching')] ?? null),
  }
}

export type PlanSends = { actions: ActionSends[]; coaching: ActionSends }

export async function loadAdviceById(reportId: number): Promise<AdviceReport | null> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_reply_audit_reports').select('*').eq('id', reportId).maybeSingle()
  if (error) throw new Error(`Could not load the plan: ${error.message}`)
  if (!data) return null
  const parsed = adviceSchema.safeParse(data.report)
  if (!parsed.success) return null
  return {
    id: Number(data.id),
    createdAt: String(data.created_at),
    fromAt: String(data.from_at),
    toAt: String(data.to_at),
    agentId: (data.agent_id as string | null) ?? null,
    rowsTotal: Number(data.rows_total),
    rowsReviewed: Number(data.rows_reviewed),
    model: String(data.model),
    report: parsed.data,
  }
}

/**
 * Solve or reopen one plan item - an action, or the coaching lines. Solving
 * marks every open send of its groups (up to now, not only the examples) with
 * the item as the reason; reopening resets exactly the sends that solve
 * marked. Returns how many sends changed.
 */
export async function solvePlanAction(input: { reportId: number; item: PlanItem; solved: boolean; userId: string }): Promise<{ updated: number; title: string }> {
  const report = await loadAdviceById(input.reportId)
  if (!report) throw new Error('That plan no longer exists.')
  const action = input.item === 'coaching' ? null : report.report.actions[input.item]
  if (input.item !== 'coaching' && !action) throw new Error('That plan action no longer exists.')
  const title = action ? action.title : 'Agents coached on the habits listed'
  const ref = planActionRef(input.reportId, input.item)
  if (!input.solved) return { updated: await reopenReplyAuditsByRef(ref), title }
  const resolved = await resolvePlanSends(report)
  const sends = input.item === 'coaching' ? resolved.coaching : resolved.actions[input.item]
  const updated = await setReplyAuditsSolved({ ids: sends.toSolve, solved: true, userId: input.userId, note: `${title} (plan #${input.reportId})`, ref })
  return { updated, title }
}
