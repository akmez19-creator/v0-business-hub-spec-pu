import { ORDER_FIELD_LABELS, ORIGIN_LABELS, orderFieldDiffs, type AuditedOrderField, type ReplyOrigin } from '@/lib/inbox/reply-audit'
import type { ReplyAuditRow } from '@/lib/inbox/reply-audit-store'
import { isOpenIntervention } from '@/lib/inbox/reply-review'

const ORIGIN_ORDER: ReplyOrigin[] = ['ai', 'ai_edited', 'ai_replaced', 'manual', 'order_link']

export const ORIGIN_TONE: Record<ReplyOrigin, string> = {
  ai: 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  ai_edited: 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  ai_replaced: 'border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300',
  manual: 'border-border bg-muted text-muted-foreground',
  order_link: 'border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300',
}

function pct(part: number, whole: number): string {
  return whole ? `${Math.round((100 * part) / whole)}%` : '-'
}

export type AgentStats = { id: string; name: string; sends: number; byOrigin: Record<ReplyOrigin, number>; created: number; amended: number; corrected: number }

export function summarise(rows: ReplyAuditRow[]) {
  const byOrigin: Record<ReplyOrigin, number> = { ai: 0, ai_edited: 0, ai_replaced: 0, manual: 0, order_link: 0 }
  // Interventions the owner has not marked solved, per origin: what still needs a fix.
  const openByOrigin: Record<ReplyOrigin, number> = { ai: 0, ai_edited: 0, ai_replaced: 0, manual: 0, order_link: 0 }
  const agents = new Map<string, AgentStats>()
  const corrected = new Map<AuditedOrderField, number>()
  const amendedFields = new Map<string, number>()
  let created = 0
  let amended = 0
  let createdUntouched = 0
  let noDraftBecauseFailed = 0
  let solved = 0

  for (const row of rows) {
    byOrigin[row.origin]++
    if (row.solvedAt) solved++
    if (isOpenIntervention(row)) openByOrigin[row.origin]++
    const agent = agents.get(row.userId) ?? { id: row.userId, name: row.agent, sends: 0, byOrigin: { ai: 0, ai_edited: 0, ai_replaced: 0, manual: 0, order_link: 0 }, created: 0, amended: 0, corrected: 0 }
    agent.sends++
    agent.byOrigin[row.origin]++
    if (row.orderAction === 'created') {
      created++
      agent.created++
      // The fields the agent had to set by hand on the order the AI was meant to fill.
      const handSet = new Set<string>(row.touchedFields)
      for (const diff of orderFieldDiffs(row.aiOrder, row.sentOrder)) {
        if (diff.sent !== null && (handSet.has(diff.field) || diff.ai !== null)) handSet.add(diff.field)
      }
      if (!handSet.size) createdUntouched++
      for (const field of handSet) {
        if (field in ORDER_FIELD_LABELS) corrected.set(field as AuditedOrderField, (corrected.get(field as AuditedOrderField) ?? 0) + 1)
      }
      if (handSet.size) agent.corrected++
    }
    if (row.orderAction === 'amended') {
      amended++
      agent.amended++
      for (const a of row.amendments ?? []) amendedFields.set(a.field, (amendedFields.get(a.field) ?? 0) + 1)
    }
    if (row.origin === 'manual' && row.aiError) noDraftBecauseFailed++
    agents.set(row.userId, agent)
  }

  return {
    total: rows.length,
    byOrigin,
    openByOrigin,
    solved,
    created,
    amended,
    createdUntouched,
    noDraftBecauseFailed,
    corrected: Array.from(corrected.entries()).sort((a, b) => b[1] - a[1]),
    amendedFields: Array.from(amendedFields.entries()).sort((a, b) => b[1] - a[1]),
    agents: Array.from(agents.values()).sort((a, b) => b.sends - a.sends),
  }
}

