import { isClientThread, isJobComment, isLeadVisible, type UnifiedThread } from '@/lib/inbox/unified'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { CALL_AFTER_MS, CALL_WINDOW_MS, callStillOpen } from '@/lib/inbox/call-list'

export type QueueView = 'all' | 'needs-reply-24h' | 'client-silent-24h' | 'needs-action' | 'client-silent' | 'closed' | 'unread' | 'starred' | 'to-call' | 'recruitment' | 'job-comments' | 'job-review'

/**
 * A WhatsApp lead who went quiet 24 h+ ago after our last message: Meta no
 * longer lets us text them (#131047), so the phone is the only channel left.
 * Stays on the list for 3 days, minus the calls already logged.
 */
export function needsCall(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone' | 'updatedAt' | 'call'> & Partial<Pick<UnifiedThread, 'channel' | 'orderConfirmedLast' | 'orderOnFile' | 'adClickOnly'>> & Outcome, now = Date.now()): boolean {
  if (row.channel !== 'whatsapp' || !isAwaitingCustomer(row)) return false
  // Already a client: an order is booked on this number (or our last message
  // confirmed one) - the rider calls, not the team.
  if (row.orderOnFile || row.orderConfirmedLast) return false
  // Only Meta's prefilled "Can I get more info on this?" ever came in: a tap
  // on the ad, often by mistake. Nothing was asked, so nobody rings them.
  if (row.adClickOnly) return false
  const at = row.updatedAt ? Date.parse(row.updatedAt) : Number.NaN
  if (!Number.isFinite(at)) return false
  const age = now - at
  return age >= CALL_AFTER_MS && age <= CALL_WINDOW_MS && callStillOpen(row.call, now)
}

type Outcome = Pick<UnifiedThread, 'done' | 'closingAck' | 'mark' | 'recruitment' | 'recruitmentAnswered' | 'recruitmentCustomerReview' | 'jobAdReview' | 'jobAdFollowup' | 'jobAdFinished' | 'jobAdComment' | 'jobCommentAnswered' | 'commentHidden'> & Partial<Pick<UnifiedThread, 'channel'>>

/** A direct link may open one matching conversation without inserting it into
 * customer lists or granting the same exception to the next selection. */
export function visibleSelection(thread: UnifiedThread | null, directKey: string | null, deliveryThreads?: readonly UnifiedThread[], view?: QueueView) {
  if (!thread || thread.key === directKey || deliveryThreads?.some(row => row.key === thread.key)) return thread
  if (view === 'recruitment') return privateRecruitmentWaiting(thread) ? thread : null
  if (view === 'job-review') return jobReviewWaiting(thread) ? thread : null
  if (view === 'needs-reply-24h' && (jobAdList(thread) || (!isClientThread(thread) && !manualCustomerReview(thread)))) return null
  return (view === 'job-comments' ? isJobComment(thread) : isLeadVisible(thread)) ? thread : null
}

// Display only. Preserve recency inside each group and leave search, AI,
// delivery lookups and every other view in their original order.
export function groupCustomerReplies(rows: UnifiedThread[], view: QueueView, query: string, aiOrDelivery: boolean) {
  if (view !== 'needs-reply-24h' || query.trim() || aiOrDelivery) return { rows, contextCount: 0 }
  const customers: UnifiedThread[] = []
  const uncertain: UnifiedThread[] = []
  for (const row of rows) {
    if (row.recruitmentContext === true && row.channel !== 'comment' && isClientThread(row)) uncertain.push(row)
    else customers.push(row)
  }
  return { rows: uncertain.length ? customers.concat(uncertain) : rows, contextCount: uncertain.length }
}

/** Public comments can still need a reply after the sales window. */
export function jobCommentWaiting(row: Outcome): boolean {
  return isJobComment(row) && isLeadVisible(row) && !row.mark
}

// This flag only changes where staff see a mixed exchange. Sales drafting,
// booking and automatic replies continue to require a customer-only thread.
export function manualCustomerReview(row: Outcome): boolean {
  return (row.channel === 'messenger' || row.channel === 'whatsapp')
    && row.recruitment === true && row.recruitmentCustomerReview === true
}

/** Manual Lead Desk visibility is broader than the shared sales AI queue. */
export function leadWaiting(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone'> & Outcome): boolean {
  const job=jobAdList(row)
  if (job==='finished') return false
  // A sales courtesy heuristic cannot close a verified application or a
  // question still in checks. Explicit staff outcomes still take priority.
  if (job) return isLeadVisible(row) && (row.stage==='awaiting' || row.stage==='new') &&
    !row.done && !row.mark && !row.answeredByPhone
  if (isClientThread(row)) return isWaitingOnUs(row)
  if (manualCustomerReview(row)) {
    return isLeadVisible(row) && (row.stage === 'awaiting' || row.stage === 'new') && !isClosed(row) && !row.answeredByPhone
  }
  // Older summaries may carry only the closing acknowledgement flag.
  return isLeadVisible(row) && !row.mark && !(row.recruitment && row.closingAck)
}

