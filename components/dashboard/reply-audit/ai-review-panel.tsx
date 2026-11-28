'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Bot, Check, CheckCircle2, Copy, Loader2, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { planActionRef, TARGET_LABELS, type ActionSends, type AdviceReport } from '@/lib/inbox/reply-review'
import type { PlanSends } from '@/lib/inbox/reply-review-store'
import type { AppliedFix } from '@/lib/inbox/reply-audit-fixes'
import type { ReplyAuditQuery } from './filters'
import { TARGET_TONE } from './tones'
import { Stars } from './stars'
import { SolveButton } from './solve-button'

const dateFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Indian/Mauritius', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

const PRIORITY_TONE: Record<'now' | 'next' | 'later', string> = {
  now: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
  next: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  later: 'border-border bg-muted text-muted-foreground',
}

type Props = {
  query: ReplyAuditQuery
  /** Open sends in the period where a person intervened and the AI has not yet explained why. */
  pending: number
  /** Open sends in the period already explained. */
  reviewed: number
  /** Sends in the period the owner marked solved; they leave the queue and the plan. */
  solved: number
  report: AdviceReport | null
  /** Per plan action (same order as the plan's actions) and for the coaching lines: the sends covered and their solved state. Null when there is no plan. */
  planSends: PlanSends | null
  /** Plan actions v0 built, by ref, with the moment each went live. */
  fixes: Record<string, AppliedFix>
}

