/**
 * Pinned behaviour of the AI review layer on top of the reply audit:
 * which sends need an explanation, how a send is compacted for the model,
 * how the model's answer is validated, and how reviews collapse into groups
 * for the advice plan. Pure functions only - no network, no database.
 *
 *   pnpm exec tsx scripts/check-reply-review.ts
 */
import { zodSchema } from 'ai'
import { actionKeys, actionSends, adviceOutputSchema, adviceSchema, autoReview, coachingSends, coversFromGroups, groupReviews, isOpenIntervention, isReviewKey, needsReview, parsePlanActionRef, partitionForFix, planActionRef, reviewBatchSchema, reviewPayload, type KeyedSend, type ReplyReview } from '../lib/inbox/reply-review'
import type { ReplyAuditRow } from '../lib/inbox/reply-audit-store'
import { SHIPPED_FIXES } from '../lib/inbox/reply-audit-fixes'

let failures = 0
let passes = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passes++
  else {
    failures++
    console.error('FAIL', name, detail === undefined ? '' : JSON.stringify(detail))
  }
}

function row(overrides: Partial<ReplyAuditRow> = {}): ReplyAuditRow {
  return {
    id: 1, createdAt: '2026-10-07T10:00:00Z', userId: 'u1', agent: 'Poonam', channel: 'whatsapp', threadKey: 'wa:1', business: 'AKMEZ',
    customerName: 'Lena', customerText: 'Which color u hv plz', aiDraft: 'Thank you! Contact number please.', aiNotice: null, aiError: null,
    sentText: 'Thank you! Contact number please.', origin: 'ai', similarity: 100, orderAction: 'none', salesType: 'sale',
    aiOrder: null, sentOrder: null, touchedFields: [], amendments: null, hasAttachment: false, review: null, reviewedAt: null,
    solvedAt: null, solvedBy: null, solvedNote: null,
    ...overrides,
  }
}

// --- needsReview: only sends where a person did something the AI did not ---
check('as-is, no touched fields: nothing to explain', needsReview(row()) === false)
check('as-is but a field set by hand: explain', needsReview(row({ touchedFields: ['contact1'] })) === true)
check('as-is with an open-order amendment: explain', needsReview(row({ amendments: [{ field: 'qty', from: '1', to: '2' }] })) === true)

// --- isOpenIntervention: solved rows leave the queue, the counts and the plan ---
check('an edited draft nobody solved is open', isOpenIntervention(row({ origin: 'ai_edited' })) === true)
check('the same send marked solved is not open', isOpenIntervention(row({ origin: 'ai_edited', solvedAt: '2026-10-08T09:00:00Z' })) === false)
check('an as-is send is never open, solved or not', isOpenIntervention(row()) === false && isOpenIntervention(row({ solvedAt: '2026-10-08T09:00:00Z' })) === false)
check('marking solved does not change what needs an explanation', needsReview(row({ origin: 'ai_replaced', solvedAt: '2026-10-08T09:00:00Z' })) === true)
check('edited draft: explain', needsReview(row({ origin: 'ai_edited' })) === true)
check('replaced draft: explain', needsReview(row({ origin: 'ai_replaced' })) === true)
check('typed without draft: explain', needsReview(row({ origin: 'manual' })) === true)
check('order link: never', needsReview(row({ origin: 'order_link', touchedFields: ['qty'] })) === false)

// --- autoReview closes AI-handled sends without a model call ---
const auto = autoReview('rule', new Date('2026-10-07T10:00:00Z'))
check('auto review is cause none / target nothing', auto.cause === 'none' && auto.target === 'nothing' && auto.automatable === false)
check('auto review stamps model and time', auto.model === 'rule' && auto.reviewedAt === '2026-10-07T10:00:00.000Z')

