import { Bot, CheckCircle2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { ORDER_FIELD_LABELS, ORIGIN_LABELS, orderFieldDiffs, wordDiff, type AuditedOrder, type AuditedOrderField } from '@/lib/inbox/reply-audit'
import { CAUSE_LABELS, needsReview, TARGET_LABELS } from '@/lib/inbox/reply-review'
import type { ReplyAuditRow } from '@/lib/inbox/reply-audit-store'
import { ORIGIN_TONE } from './summary'
import { TARGET_TONE } from './tones'
import { Stars } from './stars'
import { SolveButton } from './solve-button'

const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Indian/Mauritius', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

function when(iso: string): string {
  return timeFormat.format(new Date(iso))
}

function orderValue(field: AuditedOrderField, value: string | number | null, productNames: Record<string, string>): string {
  if (value === null || value === undefined || value === '') return '-'
  if (field === 'productId') return productNames[String(value)] ?? String(value).slice(0, 8)
  return String(value)
}

export function ReplyAuditList({ rows, productNames, shown, total }: { rows: ReplyAuditRow[]; productNames: Record<string, string>; shown: number; total: number }) {
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-card p-8 text-center text-sm text-muted-foreground">
        No replies match these filters. Rows appear here from the moment an agent presses Send in the inbox.
      </div>
    )
  }
  return (
    <section aria-label="Replies" className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Showing the latest {shown} of {total} replies. Red words were in the AI draft and removed; green words were added by the agent.
        Press <span className="font-medium text-foreground">Mark solved</span> on a corrected reply once the system change behind it is made - it leaves the counts and the next plan.
      </p>
      <ol className="space-y-3">
        {rows.map((row) => <AuditRow key={row.id} row={row} productNames={productNames} />)}
      </ol>
    </section>
  )
}

