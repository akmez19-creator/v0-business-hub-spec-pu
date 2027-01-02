/**
 * AI Agent: the AI drafts and sends like a human agent, under its own account,
 * through the same HTTP routes the composer calls. Nothing in the inbox's own
 * brain (ai-assist, the gate, Quick Order, the send routes) is touched; this
 * module only decides WHEN the draft those routes produce may go out by itself.
 *
 * Types and vocabulary shared by the runtime, the API route and the page.
 */
import { AUTOPILOT_BUSINESSES, type BusinessKey } from '@/lib/inbox-autopilot/contract'
import type { AuditedOrder } from '@/lib/inbox/reply-audit'

export type AgentMode = 'off' | 'watch' | 'live'
export type AgentChannel = 'messenger' | 'whatsapp' | 'comment'
export type BusinessCode = 'MBM' | 'DBM'

export const AGENT_MODES: readonly AgentMode[] = ['off', 'watch', 'live']
export const AGENT_CHANNELS: readonly AgentChannel[] = ['messenger', 'whatsapp', 'comment']

export const AI_AGENT_EMAIL = 'ai-agent@akmez.system'
export const AI_AGENT_NAME = 'AI Agent'

export type AgentBusiness = { code: BusinessCode; key: BusinessKey; name: string; pageId: string; phoneNumberId: string }

/** The two businesses the agent works for, reusing the autopilot's verified Page and number ids. */
export const AI_AGENT_BUSINESSES: readonly AgentBusiness[] = (Object.keys(AUTOPILOT_BUSINESSES) as BusinessKey[]).map((key) => ({
  key,
  code: AUTOPILOT_BUSINESSES[key].code,
  name: AUTOPILOT_BUSINESSES[key].name,
  pageId: AUTOPILOT_BUSINESSES[key].pageId,
  phoneNumberId: AUTOPILOT_BUSINESSES[key].phoneNumberId,
}))

export function isBusinessCode(value: unknown): value is BusinessCode {
  return AI_AGENT_BUSINESSES.some((b) => b.code === value)
}

/** Which business a thread belongs to: Messenger and comments by Page, WhatsApp by business number. */
export function businessOfThread(thread: { channel: AgentChannel; pageId: string | null; phoneNumberId?: string | null }): AgentBusiness | null {
  if (thread.channel === 'whatsapp') return AI_AGENT_BUSINESSES.find((b) => b.phoneNumberId === thread.phoneNumberId) ?? null
  return AI_AGENT_BUSINESSES.find((b) => b.pageId === thread.pageId) ?? null
}

/**
 * Why a draft stayed with the team. Every reason is stored on the action row
 * and shown to agents in plain words (HOLD_LABELS).
 */
export type HoldReason =
  | 'agent_has_it'
  | 'complaint_or_after_sales'
  | 'open_order_change'
  | 'product_unmatched'
  | 'sales_offer_unverified'
  | 'locality_unmatched'
  | 'unpriced'
  | 'spec_question'
  | 'attachment_unread'
  | 'no_draft'
  | 'standby_model'
  | 'confirmation_incomplete'
  | 'orders_off'
  | 'order_create_failed'
  | 'order_amend_failed'
  | 'paused_by_agent'
  | 'window_closed'
  | 'send_unavailable'
  | 'reply_rejected'

export const HOLD_REASONS: readonly HoldReason[] = [
  'agent_has_it', 'complaint_or_after_sales', 'open_order_change', 'product_unmatched', 'sales_offer_unverified', 'locality_unmatched', 'unpriced',
  'spec_question', 'attachment_unread', 'no_draft', 'standby_model', 'confirmation_incomplete', 'orders_off', 'order_create_failed',
  'order_amend_failed', 'paused_by_agent', 'window_closed', 'send_unavailable', 'reply_rejected',
]

export const HOLD_LABELS: Record<HoldReason, string> = {
  agent_has_it: 'an agent has it',
  complaint_or_after_sales: 'complaint or after-sales',
  open_order_change: 'open order on this number',
  product_unmatched: 'product unmatched',
  sales_offer_unverified: 'sales offer needs staff review',
  locality_unmatched: 'locality unmatched',
  unpriced: 'product has no price',
  spec_question: 'specification question',
  attachment_unread: 'photo or voice note unread',
  no_draft: 'no draft',
  standby_model: 'drafted by the standby model',
  confirmation_incomplete: 'confirmation incomplete',
  orders_off: 'orders switched off',
  order_create_failed: 'order not created',
  order_amend_failed: 'open order not updated (on a rider sheet, or refused)',
  paused_by_agent: 'paused by an agent',
  window_closed: '24h window closed',
  send_unavailable: 'channel cannot send',
  reply_rejected: 'reply failed our own checks',
}

