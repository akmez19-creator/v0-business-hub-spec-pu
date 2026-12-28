/**
 * Normalises Messenger conversations and WhatsApp contacts into one shape so
 * a single list can sort and filter across both channels.
 *
 * The two APIs disagree on almost everything - Messenger has page-scoped ids
 * and a `customer` object, WhatsApp has phone numbers and ad attribution - so
 * the merge happens here rather than being smeared through the UI.
 */

import { deriveStage, STAGE_PRIORITY, type LeadStage } from './stage'
import { closesThread } from './acknowledgement'
import type { ThreadMark } from './thread-marks'
import type { ThreadStar } from './thread-stars'
import type { CallRecord } from './call-list'
import { isOrderConfirmationMessage } from './assist-prompt'
import { whatsappConversationKey } from './whatsapp-identity'
import { explicitRiderEnquiry } from '../recruitment/rider-intent'

export type UnifiedChannel = 'messenger' | 'whatsapp' | 'comment'

export type UnifiedThread = {
  /** Unique across channels: the channel prefix prevents id collisions. */
  key: string
  channel: UnifiedChannel
  /** Recruitment owns the current exchange. The same contact may return to sales. */
  recruitment?: boolean
  recruitmentAnswered?: boolean
  /** Show potential customer requests to people while keeping sales automation off. */
  recruitmentCustomerReview?: boolean
  /** Sort uncertain application events after customers. Never hide them or infer ownership. */
  recruitmentContext?: boolean
  /** Display only. Never authorise a reply or identify an applicant from these hints. */
  jobAdReview?: boolean
  jobAdFollowup?: boolean
  jobAdFinished?: boolean
  /** Public job questions have their own queue and manual reply path. */
  jobAdComment?: boolean
  jobCommentAnswered?: boolean
  commentHidden?: boolean
  /** Native id, used to preselect the thread in its own channel view. */
  nativeId: string
  commentPostId?: string
  name: string
  snippet: string
  /** ISO timestamp of the last activity, or null when never contacted. */
  updatedAt: string | null
  unreadCount: number
  /** True once the 24h free-form reply window has closed. */
  outsideWindow: boolean
  /** Which business this came to - Page name, or WhatsApp display number. */
  source: string
  /**
   * Owning Page for Messenger, or the server-confirmed business mapping for WhatsApp.
   * WhatsApp sends still use phoneNumberId, never this Page mapping.
   */
  pageId: string | null
  phoneNumberId?: string | null
  canSend?: boolean
  unreadStateKnown?: boolean
  /** Additional provider copies never establish complete canonical history. */
  additionalCopyCount?: number
  additionalCopiesOnly?: boolean
  /**
   * Who to address a reply to: the PSID on Messenger, the wa_id on WhatsApp,
   * the comment id on a comment. Null when the channel gave us no addressable
   * id, in which case the UI must not offer a reply box.
   */
  recipientId: string | null
  /** The LATEST ad they clicked (Messenger via the page webhook, WhatsApp via the referral). */
  adId: string | null
  adName: string | null
  /** When the latest ad was clicked, so the UI can say "today" vs "in September". */
  adClickedAt?: string | null
  /** Every distinct ad they clicked, newest first, with the product each sold. */
  adHistory?: ThreadAdClick[]

  /** Display label for what they are asking about. */
  product: string | null
  /** Canonical catalogue id, when the label resolved to a real product. */
  productId: string | null
  productCategory: string | null
  /** How the product was established - drives how confidently it is shown. */
  productSource: 'ad' | 'comment' | null
  campaignId: string | null
  campaignName: string | null
  /** True when the ad behind this lead is still running. */
  campaignActive: boolean
  /** Triage bucket. Derived, never stored - see lib/inbox/stage.ts. */
  stage: LeadStage
  messageCount: number
  /**
   * Marked Done in Meta Business Suite and nothing newer has arrived since.
   * A done chat is never "waiting", however the last message reads.
   */
  done?: { at: string } | null
  /**
   * The customer spoke last but only to say "Okay" / "Thank you" / 👍 after a
   * reply from the team. Nobody is waiting; see lib/inbox/acknowledgement.ts.
   */
  closingAck?: boolean
  /** Agent-set outcome, effective until the customer writes again. Merged client-side. */
  mark?: ThreadMark | null
  /** Escalation flag with the agent's written explanation. Merged client-side. */
  star?: ThreadStar | null
  /** Outcome of the last phone call to this lead (WhatsApp To call list). Merged client-side. */
  call?: CallRecord | null
  /** WhatsApp: our last message was the order confirmation - booked, nothing left to chase by phone. */
  orderConfirmedLast?: boolean
  /** WhatsApp: a non-cancelled delivery exists on this number around the enquiry - already a client, the rider calls. */
  orderOnFile?: boolean
  /** WhatsApp: the customer only sent Meta's prefilled ad-click greeting - a tap, not an enquiry. */
  adClickOnly?: boolean
  /**
   * WhatsApp only: Meta's record says the customer spoke last, but the phone
   * (GREEN-API) saw a later outgoing message. Someone answered from the
   * handset, so this chat is not waiting.
   */
  answeredByPhone?: boolean
  /** Where "who spoke last" came from, so the UI can say it honestly. */
  lastReplyBasis?: 'meta' | 'phone' | 'business-suite-done'
}