// --- reviewPayload: compact, named, only the differences ---
const names = { 'prod-1': 'Sun Protection Sleeve', 'prod-2': 'USB Light' }
const payload = reviewPayload(
  row({
    id: 42, origin: 'ai_edited', similarity: 61,
    aiOrder: { productId: 'prod-2', qty: 1, region: 'Curepipe' },
    sentOrder: { productId: 'prod-1', qty: 1, region: 'Curepipe', contact1: '57000000' },
    touchedFields: ['productId', 'contact1'],
    amendments: [{ field: 'region', from: 'Curepipe', to: 'Rose Hill' }],
    sentText: 'x'.repeat(900),
  }),
  names,
)
check('payload keeps the row id', payload.id === 42)
check('payload names the origin for the model', payload.origin === 'AI draft edited')
check('payload caps long text at 700 chars + ellipsis', typeof payload.agentSent === 'string' && payload.agentSent.length === 701 && payload.agentSent.endsWith('…'))
const diffs = payload.fieldDifferences as { field: string; aiRead: unknown; agentSet: unknown }[]
check('payload lists only the differing fields', diffs.length === 2, diffs)
check('payload names product ids', diffs.some((d) => d.field === 'Product' && d.aiRead === 'USB Light' && d.agentSet === 'Sun Protection Sleeve'), diffs)
check('payload shows the phone the agent added', diffs.some((d) => d.field === 'Phone' && d.aiRead === null && d.agentSet === '57000000'), diffs)
check('payload labels touched fields', JSON.stringify(payload.fieldsSetByHand) === JSON.stringify(['Product', 'Phone']))
check('payload renders amendments as one line each', JSON.stringify(payload.openOrderChanges) === JSON.stringify(['Locality: Curepipe -> Rose Hill']))
check('payload with no customer text sends null, not empty', reviewPayload(row({ customerText: null }), names).customerSaid === null)

// --- model output validation ---
const item = { id: 42, cause: 'draft_incomplete', target: 'prompt', why: 'The draft skipped the colour question.', fix: 'Prompt: answer the colour question before asking for the phone.', automatable: true, severity: 3, confidence: 'high' }
check('valid batch parses', reviewBatchSchema.safeParse({ reviews: [item] }).success)
check('draft_not_requested is a known cause', reviewBatchSchema.safeParse({ reviews: [{ ...item, cause: 'draft_not_requested', target: 'agent_training' }] }).success)
check('unknown cause is rejected', reviewBatchSchema.safeParse({ reviews: [{ ...item, cause: 'vibes' }] }).success === false)
check('unknown target is rejected', reviewBatchSchema.safeParse({ reviews: [{ ...item, target: 'magic' }] }).success === false)
check('empty why is rejected', reviewBatchSchema.safeParse({ reviews: [{ ...item, why: '' }] }).success === false)
check('severity is required', reviewBatchSchema.safeParse({ reviews: [{ ...item, severity: undefined }] }).success === false)
check('severity 0 is rejected', reviewBatchSchema.safeParse({ reviews: [{ ...item, severity: 0 }] }).success === false)
check('severity 6 is rejected', reviewBatchSchema.safeParse({ reviews: [{ ...item, severity: 6 }] }).success === false)
check('severity 2.5 is rejected', reviewBatchSchema.safeParse({ reviews: [{ ...item, severity: 2.5 }] }).success === false)
check('rule-closed review carries no severity', auto.severity === null)

const action = { title: 't', change: 'c', target: 'prompt', covers: 1, examples: [], priority: 'now', stars: 5, message: 'Prompt (lib/inbox/assist-prompt.ts): ...' }
check('advice with too many actions is rejected', adviceSchema.safeParse({ headline: 'h', actions: Array.from({ length: 9 }, () => action), coaching: [] }).success === false)
check('advice with a bad priority is rejected', adviceSchema.safeParse({ headline: 'h', actions: [{ ...action, priority: 'someday' }], coaching: [] }).success === false)
check('action without stars is rejected', adviceSchema.safeParse({ headline: 'h', actions: [{ ...action, stars: undefined }], coaching: [] }).success === false)
check('action with 6 stars is rejected', adviceSchema.safeParse({ headline: 'h', actions: [{ ...action, stars: 6 }], coaching: [] }).success === false)
check('action without a message for v0 is rejected', adviceSchema.safeParse({ headline: 'h', actions: [{ ...action, message: '' }], coaching: [] }).success === false)
check('full action parses', adviceSchema.safeParse({ headline: 'h', actions: [action], coaching: [] }).success)
check('minimal advice parses', adviceSchema.safeParse({ headline: 'Fix the prompt.', actions: [], coaching: [] }).success)