export function ReplyAuditSummary({ rows }: { rows: ReplyAuditRow[] }) {
  const s = summarise(rows)
  const drafted = s.byOrigin.ai + s.byOrigin.ai_edited + s.byOrigin.ai_replaced
  // Once something is solved, say what is left: the percentages stay what happened, the hint says what still needs a fix.
  const stillOpen = (origin: ReplyOrigin) => (s.solved ? ` · ${s.openByOrigin[origin]} still open` : '')

  return (
    <section aria-label="Summary" className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="Replies sent" value={String(s.total)} hint={`${drafted} had an AI draft${s.solved ? ` · ${s.solved} solved` : ''}`} />
        <Tile label="Sent as-is" value={pct(s.byOrigin.ai, drafted)} hint={`${s.byOrigin.ai} of ${drafted} drafts`} tone="text-emerald-600 dark:text-emerald-400" />
        <Tile label="Draft edited" value={pct(s.byOrigin.ai_edited, drafted)} hint={`${s.byOrigin.ai_edited} drafts changed${stillOpen('ai_edited')}`} tone="text-amber-600 dark:text-amber-400" />
        <Tile label="Draft replaced" value={pct(s.byOrigin.ai_replaced, drafted)} hint={`${s.byOrigin.ai_replaced} written from scratch${stillOpen('ai_replaced')}`} tone="text-red-600 dark:text-red-400" />
        <Tile label="No draft" value={String(s.byOrigin.manual)} hint={`${s.noDraftBecauseFailed ? `${s.noDraftBecauseFailed} because the AI failed` : 'typed before any draft'}${stillOpen('manual')}`} />
        <Tile label="Orders from replies" value={String(s.created)} hint={`${s.createdUntouched} with every field from the AI; ${s.amended} amended`} />
      </dl>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <caption className="sr-only">Replies per agent and how much of the AI draft they kept</caption>
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th scope="col" className="px-3 py-2 font-medium">Agent</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Sent</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">As-is</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Edited</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Replaced</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">No draft</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Orders</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Hand-fixed</th>
              </tr>
            </thead>
            <tbody>
              {s.agents.length === 0 ? (
                <tr><td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">No replies recorded in this period yet.</td></tr>
              ) : s.agents.map((a) => {
                const withDraft = a.byOrigin.ai + a.byOrigin.ai_edited + a.byOrigin.ai_replaced
                return (
                  <tr key={a.id} className="border-b border-border/60 last:border-0">
                    <td className="px-3 py-2 font-medium text-foreground">{a.name}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{a.sends}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">{pct(a.byOrigin.ai, withDraft)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-amber-600 dark:text-amber-400">{pct(a.byOrigin.ai_edited, withDraft)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-red-600 dark:text-red-400">{pct(a.byOrigin.ai_replaced, withDraft)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{a.byOrigin.manual}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{a.created}{a.amended ? <span className="text-muted-foreground"> +{a.amended} amended</span> : null}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{a.created ? `${a.corrected} of ${a.created}` : '-'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <h3 className="text-sm font-semibold text-foreground">What agents fix by hand</h3>
          <p className="mt-1 text-xs text-muted-foreground">Order fields set or corrected by the agent on orders created from a reply, and open-order changes carried by a reply.</p>
          {s.corrected.length === 0 && s.amendedFields.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">Nothing yet - every created order kept the AI&apos;s values.</p>
          ) : (
            <ul className="mt-3 space-y-1.5 text-sm">
              {s.corrected.map(([field, n]) => (
                <li key={field} className="flex items-center justify-between gap-3">
                  <span>{ORDER_FIELD_LABELS[field]}</span>
                  <span className="tabular-nums text-muted-foreground">{n} of {s.created} orders</span>
                </li>
              ))}
              {s.amendedFields.map(([field, n]) => (
                <li key={`amend-${field}`} className="flex items-center justify-between gap-3">
                  <span>{ORDER_FIELD_LABELS[field as AuditedOrderField] ?? field} <span className="text-xs text-muted-foreground">(open order changed)</span></span>
                  <span className="tabular-nums text-muted-foreground">{n}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap gap-1.5">
            {ORIGIN_ORDER.map((origin) => (
              <span key={origin} className={`rounded-md border px-2 py-0.5 text-xs ${ORIGIN_TONE[origin]}`}>{ORIGIN_LABELS[origin]}: {s.byOrigin[origin]}</span>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`mt-1 text-2xl font-semibold tabular-nums ${tone ?? 'text-foreground'}`}>{value}</dd>
      <dd className="mt-0.5 text-xs text-muted-foreground text-pretty">{hint}</dd>
    </div>
  )
}