function attribution(
  row: AttributedRow,
  updatedAt: string | null,
  productSource: 'ad' | 'comment' | null,
) {
  const messageCount = row.messageCount ?? 0
  return {
    product: row.product ?? null,
    productId: row.productId ?? null,
    productCategory: row.productCategory ?? null,
    productSource,
    campaignId: row.campaignId ?? null,
    campaignName: row.campaignName ?? null,
    campaignActive: row.campaignActive ?? false,
    messageCount,
    stage: deriveStage({
      messageCount,
      lastFromCustomer: row.lastFromCustomer ?? false,
      lastMessageAt: updatedAt,
    }),
  }
}

export type SortKey = 'triage' | 'recent' | 'oldest' | 'unread' | 'name'
export type ChannelFilter = 'all' | UnifiedChannel
/** 'ads' means any ad-sourced thread; any other string is a specific ad id. */
export type AdFilter = 'all' | 'ads' | string

export type ThreadAdClick = {
  adId: string
  adName: string | null
  clickedAt: string
  product: string | null
  productId: string | null
}

/** Attribution fields the API attaches to every channel row alike. */
type AttributedRow = {
  jobAdReview?: boolean
  jobAdFollowup?: boolean
  jobAdFinished?: boolean
  jobAdCorrection?: boolean
  jobAdPrompt?: boolean
  adClickedAt?: string | null
  adHistory?: ThreadAdClick[]
  product?: string | null
  productId?: string | null
  productCategory?: string | null
  campaignId?: string | null
  campaignName?: string | null
  campaignActive?: boolean
  messageCount?: number
  lastFromCustomer?: boolean
  /** Text of our newest message, so a short "Yes" can be read against the question it answers. Null when unknown. */
  lastOutboundText?: string | null
}

export type MessengerRow = AttributedRow & {
  id: string
  recruitment?: boolean
  recruitmentAnswered?: boolean
  recruitmentCustomerReview?: boolean
  recruitmentContext?: boolean
  recruitmentClosingAck?: boolean
  snippet?: string
  updatedTime?: string
  unreadCount?: number
  customer?: { id?: string; name?: string } | null
  outsideWindow?: boolean
  pageId?: string
  pageName?: string
  adId?: string | null
  adName?: string | null
  productSource?: 'ad-click' | 'comment' | null
  doneAt?: string | null
}

const knownTime = (value: string | null | undefined) => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : Number.NEGATIVE_INFINITY

/**
 * Done holds only until something newer arrives - Business Suite reopens the
 * chat the same way. Compared at whole seconds: Graph reports the Done folder's
 * `updated_time` without milliseconds while our message times keep them
 * (measured: 328 of 547 Done rows differed by under a second, none for real).
 */