// --- groupReviews: lever + cause, biggest first, severities summarised, distinct sample fixes, none excluded ---
const mk = (cause: ReplyReview['cause'], target: ReplyReview['target'], fix: string, automatable = true, severity: number | null = 3): ReplyReview => ({ cause, target, why: 'w', fix, automatable, severity, confidence: 'high', model: 'm', reviewedAt: 't' })
const groups = groupReviews([
  { id: 1, agent: 'A', review: mk('order_field_missed', 'extraction', 'Read the phone from the text', true, 4) },
  { id: 2, agent: 'B', review: mk('order_field_missed', 'extraction', 'Read the phone from the text', true, 5) },
  { id: 3, agent: 'A', review: mk('order_field_missed', 'extraction', 'Read the locality from the text', false, 3) },
  { id: 4, agent: 'A', review: mk('draft_incomplete', 'prompt', 'Answer colour first', true, null) },
  { id: 5, agent: 'C', review: mk('none', 'nothing', 'Nothing') },
  { id: 6, agent: 'C', review: null },
])
check('groups collapse by lever + cause', groups.length === 2, groups.map((g) => `${g.target}|${g.cause}`))
check('biggest group first', groups[0].target === 'extraction' && groups[0].count === 3)
check('automatable counted separately', groups[0].automatable === 2)
check('severity max and mean summarised per group', groups[0].severityMax === 5 && groups[0].severityAvg === 4, groups[0])
check('unrated reviews leave severity at 0, not NaN', groups[1].severityMax === 0 && groups[1].severityAvg === 0, groups[1])
check('agents listed once each', JSON.stringify(groups[0].agents) === JSON.stringify(['A', 'B']))
check('sample fixes are distinct and carry severity', groups[0].samples.length === 2 && groups[0].samples[0].id === 1 && groups[0].samples[0].severity === 4 && groups[0].samples[1].id === 3)
check('none and unreviewed rows are excluded', groups.every((g) => g.cause !== 'none') && groups.reduce((n, g) => n + g.count, 0) === 4)
check('each group carries the key an action echoes back', groups[0].key === 'extraction|order_field_missed' && groups[1].key === 'prompt|draft_incomplete')

// --- groups on an action: schema, keys, exact covers ---
check('an action may name its groups', adviceSchema.safeParse({ headline: 'h', actions: [{ ...action, groups: ['prompt|draft_wrong'] }], coaching: [] }).success)
check('a plan written before groups existed still parses', adviceSchema.safeParse({ headline: 'h', actions: [action], coaching: [] }).success)
  // No pattern in the schema (strict mode is touchy); malformed or unknown keys are dropped by the store and by isReviewKey at read.
  check('a malformed group key is dropped at read, not trusted', JSON.stringify(actionKeys({ groups: ['prompt draft_wrong'], examples: [1] }, () => 'extraction|order_field_missed')) === JSON.stringify(['extraction|order_field_missed']))
check('isReviewKey knows the enums and refuses none', isReviewKey('prompt|draft_wrong') && !isReviewKey('prompt|vibes') && !isReviewKey('magic|draft_wrong') && !isReviewKey('nothing|none'))
check('declared groups win over examples', JSON.stringify(actionKeys({ groups: ['prompt|draft_wrong', 'prompt|draft_wrong'], examples: [1] }, () => 'extraction|order_field_missed')) === JSON.stringify(['prompt|draft_wrong']))
check('an unknown declared key is dropped, not trusted', JSON.stringify(actionKeys({ groups: ['prompt|vibes'], examples: [1] }, () => 'extraction|order_field_missed')) === JSON.stringify(['extraction|order_field_missed']))
check('older plans derive their groups from the examples', JSON.stringify(actionKeys({ examples: [1, 3, 4, 99] }, (id) => ({ 1: 'extraction|order_field_missed', 3: 'extraction|order_field_missed', 4: 'prompt|draft_incomplete' } as Record<number, string>)[id])) === JSON.stringify(['extraction|order_field_missed', 'prompt|draft_incomplete']))
check('covers becomes the size of the named groups', coversFromGroups({ groups: ['extraction|order_field_missed'], covers: 1 }, groups) === 3)
check('covers is kept when no group is named', coversFromGroups({ covers: 7 }, groups) === 7)