// Lead Desk display only. Do not use an ad label, a previous contact or
// a generic context hint as authority for rerouting or sending a message.
export function jobAdList(row: Outcome) {
  if (row.channel === 'comment') return row.jobAdReview && !row.jobAdComment && !row.commentHidden && !row.jobCommentAnswered ? 'job-review' : null
  if (row.channel !== 'whatsapp' && row.channel !== 'messenger') return null
  if (row.jobAdFinished) return !row.jobAdReview && !row.jobAdFollowup && !row.recruitmentCustomerReview ? 'finished' : null
  if (row.jobAdReview === true && !row.jobAdFollowup && (!row.recruitment || row.recruitmentCustomerReview)) return 'job-review'
  if (row.jobAdFollowup === true && !row.jobAdReview && !row.recruitmentCustomerReview) return 'recruitment'
  return null
}

export function jobReviewWaiting(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone'> & Outcome): boolean {
  return jobAdList(row) === 'job-review' && leadWaiting(row)
}

// Only a verified, exclusively private application belongs in Recruitment.
export function privateRecruitmentWaiting(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone'> & Outcome): boolean {
  const job=jobAdList(row)
  if (job) return job === 'recruitment' && leadWaiting(row)
  return (row.channel === 'messenger' || row.channel === 'whatsapp') && row.recruitment === true && !manualCustomerReview(row) && leadWaiting(row)
}

export function leadWaiting24h(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone' | 'updatedAt'> & Outcome, now = Date.now()): boolean {
  return !jobAdList(row) && (isClientThread(row) || manualCustomerReview(row)) && leadWaiting(row) && within(row, NEEDS_REPLY_WINDOW_MS, now)
}

/**
 * The exchange is over for now: Done in Business Suite, an agent marked it
 * (order confirmed / not interested / no reply needed), or the customer just
 * said "Okay"/"Thank you". None of these are waiting on anyone.
 */
export function isClosed(row: Outcome): boolean {
  return Boolean(row.done || row.mark || row.closingAck)
}

export const NEEDS_REPLY_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * A customer is waiting when they spoke last and nobody closed the chat:
 * not marked Done in Business Suite, not answered from the phone.
 */
export function isWaitingOnUs(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone'> & Outcome): boolean {
  return isClientThread(row) && (row.stage === 'awaiting' || row.stage === 'new') && !isClosed(row) && !row.answeredByPhone
}

/**
 * The opposite side of the same question: WE spoke last (from the app, Business
 * Suite or the phone) and the customer has not come back. Done chats are closed
 * on purpose and dormant ones are too old to chase.
 */
export function isAwaitingCustomer(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone'> & Partial<Pick<UnifiedThread, 'channel'>> & Outcome): boolean {
  if (!isClientThread(row) || isClosed(row) || row.stage === 'dormant') return false
  // A comment we answered is finished, not a chat waiting on a reply. The public
  // thread ends at our answer and anything further happens in Messenger, as its
  // own thread - so chasing the commenter here would chase nobody.
  if (row.channel === 'comment') return false
  return row.stage === 'active' || row.answeredByPhone === true
}

function within(row: Pick<UnifiedThread, 'updatedAt'>, windowMs: number, now: number): boolean {
  const at = row.updatedAt ? Date.parse(row.updatedAt) : Number.NaN
  return Number.isFinite(at) && now - at <= windowMs
}

/** Waiting, and their last message landed inside the reply window. */
export function needsReplyWithin(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone' | 'updatedAt'> & Outcome, windowMs: number, now = Date.now()): boolean {
  return isWaitingOnUs(row) && within(row, windowMs, now)
}

/** We replied inside the window and the customer has stayed silent since. */
export function clientSilentWithin(row: Pick<UnifiedThread, 'stage' | 'answeredByPhone' | 'updatedAt'> & Partial<Pick<UnifiedThread, 'channel'>> & Outcome, windowMs: number, now = Date.now()): boolean {
  return isAwaitingCustomer(row) && within(row, windowMs, now)
}
export type PresentedLeadMessage = LeadMessage & { status?: string | null; receiptOnly?: boolean; fromCopy?: boolean }