export function effectiveDone(doneAt: string | null | undefined, updatedAt: string | null): { at: string } | null {
  if (!doneAt || !Number.isFinite(Date.parse(doneAt))) return null
  const seconds = (value: string | null) => Math.floor(knownTime(value) / 1000)
  return seconds(doneAt) >= seconds(updatedAt) ? { at: doneAt } : null
}

export type WhatsAppRow = AttributedRow & {
  waId: string
  recruitment?: boolean
  recruitmentAnswered?: boolean
  recruitmentCustomerReview?: boolean
  recruitmentContext?: boolean
  recruitmentClosingAck?: boolean
  customerTextCount?: number
  orderOnFileAt?: string | null
  phoneNumberId?: string | null
  pageId?: string | null
  businessName?: string | null
  canSend?: boolean
  unreadStateKnown?: boolean
  profileName?: string | null
  lastSnippet?: string | null
  lastMessageAt?: string | null
  unreadCount?: number
  outsideWindow?: boolean
  displayPhone?: string | null
  firstAdId?: string | null
  firstAdName?: string | null
  firstAdHeadline?: string | null
  firstAdAt?: string | null
  latestAdId?: string | null
  latestAdName?: string | null
  latestAdAt?: string | null
}

// A server hint belongs only to the latest private message. Never change
// the Sales flags, the message direction or the stored product attribution.
function jobDisplay(c: MessengerRow | WhatsAppRow) {
  if (c.lastFromCustomer!==true || c.recruitmentAnswered || c.recruitmentClosingAck ||
      ('waId' in c && c.orderOnFileAt) ||
      [c.jobAdReview,c.jobAdFollowup,c.jobAdFinished].filter(flag=>flag===true).length!==1) return {}
  const text=('waId' in c ? c.lastSnippet : c.snippet) ?? ''
  if (c.jobAdCorrection) {
    return c.jobAdFollowup && !c.recruitmentCustomerReview && !c.jobAdPrompt && explicitRiderEnquiry(text)
      ? {jobAdFollowup:true} : {}
  }
  if (c.productId || c.product?.trim() && !/^apply now$/i.test(c.product.trim())) return {}
  if (c.recruitmentCustomerReview || c.jobAdPrompt)
    return c.jobAdReview && c.recruitment && c.recruitmentCustomerReview && c.jobAdPrompt &&
      /\bapply\s+now\b/i.test(text) ? {jobAdReview:true} : {}
  if (c.jobAdFinished) return text.trim() && !/[?？]/u.test(text) ? {jobAdFinished:true} : {}
  if (c.recruitment) return {}
  return c.jobAdReview ? {jobAdReview:true} : {jobAdFollowup:true}
}

export function fromMessenger(c: MessengerRow): UnifiedThread {
  const updatedAt = c.updatedTime ?? null
  const done = effectiveDone(c.doneAt, updatedAt)
  return {
    done,
    closingAck: c.recruitment === true ? c.recruitmentClosingAck === true
      : !done && c.lastFromCustomer === true && (c.messageCount ?? 0) > 1 && closesThread(c.snippet, c.lastOutboundText),
    lastReplyBasis: done ? 'business-suite-done' : 'meta',
    key: `messenger:${c.id}`,
    channel: 'messenger',
    ...(c.recruitment === true ? { recruitment: true, recruitmentAnswered: c.recruitmentAnswered === true } : {}),
    ...(c.recruitment && c.recruitmentCustomerReview ? { recruitmentCustomerReview: true } : {}),
    ...(c.recruitmentContext && !c.recruitment ? { recruitmentContext: true } : {}),
    ...jobDisplay(c),
    nativeId: c.id,
    name: c.customer?.name?.trim() || 'Facebook user',
    snippet: c.snippet ?? '',
    updatedAt,
    unreadCount: c.unreadCount ?? 0,
    outsideWindow: c.outsideWindow ?? false,
    source: c.pageName ?? 'Page',
    pageId: c.pageId ?? null,
    recipientId: c.customer?.id ?? null,
    // Populated from the page webhook (messenger_ad_refs). Null on every
    // thread that predates the subscription - Graph cannot backfill it.
    adId: c.adId ?? null,
    adName: c.adName ?? null,
    adClickedAt: c.adClickedAt ?? null,
    adHistory: c.adHistory ?? [],
    ...attribution(done ? { ...c, lastFromCustomer: false } : c, updatedAt, c.product ? 'ad' : null),
  }
}

