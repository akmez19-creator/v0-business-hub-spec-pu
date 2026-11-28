import { createAdminClient } from '@/lib/supabase/server'
import { loadKeyedSends, setReplyAuditsSolved } from './reply-audit-store'
import { loadAdviceById, SOLVE_WINDOW_DAYS } from './reply-review-store'
import { coachingKeys, coveredSends, parsePlanActionRef, partitionForFix } from './reply-review'

/**
 * A plan action from the AI vs Agents page that v0 has built. Add an entry
 * here in the same change as the fix; the publish that carries it then marks
 * the sends the action covers solved as of the moment it went live, once, and
 * every later send with the same cause counts as a new scenario. Nobody has
 * to press "Mark solved" for work v0 did, and the time is the real one.
 */
export type ShippedFix = {
  /** "plan:<report id>:<action index | coaching>" - the action's identity on the page (shown in its message for v0). */
  ref: string
  /** What changed, in one line - shown on the action. */
  note: string
  /** When the fix went live, for a publish that predates its entry here. Otherwise the build time of the first publish carrying the entry. */
  liveAt?: string
}

/** The 17:03 publish of 8 Oct 2026 (Mauritius) - ready at 13:04:10Z - carried the confirmation gate, the text-consistent amendments and the locality twins. */
const PUBLISH_8_OCT_1703 = '2026-10-08T13:04:10Z'

export const SHIPPED_FIXES: ShippedFix[] = [
  {
    ref: 'plan:11:0',
    liveAt: PUBLISH_8_OCT_1703,
    note: 'Confirmation gate (lib/inbox/confirmation-gate.ts): the latest customer message is read in code before the model - a question, waiting on a delivery, cancel, unclear change, "address later", dispute or thanks holds the confirmation; the template is never written while phone or locality is missing; prompt rules: never substitute a product, never read a count out of a product name. Not covered: "Get offers"-style CTAs (agents confirm on those when the ad names the product), bare greetings on active orders, refund requests in after-sales threads.',
  },
  {
    ref: 'plan:11:1',
    liveAt: PUBLISH_8_OCT_1703,
    note: 'Amendments follow the text (lib/inbox/order-amendment.ts): pack sizes are not quantities, a place named in a question never moves the address, twin localities are told apart by full name, the delivery date follows the day the reply states. Not covered: name validation, exchange notes, an external Phone 2, image/OCR context.',
  },
  {
    ref: 'plan:11:3',
    liveAt: PUBLISH_8_OCT_1703,
    note: 'Localities: full names matched on word boundaries, longest wins (Quinze Cantons No.1/No.2, Saint Julien d\u2019Hotman/Village), product aliases used in matching. No route or delivery-day rule was needed - the localities named deliver every weekday.',
  },
  {
    ref: 'plan:12:4',
    note: 'Provider failures / no draft: (1) "Invalid body: failed to parse JSON value" on every thread from the Floating Boat ad 120250039256220621 was our own request - the ad caption cut at 600 characters ended inside an emoji (lone surrogate), which OpenAI and the Gateway reject; captions and transcript lines are now cut on character boundaries and the whole request body is made well-formed (lib/text/well-formed.ts). (2) A thread with no readable text (view-once media, sticker) gets the team\u2019s own opener instead of a model call. Not covered: a real provider outage (credits) still shows the per-provider message to reply by hand.',
  },
]

export type AppliedFix = { ref: string; liveAt: string; note: string; marked: number; reopened: number; appliedAt: string }

/** Every fix already applied, by ref. */
export async function loadAppliedFixes(): Promise<Record<string, AppliedFix>> {
  const db = createAdminClient()
  const { data, error } = await db.from('inbox_reply_audit_fixes').select('*')
  if (error) throw new Error(`Could not load the shipped fixes: ${error.message}`)
  const applied: Record<string, AppliedFix> = {}
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    applied[String(r.ref)] = {
      ref: String(r.ref),
      liveAt: new Date(String(r.live_at)).toISOString(),
      note: String(r.note),
      marked: Number(r.marked),
      reopened: Number(r.reopened),
      appliedAt: new Date(String(r.applied_at)).toISOString(),
    }
  }
  return applied
}

/**
 * Apply every fix in the list that has not been applied yet and return the
 * full ledger. A fix with its own liveAt applies anywhere; one without applies
 * only from a production build, as of that build's time - the preview has no
 * publish moment to speak of.
 */
export async function applyShippedFixes(opts: { fixes?: ShippedFix[]; buildAt: string | null; production: boolean; now?: Date }): Promise<Record<string, AppliedFix>> {
  const fixes = opts.fixes ?? SHIPPED_FIXES
  const applied = await loadAppliedFixes()
  const now = opts.now ?? new Date()
  for (const fix of fixes) {
    if (applied[fix.ref]) continue
    const liveAt = fix.liveAt ?? (opts.production ? opts.buildAt : null)
    if (!liveAt) continue
    applied[fix.ref] = await applyFix(fix, new Date(liveAt).toISOString(), now)
  }
  return applied
}

async function applyFix(fix: ShippedFix, liveAt: string, now: Date): Promise<AppliedFix> {
  const parsed = parsePlanActionRef(fix.ref)
  if (!parsed) throw new Error(`Shipped fix "${fix.ref}" is not a plan action ref (plan:<report id>:<action index>).`)
  const report = await loadAdviceById(parsed.reportId)
  const action = report && parsed.item !== 'coaching' ? report.report.actions[parsed.item] : null
  let mark: number[] = []
  let reopen: number[] = []
  if (report && (parsed.item === 'coaching' || action)) {
    const fromIso = new Date(Math.min(new Date(report.fromAt).getTime(), new Date(liveAt).getTime() - SOLVE_WINDOW_DAYS * 86_400_000)).toISOString()
    const sends = await loadKeyedSends({ fromIso, toIso: now.toISOString(), userId: report.agentId })
    const { covered } = coveredSends(action ?? { groups: coachingKeys(sends), examples: [] }, sends)
    ;({ mark, reopen } = partitionForFix(covered, fix.ref, liveAt))
  }
  const title = action ? action.title : report ? 'Agents coached on the habits listed' : fix.ref
  const marked = await setReplyAuditsSolved({ ids: mark, solved: true, userId: null, at: liveAt, note: `${title} (plan #${parsed.reportId}) - built by v0, solved from the publish that carried it`, ref: fix.ref })
  const reopened = await setReplyAuditsSolved({ ids: reopen, solved: false, userId: null })
  const db = createAdminClient()
  const { error } = await db.from('inbox_reply_audit_fixes').insert({ ref: fix.ref, live_at: liveAt, note: fix.note, marked, reopened })
  if (error) throw new Error(`Could not record the shipped fix ${fix.ref}: ${error.message}`)
  return { ref: fix.ref, liveAt, note: fix.note, marked, reopened, appliedAt: now.toISOString() }
}