/**
 * Conditions that pass for now and leave the message for the next pass. No row
 * is written: the agent on the thread, the hourly cap or a message that arrived
 * mid-draft are not verdicts on the draft.
 */
export type SkipReason = 'agent_present' | 'hands_off' | 'cap_reached' | 'claimed' | 'ad_pending' | 'context_changed' | 'escalated' | 'no_inbound' | 'provider_down' | 'meta_paused'

export type Decision = 'pending' | 'sent' | 'held' | 'watched' | 'failed'

export type AgentConfig = {
  business: BusinessCode
  mode: AgentMode
  channels: Record<AgentChannel, boolean>
  orders: boolean
  maxPerHour: number
  maxPerDay: number
  handsOffMinutes: number
  killedAt: string | null
  updatedAt: string | null
  updatedBy: string | null
}

/** Draft caps: 0 = unlimited (owner, 15 Oct 2026: "need to be unlimited" after MBM hit 1,000/day and 20 leads waited). */
export const CONFIG_LIMITS = { maxPerHour: [0, 100000], maxPerDay: [0, 1000000], handsOffMinutes: [0, 240] } as const
export const UNLIMITED = 0

/** Drafts the business may still make in the window: Infinity when the cap is 0. */
export function capRemaining(cap: number, used: number): number {
  return cap === UNLIMITED ? Number.POSITIVE_INFINITY : Math.max(0, cap - used)
}

export function defaultConfig(business: BusinessCode): AgentConfig {
  return { business, mode: 'off', channels: { messenger: true, whatsapp: true, comment: true }, orders: false, maxPerHour: 60, maxPerDay: 400, handsOffMinutes: 10, killedAt: null, updatedAt: null, updatedBy: null }
}

export type ConfigPatch = Partial<Pick<AgentConfig, 'mode' | 'channels' | 'orders' | 'maxPerHour' | 'maxPerDay' | 'handsOffMinutes'>>

export class AiAgentError extends Error {
  constructor(public code: string, public status = 400) { super(code) }
}

export function validateConfigPatch(patch: unknown): ConfigPatch {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new AiAgentError('invalid_config_patch')
  const p = patch as Record<string, unknown>
  const out: ConfigPatch = {}
  for (const key of Object.keys(p)) {
    if (!['mode', 'channels', 'orders', 'maxPerHour', 'maxPerDay', 'handsOffMinutes'].includes(key)) throw new AiAgentError('invalid_config_patch')
  }
  if (p.mode !== undefined) {
    if (!AGENT_MODES.includes(p.mode as AgentMode)) throw new AiAgentError('invalid_mode')
    out.mode = p.mode as AgentMode
  }
  if (p.channels !== undefined) {
    if (!p.channels || typeof p.channels !== 'object') throw new AiAgentError('invalid_channels')
    const c = p.channels as Record<string, unknown>
    const channels = {} as Record<AgentChannel, boolean>
    for (const channel of AGENT_CHANNELS) {
      if (typeof c[channel] !== 'boolean') throw new AiAgentError('invalid_channels')
      channels[channel] = c[channel] as boolean
    }
    out.channels = channels
  }
  if (p.orders !== undefined) {
    if (typeof p.orders !== 'boolean') throw new AiAgentError('invalid_orders')
    out.orders = p.orders
  }
  for (const key of ['maxPerHour', 'maxPerDay', 'handsOffMinutes'] as const) {
    if (p[key] === undefined) continue
    const [min, max] = CONFIG_LIMITS[key]
    const value = p[key]
    if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new AiAgentError(`invalid_${key}`)
    out[key] = value as number
  }
  return out
}

/** The order the AI agent will create (or would have, in Watch), as sent to /api/extension. */
export type OrderPlan = {
  customerName: string
  contact1: string
  contact2: string
  region: string
  productId: string
  products: string
  qty: number
  amount: number
  deliveryDate: string
  notes: string
  pageCode: BusinessCode
  adId: string | null
  /** An addition: the open order this row rides with (one drop, one total), as the panel's "Add to open order". */
  parentDeliveryId?: string | null
}

export type ActionFollowup = {
  checkedAt: string
  customerRepliedAt: string | null
  agentSteppedInAt: string | null
  agentName: string | null
  agentText: string | null
  /** Word overlap of the agent's send with the AI's reply (0-100); null before an agent spoke. */
  similarity: number | null
  /** Dice >= 40: the agent said what the AI said. */
  sameAsAi: boolean | null
  agentOrderAction: string | null
  agentOrder: AuditedOrder | null
}