export function fromWhatsApp(c: WhatsAppRow): UnifiedThread {
  // Meta is the only record. A reply typed on the handset still comes back as an
  // outgoing status receipt, so "who spoke last" is read from the Meta row alone.
  const updatedAt = c.lastMessageAt ?? null
  const lastFromCustomer = c.lastFromCustomer ?? false
  return {
    answeredByPhone: false,
    closingAck: c.recruitment === true ? c.recruitmentClosingAck === true
      : lastFromCustomer && (c.messageCount ?? 0) > 1 && closesThread(c.lastSnippet, c.lastOutboundText),
    orderConfirmedLast: !lastFromCustomer && isOrderConfirmationMessage(c.lastOutboundText),
    orderOnFile: Boolean(c.orderOnFileAt),
    adClickOnly: c.customerTextCount === 0,
    lastReplyBasis: 'meta',
    key: whatsappConversationKey(c),
    channel: 'whatsapp',
    ...(c.recruitment === true ? { recruitment: true, recruitmentAnswered: c.recruitmentAnswered === true } : {}),
    ...(c.recruitment && c.recruitmentCustomerReview ? { recruitmentCustomerReview: true } : {}),
    ...(c.recruitmentContext && !c.recruitment ? { recruitmentContext: true } : {}),
    ...jobDisplay(c),
    nativeId: c.waId,
    name: c.profileName?.trim() || c.waId,
    snippet: c.lastSnippet ?? '',
    updatedAt,
    unreadCount: c.unreadCount ?? 0,
    outsideWindow: c.outsideWindow ?? false,
    source: [c.businessName, c.displayPhone].filter(Boolean).join(' · ') || (c.phoneNumberId ? 'WhatsApp business number ' + c.phoneNumberId : 'WhatsApp · business number unconfirmed'),
    pageId: c.pageId ?? null,
    phoneNumberId: c.phoneNumberId ?? null,
    canSend: c.canSend,
    unreadStateKnown: c.unreadStateKnown,
    recipientId: c.waId,
    // The thread is about the ad they clicked LAST; the first one lives in adHistory.
    adId: c.latestAdId ?? c.firstAdId ?? null,
    // The headline Meta sends is the PAGE name on every ad, so it is only a
    // last resort - never preferred over the resolved ad name.
    adName: (c.latestAdId && c.latestAdId !== c.firstAdId ? c.latestAdName : c.latestAdName ?? c.firstAdName) ?? c.firstAdHeadline ?? null,
    adClickedAt: c.latestAdAt ?? c.firstAdAt ?? null,
    adHistory: c.adHistory ?? [],
    ...attribution({ ...c, lastFromCustomer }, updatedAt, c.product ? 'ad' : null),
  }
}

export type CommentRow = AttributedRow & {
  id: string
  jobAdComment?: boolean
  jobCommentAnswered?: boolean
  hidden?: boolean
  postId?: string
  message?: string | null
  createdTime?: string | null
  authorName?: string | null
  pageId?: string | null
  pageName?: string | null
  /** True when the page has not replied to this comment. */
  needsReply?: boolean
}

/**
 * Comments are leads too - and they have the best product coverage of any
 * channel (602/603 resolve), because a comment is physically attached to the
 * post an ad promotes. Meta withholds the commenter's name on public comments,
 * so the product is often the only identifying detail the row carries.
 */