// --- actionSends: whole groups up to now, the plan's period decides "solved", later sends are the recurrence ---
const period = { fromAt: '2026-10-05T00:00:00.000Z', toAt: '2026-10-08T00:00:00.000Z' }
const keyed = [
  { id: 1, key: 'prompt|draft_wrong', createdAt: '2026-10-06T10:00:00.000Z', solvedAt: null },
  { id: 2, key: 'prompt|draft_wrong', createdAt: '2026-10-07T10:00:00.000Z', solvedAt: null },
  { id: 3, key: 'prompt|draft_incomplete', createdAt: '2026-10-07T11:00:00.000Z', solvedAt: null },
  { id: 4, key: 'catalogue|draft_wrong', createdAt: '2026-10-07T12:00:00.000Z', solvedAt: null },
  { id: 5, key: 'prompt|draft_wrong', createdAt: '2026-10-08T06:00:00.000Z', solvedAt: null }, // after the plan's period, before any solve
  { id: 6, key: 'prompt|draft_wrong', createdAt: '2026-10-01T06:00:00.000Z', solvedAt: null }, // older than the plan: still the same issue
]
const promptAction = { groups: ['prompt|draft_wrong', 'prompt|draft_incomplete'], examples: [1] }
const before = actionSends(promptAction, keyed, period)
check('solve marks every open send of the groups, in and out of the period', JSON.stringify([...before.toSolve].sort((a, b) => a - b)) === JSON.stringify([1, 2, 3, 5, 6]), before.toSolve)
check('other groups are untouched', !before.toSolve.includes(4))
check('in-plan count is the period only', before.inPlan === 3 && before.inPlanSolved === 0 && before.solved === false && before.since === 0)
const solvedAt = '2026-10-08T09:00:00.000Z'
const afterSolve = keyed.map((s) => (before.toSolve.includes(s.id) ? { ...s, solvedAt } : s))
const after = actionSends(promptAction, afterSolve, period)
check('once every in-plan send is solved the action reads solved, stamped with the solve time', after.solved && after.solvedAt === solvedAt && after.inPlanSolved === 3 && after.toSolve.length === 0)
const recurrence = [...afterSolve, { id: 7, key: 'prompt|draft_wrong', createdAt: '2026-10-08T12:00:00.000Z', solvedAt: null }, { id: 8, key: 'catalogue|draft_wrong', createdAt: '2026-10-08T12:00:00.000Z', solvedAt: null }]
const back = actionSends(promptAction, recurrence, period)
check('a new send with the same cause after the solve counts as the issue coming back', back.solved && back.since === 1 && JSON.stringify(back.toSolve) === JSON.stringify([7]))
check('partly solved by hand is neither solved nor hidden', (() => {
  const partly = actionSends(promptAction, keyed.map((s) => (s.id === 1 ? { ...s, solvedAt } : s)), period)
  return partly.solved === false && partly.inPlanSolved === 1 && partly.inPlan === 3 && partly.since === 0
})())
const legacy = actionSends({ examples: [4] }, keyed, period)
check('a legacy action resolves through its examples', JSON.stringify(legacy.keys) === JSON.stringify(['catalogue|draft_wrong']) && JSON.stringify(legacy.toSolve) === JSON.stringify([4]))
check('an action whose examples are unknown has nothing to mark and never reads solved', (() => {
  const none = actionSends({ examples: [999] }, keyed, period)
  return none.keys.length === 0 && none.toSolve.length === 0 && none.solved === false
})())