function AuditRow({ row, productNames }: { row: ReplyAuditRow; productNames: Record<string, string> }) {
  const diffs = orderFieldDiffs(row.aiOrder, row.sentOrder)
  const showOrder = row.orderAction !== 'none' || row.touchedFields.length > 0 || (diffs.length > 0 && row.aiOrder)
  const solved = Boolean(row.solvedAt)
  return (
    <li
      id={`reply-${row.id}`}
      data-solved={solved || undefined}
      className={`scroll-mt-24 rounded-lg border bg-card p-4 target:border-violet-500/60 ${solved ? 'border-emerald-500/40' : 'border-border'}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <time dateTime={row.createdAt} className="tabular-nums text-muted-foreground">{when(row.createdAt)}</time>
        <span className="text-xs text-muted-foreground">#{row.id}</span>
        <span className="font-semibold text-foreground">{row.agent}</span>
        <Badge variant="outline" className="capitalize">{row.channel}</Badge>
        {row.business ? <span className="text-muted-foreground">{row.business}</span> : null}
        <span className="text-foreground">{row.customerName ?? 'Unnamed customer'}</span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {solved ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              Solved
            </span>
          ) : null}
          <span className={`rounded-md border px-2 py-0.5 text-xs ${ORIGIN_TONE[row.origin]}`}>
            {ORIGIN_LABELS[row.origin]}{row.similarity !== null && row.origin !== 'ai' ? ` · ${row.similarity}% kept` : ''}
          </span>
        </span>
      </div>

      {row.customerText ? (
        <p className="mt-2 text-sm text-muted-foreground">
          <span className="font-medium text-foreground/80">Customer: </span>
          <span className="italic">{row.customerText.length > 320 ? row.customerText.slice(0, 320) + '…' : row.customerText}</span>
        </p>
      ) : null}

      <div className="mt-2 rounded-md bg-muted/40 p-3 text-sm leading-relaxed">
        <ReplyText row={row} />
      </div>

      {row.aiNotice ? <p className="mt-1 text-xs text-muted-foreground">AI: {row.aiNotice}</p> : null}
      {row.origin === 'manual' && row.aiError ? (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">No draft was available: {row.aiError}</p>
      ) : null}

      {showOrder ? (
        <div className="mt-3 rounded-md border border-border/70 p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-foreground">
              {row.orderAction === 'created' ? `Order created${row.salesType && row.salesType !== 'sale' ? ` (${row.salesType.replace('_', '-')})` : ''}` : row.orderAction === 'amended' ? 'Open order changed' : 'Quick order panel (not created at this send)'}
            </span>
            {row.touchedFields.length ? (
              <span className="text-muted-foreground">Set by hand: {row.touchedFields.map((f) => ORDER_FIELD_LABELS[f as AuditedOrderField] ?? f).join(', ')}</span>
            ) : row.orderAction === 'created' ? (
              <span className="text-emerald-600 dark:text-emerald-400">Every field came from the AI</span>
            ) : null}
          </div>
          {row.amendments?.length ? (
            <ul className="mt-2 space-y-0.5 text-xs">
              {row.amendments.map((a, i) => (
                <li key={i}><span className="text-muted-foreground">{ORDER_FIELD_LABELS[a.field as AuditedOrderField] ?? a.field}:</span> {a.from || '-'} <span className="text-muted-foreground">→</span> <span className="font-medium">{a.to}</span></li>
              ))}
            </ul>
          ) : null}
          {diffs.length ? <OrderDiffTable diffs={diffs} productNames={productNames} /> : null}
        </div>
      ) : null}

      <ReviewBlock row={row} />
    </li>
  )
}

function ReviewBlock({ row }: { row: ReplyAuditRow }) {
  const review = row.review
  if (!needsReview(row)) return null
  const solved = Boolean(row.solvedAt)
  const solvedLine = solved ? (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-emerald-700 dark:text-emerald-300">
      <CheckCircle2 className="size-3.5" aria-hidden="true" />
      <span>Solved{row.solvedBy ? ` by ${row.solvedBy}` : ''}{row.solvedAt ? ` · ${when(row.solvedAt)}` : ''}</span>
      {row.solvedNote ? <span className="text-muted-foreground">- {row.solvedNote}</span> : null}
    </div>
  ) : null

  if (!review || review.cause === 'none') {
    return (
      <div className="mt-3 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-1">{review ? 'The AI found nothing to fix in this send.' : 'Not yet explained by the AI - use the panel above.'}</span>
          <SolveButton target={{ ids: [row.id] }} solved={solved} />
        </div>
        {solvedLine}
      </div>
    )
  }
  return (
    <div className={`mt-3 rounded-md border p-3 text-sm ${solved ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-violet-500/30 bg-violet-500/5'}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Bot className="size-3.5 text-violet-600 dark:text-violet-300" aria-hidden="true" />
        <span className="font-semibold text-foreground">{CAUSE_LABELS[review.cause]}</span>
        {review.severity ? <Stars value={review.severity} label="Severity" /> : null}
        <Badge variant="outline" className={`border-transparent ${TARGET_TONE[review.target]}`}>{TARGET_LABELS[review.target]}</Badge>
        {review.automatable ? <span className="text-emerald-600 dark:text-emerald-400">Fixable in the system</span> : null}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{review.confidence} confidence · {review.model}</span>
          <SolveButton target={{ ids: [row.id] }} solved={solved} />
        </span>
      </div>
      <p className="mt-2 text-foreground/90"><span className="font-medium text-foreground">Why: </span>{review.why}</p>
      <p className="mt-1 text-foreground/90"><span className="font-medium text-foreground">Fix: </span>{review.fix}</p>
      {solvedLine}
    </div>
  )
}

function ReplyText({ row }: { row: ReplyAuditRow }) {
  if (row.origin === 'ai_edited' && row.aiDraft) {
    return (
      <p className="whitespace-pre-wrap">
        {wordDiff(row.aiDraft, row.sentText).map((part, i) =>
          part.kind === 'same' ? (
            <span key={i}>{part.text} </span>
          ) : part.kind === 'removed' ? (
            <del key={i} className="rounded bg-red-500/15 px-0.5 text-red-700 line-through decoration-red-500/70 dark:text-red-300">{part.text} </del>
          ) : (
            <ins key={i} className="rounded bg-emerald-500/15 px-0.5 text-emerald-700 no-underline dark:text-emerald-300">{part.text} </ins>
          ),
        )}
      </p>
    )
  }
  if (row.origin === 'ai_replaced' && row.aiDraft) {
    return (
      <div className="space-y-2">
        <p className="whitespace-pre-wrap text-muted-foreground"><span className="text-xs font-medium uppercase tracking-wide">AI draft · </span>{row.aiDraft}</p>
        <p className="whitespace-pre-wrap text-foreground"><span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Agent sent · </span>{row.sentText}</p>
      </div>
    )
  }
  return <p className="whitespace-pre-wrap text-foreground">{row.sentText}{row.hasAttachment ? <span className="text-xs text-muted-foreground"> (with photo/video)</span> : null}</p>
}

function OrderDiffTable({ diffs, productNames }: { diffs: ReturnType<typeof orderFieldDiffs>; productNames: Record<string, string> }) {
  return (
    <table className="mt-2 w-full text-xs">
      <caption className="sr-only">Order fields where the agent differs from the AI</caption>
      <thead>
        <tr className="text-left text-muted-foreground">
          <th scope="col" className="py-1 pr-3 font-medium">Field</th>
          <th scope="col" className="py-1 pr-3 font-medium">AI read</th>
          <th scope="col" className="py-1 font-medium">Agent set</th>
        </tr>
      </thead>
      <tbody>
        {diffs.map((d) => (
          <tr key={d.field} className="border-t border-border/50">
            <td className="py-1 pr-3 text-muted-foreground">{ORDER_FIELD_LABELS[d.field]}</td>
            <td className="py-1 pr-3">{orderValue(d.field, d.ai, productNames)}</td>
            <td className="py-1 font-medium">{orderValue(d.field, d.sent, productNames)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export type { AuditedOrder }