export function fromComment(c: CommentRow): UnifiedThread {
  const updatedAt = c.createdTime ?? null
  const jobCheck = c.jobAdReview === true && !c.jobAdComment && !c.productId
  const needsReply = c.jobAdComment === true || jobCheck ? c.jobCommentAnswered !== true && !c.hidden : c.needsReply
  return {
    key: `comment:${c.id}`,
    channel: 'comment',
    ...(c.jobAdComment === true ? { jobAdComment: true, jobCommentAnswered: c.jobCommentAnswered === true, commentHidden: c.hidden === true } : {}),
    ...(jobCheck ? { jobAdReview: true, jobCommentAnswered: c.jobCommentAnswered === true, commentHidden: c.hidden === true } : {}),
    nativeId: c.id,
    commentPostId: c.postId,
    name: c.authorName?.trim() || 'Facebook user',
    snippet: c.message ?? '',
    updatedAt,
    unreadCount: needsReply ? 1 : 0,
    // Comment replies have no 24h window the way messaging does.
    outsideWindow: false,
    source: c.pageName ?? 'Page',
    pageId: c.pageId ?? null,
    // A comment is replied to by its own id, not by addressing the author.
    recipientId: c.id,
    // A comment belongs to a POST, not to one specific ad, so there is no
    // single ad id to show. Campaign context still comes through attribution.
    adId: null,
    adName: null,
    ...attribution(
      { ...c, messageCount: 1, lastFromCustomer: needsReply ?? true },
      updatedAt,
      'comment',
    ),
  }
}

const time = (t: string | null) => (t ? new Date(t).getTime() : 0)

export function sortThreads(rows: UnifiedThread[], key: SortKey): UnifiedThread[] {
  const out = [...rows]
  switch (key) {
    case 'triage':
      // What needs a human first: awaiting > new > active > dormant, and
      // inside a stage the ones that have waited longest.
      return out.sort(
        (a, b) =>
          STAGE_PRIORITY[a.stage] - STAGE_PRIORITY[b.stage] ||
          (time(a.updatedAt) || Infinity) - (time(b.updatedAt) || Infinity),
      )
    case 'oldest':
      // Threads never replied to sink to the bottom rather than jumping to the
      // top, which is what a naive ascending sort on 0 would do.
      return out.sort((a, b) => (time(a.updatedAt) || Infinity) - (time(b.updatedAt) || Infinity))
    case 'unread':
      // Unread first, then most recent inside each group.
      return out.sort(
        (a, b) => b.unreadCount - a.unreadCount || time(b.updatedAt) - time(a.updatedAt),
      )
    case 'name':
      return out.sort((a, b) => a.name.localeCompare(b.name))
    default:
      return out.sort((a, b) => time(b.updatedAt) - time(a.updatedAt))
  }
}

export function isJobComment(row: Partial<Pick<UnifiedThread, 'channel' | 'jobAdComment'>>) {
  return row.channel === 'comment' && row.jobAdComment === true
}

/** A past ad or snippet alone must never hide a customer. Only accept the
 * verified server flag specific to the current channel. */
export function isClientThread(row: Partial<Pick<UnifiedThread, 'channel' | 'recruitment' | 'jobAdComment' | 'jobAdReview'>>) {
  return row.channel === 'comment' ? !isJobComment(row) && row.jobAdReview !== true : row.recruitment !== true
}

/** Staff still need to see unanswered applicants. Never use this broader
 * visibility check to authorise sales drafts, automation or orders. */
export function isLeadVisible(row: Partial<Pick<UnifiedThread, 'channel' | 'recruitment' | 'recruitmentAnswered' | 'jobAdComment' | 'jobCommentAnswered' | 'commentHidden' | 'jobAdReview'>>) {
  if (isJobComment(row) || (row.channel === 'comment' && row.jobAdReview)) return !row.commentHidden && row.jobCommentAnswered !== true
  return isClientThread(row) || row.recruitmentAnswered !== true
}