// --- the schemas sent to OpenAI must survive strict structured output ---
// Strict mode rejects any object whose `required` does not list every property
// (an `.optional()` field took Refresh advice down on 8 Oct: "Missing 'groups'").
function strictViolations(node: unknown, path = '$'): string[] {
  if (!node || typeof node !== 'object') return []
  const schema = node as Record<string, unknown>
  const out: string[] = []
  const properties = schema.properties as Record<string, unknown> | undefined
  if (properties) {
    const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : [])
    for (const key of Object.keys(properties)) {
      if (!required.has(key)) out.push(`${path}.${key} is optional`)
      out.push(...strictViolations(properties[key], `${path}.${key}`))
    }
    if (schema.additionalProperties !== false) out.push(`${path} allows additional properties`)
  }
  if (schema.items) out.push(...strictViolations(schema.items, `${path}[]`))
  for (const branch of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(schema[branch])) (schema[branch] as unknown[]).forEach((sub, i) => out.push(...strictViolations(sub, `${path}.${branch}[${i}]`)))
  }
  return out
}
check('advice output schema is strict-mode compatible', strictViolations(zodSchema(adviceOutputSchema).jsonSchema).length === 0, strictViolations(zodSchema(adviceOutputSchema).jsonSchema))
check('review batch schema is strict-mode compatible', strictViolations(zodSchema(reviewBatchSchema).jsonSchema).length === 0, strictViolations(zodSchema(reviewBatchSchema).jsonSchema))
check('the detector catches an optional property', strictViolations({ type: 'object', properties: { a: { type: 'string' } }, required: [], additionalProperties: false }).length === 1)
check('a stored plan without groups still parses, a model answer must carry them', (() => {
  const base = { headline: 'h', coaching: [], actions: [{ title: 't', change: 'c', target: 'prompt', covers: 1, examples: [1], priority: 'now', stars: 3, message: 'm' }] }
  const withGroups = { ...base, actions: [{ ...base.actions[0], groups: ['prompt|wrong_tone'] }] }
  return adviceSchema.safeParse(base).success && adviceOutputSchema.safeParse(base).success === false && adviceOutputSchema.safeParse(withGroups).success
})())

// --- coaching: every agent_training group of the period is one solvable item ---
const withHabits = [
  ...keyed,
  { id: 10, key: 'agent_training|agent_preference', createdAt: '2026-10-06T08:00:00.000Z', solvedAt: null },
  { id: 11, key: 'agent_training|outside_info', createdAt: '2026-10-08T07:00:00.000Z', solvedAt: null },
  { id: 12, key: 'agent_training|made_up_cause', createdAt: '2026-10-08T07:30:00.000Z', solvedAt: null }, // a key outside the enums must be ignored
]
const coaching = coachingSends(withHabits, period)
check('coaching covers only agent_training sends with known causes', JSON.stringify(coaching.keys) === JSON.stringify(['agent_training|agent_preference', 'agent_training|outside_info']) && JSON.stringify(coaching.toSolve) === JSON.stringify([10, 11]))
check('coaching reads unsolved while a period send is open', coaching.inPlan === 1 && coaching.solved === false)
check('coaching with no agent_training send has nothing to mark', coachingSends(keyed, period).keys.length === 0 && coachingSends(keyed, period).toSolve.length === 0)