/** An event refreshes its current queue and visible transcript, never other customers. */
export function inboxInvalidationKeys(channels: ('messenger' | 'whatsapp')[], messengerListKey: string, visibleTranscriptKey: string | null): string[] {
  const keys = new Set<string>()
  if (channels.includes('messenger')) {
    keys.add(messengerListKey)
    if (visibleTranscriptKey?.startsWith('/api/inbox/messages?')) keys.add(visibleTranscriptKey)
  }
  if (channels.includes('whatsapp')) {
    keys.add('/api/inbox/whatsapp')
    if (visibleTranscriptKey?.startsWith('/api/inbox/whatsapp?waId=')) keys.add(visibleTranscriptKey)
  }
  return [...keys]
}

export function whatsappAcceptedWarning(result: { success: boolean; savedLocally?: boolean; warning?: string }): string | null {
  if (!result.success || (result.savedLocally !== false && !result.warning)) return null
  return result.warning?.trim() || 'WhatsApp accepted this message, but its local copy could not be saved yet. Do not resend; refresh the conversation shortly.'
}

export function latestActivityAt(timestamps: (string | null | undefined)[]): string | null {
  let latest: string | null = null
  let latestTime = Number.NEGATIVE_INFINITY
  for (const value of timestamps) {
    const timestamp = value ? Date.parse(value) : Number.NaN
    if (Number.isFinite(timestamp) && timestamp > latestTime) { latest = value!; latestTime = timestamp }
  }
  return latest
}

/** Views narrow the queue; every view lists the most recent activity first (owner's call, 15 Sep). */
export function newestConversations<T extends Pick<UnifiedThread, 'key' | 'updatedAt' | 'stage' | 'unreadCount' | 'answeredByPhone' | 'star' | 'call'> & Partial<Pick<UnifiedThread, 'channel'>> & Outcome>(rows: T[], view: QueueView, now = Date.now()): T[] {
  // To call: the oldest silence first - that lead is closest to falling off the 3-day list.
  if (view === 'to-call') {
    return rows.filter((r) => needsCall(r, now)).sort((a, b) => Date.parse(a.updatedAt ?? '') - Date.parse(b.updatedAt ?? ''))
  }
  // Starred = escalated by a person; newest star first, regardless of chat activity.
  if (view === 'starred') {
    return rows.filter((r) => r.star && isLeadVisible(r)).sort((a, b) => Date.parse(b.star!.starredAt) - Date.parse(a.star!.starredAt))
  }
  const timestamp = (value: string | null) => {
    const parsed = value ? Date.parse(value) : Number.NaN
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY
  }
  const keep = (row: T) => {
    if (view === 'job-comments') return isJobComment(row)
    if (view === 'recruitment') return privateRecruitmentWaiting(row)
    if (view === 'job-review') return jobReviewWaiting(row)
    if (!isLeadVisible(row)) return false
    if (view === 'all') return true
    // Unread follows the same 24h window as needs-reply. History recovery back-fills months of
    // messages nobody ever read, and an unread pile that deep is not a list an agent can work.
    // "All waiting - any age" stays unwindowed as the way back to the older ones.
    if (view === 'unread') return row.unreadCount > 0 && within(row, NEEDS_REPLY_WINDOW_MS, now)
    if (view === 'needs-reply-24h') return leadWaiting24h(row, now)
    if (view === 'client-silent-24h') return clientSilentWithin(row, NEEDS_REPLY_WINDOW_MS, now)
    if (view === 'client-silent') return isAwaitingCustomer(row)
    if (view === 'closed') return jobAdList(row)==='finished' || isClosed(row) && !leadWaiting(row)
    return leadWaiting(row)
  }
  return rows.filter(keep)
    .sort((a, b) => {
      const latest = timestamp(b.updatedAt) - timestamp(a.updatedAt)
      return Number.isNaN(latest) || latest === 0 ? a.key.localeCompare(b.key) : latest
    })
}

/** Keep actual message text. Status-only records cannot establish its origin. */
export function presentTranscript(messages: LeadMessage[], metadata: { id: string; type?: string; status?: string | null; copySource?: string | null }[] = []): PresentedLeadMessage[] {
  const byId = new Map(metadata.map((row) => [row.id, row]))
  const time = (value: string | null) => {
    const parsed = value ? Date.parse(value) : Number.NaN
    return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY
  }
  return messages.map((message) => {
    const raw = byId.get(message.id)
    const text = raw?.type === 'external' && message.text === 'Replied from another app' ? '' : message.text
    return { ...message, status: raw?.status, text: text.trim() ? text : '',
      fromCopy: raw?.copySource === 'green-api' && Boolean(text.trim()),
      receiptOnly: raw?.type === 'external' && message.fromBusiness && !text.trim() && !message.attachments.length }
  }).sort((a, b) => {
    const difference = time(a.createdAt) - time(b.createdAt)
    return Number.isNaN(difference) || difference === 0 ? 0 : difference
  })
}