export function filterThreads(
  rows: UnifiedThread[],
  opts: {
    channel: ChannelFilter
    ad: AdFilter
    unreadOnly: boolean
    jobComments?: boolean
    query: string
    /** Empty set means "no stage filter", not "hide everything". */
    stages?: Set<LeadStage>
    product?: string | 'all'
    campaign?: string | 'all'
    liveOnly?: boolean
  },
  ): UnifiedThread[] {
  const words = searchWords(opts.query)
  return rows.filter((r) => {
    if (opts.jobComments ? !isJobComment(r) : !isLeadVisible(r)) return false
    if (opts.channel !== 'all' && r.channel !== opts.channel) return false
    if (opts.unreadOnly && r.unreadCount === 0) return false
    if (opts.ad === 'ads' && !r.adId) return false
    if (opts.ad !== 'all' && opts.ad !== 'ads' && r.adId !== opts.ad) return false
    if (opts.stages?.size && !opts.stages.has(r.stage)) return false
    if (opts.liveOnly && !r.campaignActive) return false
    if (opts.campaign && opts.campaign !== 'all' && r.campaignId !== opts.campaign) return false
    if (opts.product && opts.product !== 'all') {
      // Match on catalogue id when we have one, else the raw label, so
      // unmatched products stay filterable.
      const key = r.productId ?? r.product
      if (key !== opts.product) return false
    }
  if (!words.length) return true
  const haystack = searchText(
  r.name, r.snippet, r.source, r.adName, r.product, r.campaignName, r.adId,
  !isClientThread(r) || r.jobAdFollowup || r.jobAdReview || r.jobAdFinished ? 'recruitment' : null,
  )
  // The phone is searched on digits alone so "5250 1972", "+230 5250 1972"
  // and "23052501972" all reach the same WhatsApp thread.
  const digits = r.channel === 'whatsapp' ? (r.recipientId ?? r.nativeId).replace(/\D/g, '') : ''
  return words.every((w) => haystack.includes(w) || matchesPhone(w, digits))
  })
  }

/**
 * The threads behind a delivery row ("View client messages" on All Deliveries).
 *
 * A delivery knows the customer's phones and name, never the Messenger id, so
 * the phones are tried first (WhatsApp threads carry them; Messenger ones do
 * not) and the name is the fallback for Messenger buyers. Every contact on
 * the row is tried: contact_1 is sometimes our own business line copied from
 * the thread header, with the real customer in contact_2. Newest thread first
 * so the one that gets opened is the live conversation, not a 2024 enquiry.
 * Returns which field matched so the caller can put that word in the search
 * box and the queue shows exactly the threads that were found.
 */
export function findCustomerThreads(
  rows: UnifiedThread[],
  customer: { phones?: (string | null | undefined)[]; name?: string | null },
): { threads: UnifiedThread[]; matchedOn: 'phone' | 'name' | null; query: string } {
  const needles = phoneNeedles(customer.phones ?? [])
  for (const needle of needles) {
    const threads = rows.filter((r) => {
      if (r.channel !== 'whatsapp' || !isClientThread(r)) return false
      const digits = (r.recipientId ?? r.nativeId).replace(/\D/g, '')
      return digits.endsWith(needle)
    })
    if (threads.length) return { threads: newestFirst(threads), matchedOn: 'phone', query: needle }
  }
  const name = foldText(customer.name ?? '')
  if (name) {
    const threads = rows.filter((r) => isClientThread(r) && foldText(r.name) === name)
    if (threads.length) return { threads: newestFirst(threads), matchedOn: 'name', query: customer.name!.trim() }
  }
  return { threads: [], matchedOn: null, query: needles[0] ?? (customer.name ?? '').trim() }
}

/** Legacy order links can refer to a customer whose current messages belong to
 * Recruitment. Never use a name, a partial phone match or a choice of business
 * numbers to open such a chat. This lookup is separate from Lead Desk search. */
export function exactOrderThread(rows: UnifiedThread[], phones: string[]) {
  const digits = (s: string) => s.replace(/\D/g, '').replace(/^00/, '').replace(/^230(?=\d{8}$)/, '')
  const numbers = new Set(phones.map(digits).filter(value => /^\d{8,15}$/.test(value)))
  const matches = rows.filter(row => row.channel === 'whatsapp' && row.recruitment &&
    row.phoneNumberId && row.recipientId && numbers.has(digits(row.recipientId)))
  return matches.length === 1 ? matches[0] : null
}