// --- a shipped fix: solved from the moment it went live, whatever a click did ---
const LIVE = '2026-10-08T13:04:10.000Z'
const REF = 'plan:11:0'
const aroundPublish: KeyedSend[] = [
  { id: 1, key: 'prompt|draft_wrong', createdAt: '2026-10-07T12:00:00.000Z', solvedAt: null }, // before, open -> mark
  { id: 2, key: 'prompt|draft_wrong', createdAt: '2026-10-08T10:00:00.000Z', solvedAt: '2026-10-08T14:37:00.000Z', solvedRef: REF }, // before, the owner's click -> re-stamped to the live time
  { id: 3, key: 'prompt|draft_wrong', createdAt: '2026-10-08T11:00:00.000Z', solvedAt: '2026-10-08T12:00:00.000Z', solvedRef: null }, // before, solved on its card -> untouched
  { id: 4, key: 'prompt|draft_wrong', createdAt: '2026-10-08T13:30:00.000Z', solvedAt: '2026-10-08T14:37:00.000Z', solvedRef: REF }, // after, the owner's click -> reopened: a new scenario
  { id: 5, key: 'prompt|draft_wrong', createdAt: '2026-10-08T14:50:00.000Z', solvedAt: null }, // after, open -> untouched, counts as since
  { id: 6, key: 'prompt|draft_wrong', createdAt: '2026-10-08T14:55:00.000Z', solvedAt: '2026-10-08T15:00:00.000Z', solvedRef: null }, // after, solved on its card -> untouched
  { id: 7, key: 'catalogue|draft_wrong', createdAt: '2026-10-08T12:00:00.000Z', solvedAt: null }, // another group -> not covered at all
  { id: 8, key: 'prompt|draft_wrong', createdAt: LIVE, solvedAt: null }, // sent at the very moment -> before (inclusive)
]
const promptOnly = aroundPublish.filter((send) => send.key === 'prompt|draft_wrong')
const split = partitionForFix(promptOnly, REF, LIVE)
check('a fix marks the open and click-marked sends from before it went live, inclusive', JSON.stringify(split.mark) === JSON.stringify([1, 2, 8]), split)
check('a fix reopens only what the same click marked after it went live', JSON.stringify(split.reopen) === JSON.stringify([4]), split)
check('sends solved on their own card are never touched by a fix', !split.mark.includes(3) && !split.reopen.includes(6))
const afterApply: KeyedSend[] = aroundPublish.map((send) => (split.mark.includes(send.id) ? { ...send, solvedAt: LIVE, solvedRef: REF } : split.reopen.includes(send.id) ? { ...send, solvedAt: null, solvedRef: null } : send))
const fixed = actionSends({ groups: ['prompt|draft_wrong'], examples: [] }, afterApply, { fromAt: '2026-10-05T00:00:00.000Z', toAt: '2026-10-08T14:35:00.000Z' }, LIVE)
// In the plan's period: 1, 2, 3, 4 and 8 (5 and 6 came after the plan was written); 4 is open again, so the period alone would not call it solved.
check('with a fix the action reads solved as of the live time even while later sends are open', fixed.solved === true && fixed.solvedAt === LIVE && fixed.inPlan === 5 && fixed.inPlanSolved === 4, fixed)
check('since counts the open sends after the live time - the new scenarios', fixed.since === 2 && fixed.toSolve.length === 0)
const unfixed = actionSends({ groups: ['prompt|draft_wrong'], examples: [] }, afterApply, { fromAt: '2026-10-05T00:00:00.000Z', toAt: '2026-10-08T14:35:00.000Z' })
check('without the fix the same sends read as an open action', unfixed.solved === false && unfixed.toSolve.length === 2)
check('plan refs round-trip', JSON.stringify(parsePlanActionRef(planActionRef(11, 0))) === JSON.stringify({ reportId: 11, item: 0 }) && JSON.stringify(parsePlanActionRef(planActionRef(11, 'coaching'))) === JSON.stringify({ reportId: 11, item: 'coaching' }))
check('a ref that is not a plan action is refused', parsePlanActionRef('plan:11') === null && parsePlanActionRef('row:5') === null && parsePlanActionRef('plan:x:0') === null)
check('every shipped fix names a real plan action ref once, with a valid live time when given', SHIPPED_FIXES.every((fix) => parsePlanActionRef(fix.ref) !== null && fix.note.trim().length > 0 && (fix.liveAt === undefined || !Number.isNaN(Date.parse(fix.liveAt)))) && new Set(SHIPPED_FIXES.map((fix) => fix.ref)).size === SHIPPED_FIXES.length)

console.log(`${passes} passed, ${failures} failed`)
if (failures) process.exit(1)