export type ActionRow = {
  id: number
  createdAt: string
  decidedAt: string | null
  business: BusinessCode
  channel: AgentChannel
  threadKey: string
  customerName: string | null
  inboundMessageId: string
  inboundAt: string | null
  customerText: string | null
  decision: Decision
  reason: HoldReason | null
  reasonDetail: string | null
  replyText: string | null
  /** What the AI knew for this turn: the assist response's order fields and flags. */
  assist: AssistSnapshot | null
  order: OrderPlan | null
  deliveryId: string | null
  providerMessageId: string | null
  auditId: number | null
  followup: ActionFollowup | null
  flaggedAt: string | null
  flaggedBy: string | null
  flagNote: string | null
}

/** The part of the ai-assist answer worth keeping on the row (never the transcript). */
export type AssistSnapshot = {
  /** Server prefill only. Never a requested date or authority to book. */
  quoteDefaultDate?: string
  addition?: boolean
  deliveryPinCheck?: { state: 'needs_locality' | 'ready' | 'review' }
  /** The Sales wording approval used to reserve this one clarification. */
  liveWordingId?: string
  addressReview?: import('@/lib/inbox/address-review').AddressReview
  intent: string | null
  readyToOrder: boolean
  missing: string[]
  afterSales: boolean
  notice: string | null
  specGap: boolean
  unmatched: { product: string | null; locality: string | null } | null
  order: {
    customerName: string
    contact1: string
    contact2: string
    region: string
    productId: string | null
    productName: string
    qty: number
    amount: number
    deliveryDate: string
    salesType: string
    notes: string
  } | null
  servedBy: string | null
  error: string | null
  code: string | null
}

export type RunSummary = {
  trigger: string
  businesses: Partial<Record<BusinessCode, { mode: AgentMode; candidates: number; sent: number; watched: number; held: number; failed: number; skipped: Partial<Record<SkipReason, number>> }>>
  durationMs: number
  followupsChecked: number
}

export type RunRow = { id: number; startedAt: string; finishedAt: string | null; trigger: string; summary: RunSummary | null; error: string | null }

export type ThreadControl = { threadKey: string; paused: boolean; pausedBy: string | null; pausedByName?: string | null; pausedAt: string; note: string | null }

/** What the inbox shows beside its own data: the AI's recent holds and sends, keyed by thread. */
export type ThreadSignals = {
  /** Threads whose newest AI verdict is a hold: the queue chip "AI held · reason". */
  held: Record<string, { reason: HoldReason | null; detail: string | null; at: string }>
  /** AI sends per thread, newest first: the "AI Agent" bubble label and the line above the composer. */
  sent: Record<string, { id: number; at: string; providerMessageId: string | null; text: string | null }[]>
}

/** Where the AI answers by itself: its live channels per business, and how long a human's reply keeps it away. */
export type AiLiveMap = Record<BusinessCode, {
  channels: Record<AgentChannel, boolean>
  handsOffMs: number
  /**
   * The hourly or daily draft cap is used up: the AI skips every fresh message
   * of this business until the window rolls over (`cap_reached` in the run
   * summary), so the inbox must hand those leads to the team at once instead
   * of showing "AI answering" for three minutes on each. MEASURED 15 Oct 2026:
   * MBM reached its 1,000/day at 19:30 and 20 leads sat under the green chip.
   */
  capped?: boolean
}>

/** Everything the inbox is told about the AI Agent: its verdicts, where it is live, when it last ran. */
export type InboxAiView = ThreadSignals & {
  active: boolean; live: AiLiveMap; lastPassAt: string | null
  /** The re-attack ladder's last act per quiet thread (lib/inbox-autopilot/followup-signals.ts); absent when it could not load. */
  followups?: import('@/lib/inbox-autopilot/followup-signals').FollowupSignals
}

/** How long a presence heartbeat - a person holding the composer - keeps the AI off a thread. */
export const PRESENCE_WINDOW_MS = 2 * 60_000
/**
 * AI first: how long the inbox trusts a live AI to answer a fresh customer
 * message before the lead comes to the team anyway. Covers the p90 of
 * customer message -> AI verdict measured on 11-12 Oct (141s); a cron that
 * stops running hands every lead back after the same delay.
 */
export const AI_FIRST_GRACE_MS = 3 * 60_000
/** A customer message older than this is no longer answered by anyone from the queue. */
export const REPLY_WINDOW_MS = 24 * 60 * 60_000
/** Follow-ups are measured for this long after an action. */
export const FOLLOWUP_WINDOW_MS = 48 * 60 * 60_000
export const MAX_REPLY_CHARS = 2000