/**
 * Local Mauritian numbers are 8 digits; a stored "+230 5250 0684" and a
 * WhatsApp waId "23052500684" must meet, so each phone becomes its last 7
 * digits. Anything shorter is not a phone and is dropped.
 */
export function phoneNeedles(phones: (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const raw of phones) {
    const digits = (raw ?? '').replace(/\D/g, '')
    const needle = digits.length > 7 ? digits.slice(-7) : digits
    if (needle.length >= 7 && !out.includes(needle)) out.push(needle)
  }
  return out
}

function newestFirst(rows: UnifiedThread[]): UnifiedThread[] {
  return [...rows].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
}

/** A word made only of digits and phone punctuation ("+230", "5250-1972") is compared on its digits. */
export function matchesPhone(word: string, digits: string): boolean {
  if (!digits || !/^[+()./-]*\d[\d+()./-]*$/.test(word)) return false
  return digits.includes(word.replace(/\D/g, ''))
}

/**
 * Splits a search box value into words that are compared the way a person
 * reads them: case-folded, accent-folded, and with runs of whitespace treated
 * as one space. WhatsApp profile names arrive as the customer typed them -
 * "V  GOWREESUNKER" with two spaces reached us and a one-space search found
 * nothing while Business Suite, which collapses whitespace on screen, showed
 * the name as expected.
 */
export function searchWords(query: string): string[] {
  return foldText(query).split(' ').filter(Boolean)
}

export function searchText(...parts: Array<string | null | undefined>): string {
  return foldText(parts.filter(Boolean).join(' '))
}

function foldText(value: string): string {
  return value
  .normalize('NFKD')
  .replace(/\p{M}/gu, '')
  .toLowerCase()
  .replace(/\s+/g, ' ')
  .trim()
}

/** Distinct products present, busiest first. Keyed by catalogue id when known. */
export function productOptions(
  rows: UnifiedThread[],
): { key: string; name: string; category: string | null; count: number }[] {
  const map = new Map<string, { key: string; name: string; category: string | null; count: number }>()
  for (const r of rows) {
    if (!r.product) continue
    const key = r.productId ?? r.product
    const entry = map.get(key) ?? {
      key,
      name: r.product,
      category: r.productCategory,
      count: 0,
    }
    entry.count += 1
    map.set(key, entry)
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

/** Distinct campaigns present, busiest first. */
export function campaignOptions(
  rows: UnifiedThread[],
): { id: string; name: string; active: boolean; count: number }[] {
  const map = new Map<string, { id: string; name: string; active: boolean; count: number }>()
  for (const r of rows) {
    if (!r.campaignId) continue
    const entry = map.get(r.campaignId) ?? {
      id: r.campaignId,
      name: r.campaignName ?? r.campaignId,
      active: false,
      count: 0,
    }
    entry.count += 1
    // A campaign counts as live if any lead under it came from a running ad.
    entry.active = entry.active || r.campaignActive
    map.set(r.campaignId, entry)
  }
  return [...map.values()].sort((a, b) => b.count - a.count)
}

/** How many threads sit in each stage, for the triage counters. */
export function stageCounts(rows: UnifiedThread[]): Record<LeadStage, number> {
  const counts: Record<LeadStage, number> = { awaiting: 0, new: 0, active: 0, dormant: 0 }
  for (const r of rows) counts[r.stage] += 1
  return counts
}

/** Distinct ads present in the data, busiest first, for the ad picker. */
export function adOptions(rows: UnifiedThread[]): { id: string; name: string; count: number }[] {
  const map = new Map<string, { id: string; name: string; count: number }>()
  for (const r of rows) {
    if (!r.adId) continue
    const entry = map.get(r.adId) ?? { id: r.adId, name: r.adName ?? r.adId, count: 0 }
    entry.count += 1
    map.set(r.adId, entry)
  }
  return [...map.values()].sort((a, b) => b.count - a.count)
}