export function AiReviewPanel({ query, pending, reviewed, solved, report, planSends, fixes }: Props) {
  const router = useRouter()
  const [busy, setBusy] = useState<'review' | 'advice' | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [, startTransition] = useTransition()

  async function run(action: 'review' | 'advice') {
    setBusy(action)
    setError(null)
    setNote(null)
    try {
      const res = await fetch('/api/inbox/reply-audit/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, days: query.days, agent: query.agent }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string; reviewed?: number; autoClosed?: number; remaining?: number; model?: string | null }
      if (!res.ok || !data.ok) throw new Error(data.error ?? 'The review did not complete.')
      if (action === 'review') {
        setNote(
          data.reviewed
            ? `${data.reviewed} send${data.reviewed === 1 ? '' : 's'} explained by ${data.model ?? 'the AI'}${data.remaining ? `, ${data.remaining} still waiting - click again` : ''}.`
            : 'Nothing left to explain in this period.',
        )
      } else {
        setNote('Advice updated for this period.')
      }
      startTransition(() => router.refresh())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The review did not complete.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section aria-labelledby="ai-review-heading" className="rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <Bot className="size-5 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 id="ai-review-heading" className="text-sm font-semibold text-foreground">What the AI says about it</h3>
          <p className="text-xs text-muted-foreground">
            {pending > 0
              ? `${pending} open send${pending === 1 ? '' : 's'} where a person stepped in still ${pending === 1 ? 'needs' : 'need'} an explanation; ${reviewed} explained`
              : reviewed > 0
                ? `Every open send in this period is explained (${reviewed})`
                : solved > 0
                  ? 'Nothing open in this period'
                  : 'No sends in this period need an explanation yet'}
            {solved > 0 ? `; ${solved} solved - not counted, not in the plan.` : '.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy !== null || pending === 0} onClick={() => run('review')}>
            {busy === 'review' ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Bot className="size-4" aria-hidden="true" />}
            {pending > 0 ? `Explain next ${Math.min(pending, 24)}` : 'All explained'}
          </Button>
          <Button size="sm" disabled={busy !== null || reviewed === 0} onClick={() => run('advice')}>
            {busy === 'advice' ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Sparkles className="size-4" aria-hidden="true" />}
            {report ? 'Refresh advice' : 'Advise what to fix'}
          </Button>
        </div>
      </div>

      {(note || error || busy) && (
        <p role="status" className={`px-4 pt-3 text-xs ${error ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}`}>
          {error ?? note ?? (busy === 'review' ? 'The AI is reading each send and writing why the agent stepped in - about a minute.' : 'The AI is reading every explanation and writing the plan - under a minute.')}
        </p>
      )}

      {report && planSends ? <AdviceBody report={report} planSends={planSends} fixes={fixes} /> : (
        <p className="px-4 py-4 text-sm text-muted-foreground text-pretty">
          Once sends are explained, the AI reads all of them together and writes a prioritised list of system changes - prompt, templates, catalogue, localities, extraction - each with how many sends it would have made automatic.
        </p>
      )}
    </section>
  )
}

const PRIORITY_RANK = { now: 0, next: 1, later: 2 } as const

type PlanAction = AdviceReport['report']['actions'][number]
/** An action with its index in the stored plan (what the solve route addresses) and its sends. */
type PlacedAction = { action: PlanAction; index: number; sends: ActionSends | undefined }

/** Highest stars first; equal stars fall back to the model's priority, then reach. */
function sortActions(actions: PlacedAction[]) {
  return [...actions].sort((a, b) => b.action.stars - a.action.stars || PRIORITY_RANK[a.action.priority] - PRIORITY_RANK[b.action.priority] || b.action.covers - a.action.covers)
}

/**
 * The model's message plus the one line that closes the loop: v0 registers
 * the action it built, and the publish that carries the fix marks the sends
 * solved as of the moment it goes live - nobody presses "Mark solved" for it.
 */
function messageForV0(action: PlanAction, ref: string): string {
  return `${action.message}\n\nWhen built, register the fix in lib/inbox/reply-audit-fixes.ts (SHIPPED_FIXES) as { ref: '${ref}', note: '<one line on what changed>' }. The publish that carries it then marks the sends this action covers solved as of the moment it goes live; later sends with the same cause count as new scenarios.`
}

function allMessages(headline: string, reportId: number, placed: PlacedAction[]): string {
  const parts = placed.map((p, i) => `${i + 1}. [${p.action.stars}/5] ${p.action.title}\n${messageForV0(p.action, planActionRef(reportId, p.index))}`)
  return [`Fix plan from the AI vs Agents page - ${headline}`, ...parts].join('\n\n')
}

function AdviceBody({ report, planSends, fixes }: { report: AdviceReport; planSends: PlanSends; fixes: Record<string, AppliedFix> }) {
  const { report: advice } = report
  const placed = sortActions(advice.actions.map((action, index) => ({ action, index, sends: planSends.actions[index] })))
  const open = placed.filter((p) => !p.sends?.solved)
  const solved = placed.filter((p) => p.sends?.solved)
  const recurred = solved.filter((p) => (p.sends?.since ?? 0) > 0).length
  return (
    <div className="space-y-4 px-4 py-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-base font-medium text-foreground text-pretty">{advice.headline}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            From {report.rowsReviewed} explained of {report.rowsTotal} sends, {dateFormat.format(new Date(report.fromAt))} to {dateFormat.format(new Date(report.toAt))} · written {dateFormat.format(new Date(report.createdAt))} by {report.model}
          </p>
          <p className="mt-1 text-xs text-muted-foreground text-pretty">
            An action v0 builds marks itself: the publish that carries the fix solves the sends it covers as of the moment it went live, and later sends with the same cause count as new scenarios. &ldquo;Mark solved&rdquo; is for fixes made elsewhere - it records, it changes nothing in the system.
          </p>
        </div>
        {open.length ? <CopyButton text={allMessages(advice.headline, report.id, open)} label={solved.length ? 'Copy messages for the open actions' : 'Copy all messages for v0'} /> : null}
      </div>

      {solved.length ? (
        <p role="status" className="rounded-md border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200 text-pretty">
          {solved.length} of {placed.length} action{placed.length === 1 ? '' : 's'} solved and no longer counted.
          {recurred ? ` ${recurred} ${recurred === 1 ? 'has' : 'have'} come back since - see below.` : ''}
          {open.length ? ' Press "Refresh advice" to have the plan rewritten from the open sends only.' : ' Nothing open is left in this plan.'}
        </p>
      ) : null}

      {open.length ? (
        <ol className="space-y-3">
          {open.map((p) => <ActionItem key={p.index} placed={p} reportId={report.id} fix={fixes[planActionRef(report.id, p.index)]} />)}
        </ol>
      ) : placed.length === 0 ? (
        <p className="text-sm text-muted-foreground">No system change needed from the explained sends.</p>
      ) : null}

      {solved.length ? (
        <details className="rounded-md border border-emerald-500/30">
          <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-foreground">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Solved ({solved.length}){recurred ? <span className="text-xs font-normal text-amber-700 dark:text-amber-300">· {recurred} came back</span> : null}
            </span>
          </summary>
          <ol className="space-y-3 px-3 pb-3">
            {solved.map((p) => <ActionItem key={p.index} placed={p} reportId={report.id} fix={fixes[planActionRef(report.id, p.index)]} />)}
          </ol>
        </details>
      ) : null}

      {placed.length ? (
        <p className="text-xs text-muted-foreground text-pretty">
          Stars: 5 = wrong facts or orders reached customers, or many sends blocked - resolve now; 3 = recurring incompleteness; 1 = cosmetic. Paste a message into the v0 chat of this project to have the change made:
          once published, the action marks itself solved as of that moment, its sends leave the counts and the next &ldquo;Refresh advice&rdquo;, and any later send with the same cause is shown here as a new scenario. Press &ldquo;Mark solved&rdquo; yourself only for a fix made outside v0.
        </p>
      ) : null}

      {advice.coaching.length ? <CoachingBlock lines={advice.coaching} sends={planSends.coaching} reportId={report.id} /> : null}
    </div>
  )
}

/**
 * The agent-habit lines are one item: "Coached" marks every agent_training
 * send of the plan's period solved, so talked-through habits leave the counts
 * the same way a shipped system fix does.
 */
function CoachingBlock({ lines, sends, reportId }: { lines: string[]; sends: ActionSends; reportId: number }) {
  const toSolve = sends.toSolve.length
  return (
    <div className={`rounded-md border p-3 ${sends.solved ? 'border-emerald-500/40 bg-emerald-500/[0.04]' : 'border-border/70'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Agent habits (system was right)</h4>
        <span className="ml-auto flex flex-wrap items-center gap-2 text-xs tabular-nums text-muted-foreground">
          <span>
            {sends.inPlan} send{sends.inPlan === 1 ? '' : 's'}
            {!sends.solved && sends.inPlanSolved ? ` · ${sends.inPlanSolved} solved` : ''}
          </span>
          {sends.solved ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              Coached{sends.solvedAt ? ` ${dateFormat.format(new Date(sends.solvedAt))}` : ''}
            </span>
          ) : null}
          <SolveButton
            target={{ reportId, action: 'coaching' }}
            solved={sends.solved}
            disabled={!sends.solved && toSolve === 0}
            label={toSolve ? `Mark coached · ${toSolve} send${toSolve === 1 ? '' : 's'}` : 'Mark coached'}
            undoLabel="Reopen all"
          />
        </span>
      </div>
      {sends.solved ? (
        <p className={`mt-2 text-xs ${sends.since ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
          {sends.since
            ? `${sends.since} new agent-habit send${sends.since === 1 ? '' : 's'} since the coaching - the habit is back, or a different agent has it.`
            : 'No new agent-habit send since the coaching.'}
        </p>
      ) : null}
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-foreground/90">
        {lines.map((line, i) => <li key={i}>{line}</li>)}
      </ul>
    </div>
  )
}

function ActionItem({ placed, reportId, fix }: { placed: PlacedAction; reportId: number; fix?: AppliedFix }) {
  const { action, index, sends } = placed
  const isSolved = Boolean(sends?.solved)
  const partly = !isSolved && (sends?.inPlanSolved ?? 0) > 0
  const toSolve = sends?.toSolve.length ?? 0
  const ref = planActionRef(reportId, index)
  return (
    <li className={`rounded-md border p-3 ${isSolved ? 'border-emerald-500/40 bg-emerald-500/[0.04]' : 'border-border/70'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Stars value={action.stars} label="Needs resolving" size="md" />
        <span className={`rounded-md border px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide ${PRIORITY_TONE[action.priority]}`}>{action.priority}</span>
        <span className="font-medium text-foreground">{action.title}</span>
        <Badge variant="outline" className={`border-transparent ${TARGET_TONE[action.target]}`}>{TARGET_LABELS[action.target]}</Badge>
        <span className="ml-auto flex flex-wrap items-center gap-2 text-xs tabular-nums text-muted-foreground">
          <span>
            {action.covers} send{action.covers === 1 ? '' : 's'}
            {partly && sends ? ` · ${sends.inPlanSolved} of ${sends.inPlan} solved` : ''}
          </span>
          {isSolved && sends ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              {fix ? `Built by v0 · live since ${dateFormat.format(new Date(fix.liveAt))}` : `Solved${sends.solvedAt ? ` ${dateFormat.format(new Date(sends.solvedAt))}` : ''}`}
            </span>
          ) : null}
          <SolveButton
            target={{ reportId, action: index }}
            solved={isSolved}
            disabled={!isSolved && toSolve === 0}
            label={toSolve ? `Mark solved · ${toSolve} send${toSolve === 1 ? '' : 's'}` : 'Mark solved'}
            undoLabel="Reopen all"
          />
        </span>
      </div>
      {isSolved && sends ? (
        <p className={`mt-2 text-xs ${sends.since ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
          {fix
            ? sends.since
              ? `${sends.since} send${sends.since === 1 ? '' : 's'} with this cause since the update went live - new scenarios, or a part the fix does not cover.`
              : 'No send with this cause since the update went live.'
            : sends.since
              ? `${sends.since} new send${sends.since === 1 ? '' : 's'} with this cause since it was solved - the fix did not hold, or there is more to it.`
              : 'No new send with this cause since it was solved.'}
        </p>
      ) : null}
      {fix ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground text-pretty">What was built: {fix.note}</p> : null}
      <p className="mt-2 text-sm leading-relaxed text-foreground/90 text-pretty">{action.change}</p>
      {action.examples.length ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Examples:{' '}
          {action.examples.map((id, j) => (
            <a key={id} href={`#reply-${id}`} className="underline decoration-dotted underline-offset-2 hover:text-foreground">
              #{id}{j < action.examples.length - 1 ? ', ' : ''}
            </a>
          ))}
        </p>
      ) : null}
      <details className="mt-2 rounded-md border border-dashed border-border bg-muted/30">
        <summary className="cursor-pointer select-none px-3 py-1.5 text-xs font-medium text-foreground">Message to send to v0</summary>
        <div className="space-y-2 px-3 pb-3">
          <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-foreground/90">{messageForV0(action, ref)}</pre>
          <CopyButton text={messageForV0(action, ref)} label="Copy message" />
        </div>
      </details>
    </li>
  )
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'blocked'>('idle')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      // Clipboard access refused (permissions or insecure context): the text is on screen to select by hand.
      setState('blocked')
    }
    setTimeout(() => setState('idle'), 2500)
  }

  return (
    <Button size="sm" variant="outline" onClick={copy} aria-live="polite">
      {state === 'copied' ? <Check className="size-4 text-emerald-600" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
      {state === 'copied' ? 'Copied' : state === 'blocked' ? 'Select the text to copy' : label}
    </Button>
  )
}
