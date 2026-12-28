import { isClientThread, isJobComment, type UnifiedThread } from '@/lib/inbox/unified'
import type { ThreadSignals } from '@/lib/inbox-ai-agent/contract'
import { explicitRiderEnquiry } from '@/lib/recruitment/rider-intent'
import { isDirectRiderPayQuestion } from '@/lib/recruitment/role-questions'
import { jobAdList, jobCommentWaiting, jobReviewWaiting, leadWaiting24h, manualCustomerReview, privateRecruitmentWaiting } from './inbox-behavior'

export type SortDestination = 'customer' | 'recruitment'
export type TeamSort = { target: SortDestination, at: string, version: string }
export type TeamSorts = { success: true, sorts: Record<string, TeamSort> }

// This belongs to the human queue only. Leave the original message, order
// state, channel permissions and sender input intact.
export function canSortTurn(row: UnifiedThread, now = Date.now()) {
  if (!row.updatedAt || row.done || row.mark || row.answeredByPhone || row.closingAck || row.commentHidden ||
      row.recruitmentAnswered || row.jobCommentAnswered || row.additionalCopiesOnly ||
      !['awaiting', 'new'].includes(row.stage) || !Number.isFinite(Date.parse(row.updatedAt))) return false
  const age = now - Date.parse(row.updatedAt)
  return age >= 0 && age < 86_400_000 && (leadWaiting24h(row, now) || privateRecruitmentWaiting(row) ||
    jobCommentWaiting(row) || jobReviewWaiting(row))
}

export function teamSort(row: UnifiedThread, data?: TeamSorts, now = Date.now()) {
  const item = data?.sorts?.[row.key]
  if (!item || !item.version || (item.target !== 'customer' && item.target !== 'recruitment') ||
    !row.updatedAt || Date.parse(item.at) !== Date.parse(row.updatedAt) || !canSortTurn(row, now)) return null
  return item
}

export function needsCustomerList(row: UnifiedThread) {
  return Boolean(row.orderOnFile || row.orderConfirmedLast || manualCustomerReview(row))
}

const recruitmentRedirect = 'Recruitment enquiry. Review it separately from sales and check any customer request with Lead Desk.'

// A cached product can outlast the enquiry. Only a complete reply to a
// hiring notice goes straight to the private list. Never infer an applicant
// from an ad, a vehicle or a generic "agent has it" hold.
function suggestedList(row: UnifiedThread, now: number, held?: ThreadSignals['held']) {
  if (needsCustomerList(row) || row.call || row.star || !isClientThread(row) || jobAdList(row)) return row
  if (row.channel !== 'comment') {
    const signal = held?.[row.key]
    const at = signal && Date.parse(signal.at)
    const current = at !== undefined && row.updatedAt && at >= Date.parse(row.updatedAt) && at <= now ? signal : null
    if (current?.reason && ['complaint_or_after_sales', 'open_order_change', 'confirmation_incomplete',
      'order_create_failed', 'order_amend_failed', 'orders_off'].includes(current.reason)) return row
    const text = row.snippet.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^(?:hi|hello)[,! .]+/, '')
    if (/^i contacted you to reply (?:to )?(?:the|your) notice (?:of|for) (?:a )?delivery (?:rider|driver)[.!]*$/.test(text))
      return { ...row, jobAdFollowup: true }
    if (/^(?:for delivery (?:driver|rider)|part[ -]time delivery service)[.!?]*$/.test(text))
      return { ...row, jobAdReview: true }
    if (current?.reason === 'agent_has_it' && current.detail === recruitmentRedirect &&
        /^(?:(?:i )?have a car[.!]*|(?:also )?what would be (?:the )?conditions of the job and the commission per item[.?]*)$/.test(text))
      return { ...row, jobAdReview: true }
  }
  return extraJobCheck(row) ? { ...row, jobAdReview: true } : row
}

// An ad or an edited/deleted message on its own is never enough.
function extraJobCheck(row: UnifiedThread) {
  const text = row.snippet.trim()
  if (row.channel !== 'comment' && explicitRiderEnquiry(text)) return true
  if (row.productId || !/^(?:(?:mbm|dbm)\s*-\s*)?apply\s+now(?:\s*-\s*\d+)?$/i.test(row.product?.trim() ?? '')) return false
  if (isDirectRiderPayQuestion(text.replace(/[\r\n]+/g, ' '))) return true
  if (row.channel === 'whatsapp' && row.adId && row.updatedAt && row.adClickedAt) {
    const elapsed = Date.parse(row.updatedAt) - Date.parse(row.adClickedAt)
    const hiring = (s: string | null | undefined) => /\b(?:apply now|delivery rider|rider recruitment)\b/i.test(s ?? '')
    const sameSource = row.adHistory?.some(a => a.adId === row.adId && !a.productId &&
      (hiring(a.adName) || hiring(a.product))) && row.adHistory.every(a => !a.productId && (hiring(a.adName) || hiring(a.product)))
    // The exact prefilled question immediately after the hiring click can
    // go to checks. A later generic question stays visible to customers.
    if (sameSource && elapsed >= 0 && elapsed <= 60_000 &&
      /^hello! can i get more info on this\?$/i.test(text)) return true
    if (sameSource && row.recruitmentContext && elapsed >= 0 && elapsed < 86_400_000 &&
      /^\[(?:edit|revoke)\]$/.test(text)) return true
  }
  return /^(?:hi[.,! ]+)?(?:is (?:part|full)[ -]time (?:available|avaible)|i[ ,’']?m interes+ted)[?!. ]*$/i.test(text)
}

export function displayTurn(row: UnifiedThread, data?: TeamSorts, now = Date.now(), held?: ThreadSignals['held']): UnifiedThread {
  if (!canSortTurn(row, now)) return row
  const picked = teamSort(row, data, now)
  if (!picked) return suggestedList(row, now, held)
  if (picked.target === 'customer') {
    return { ...row, recruitment: false, recruitmentCustomerReview: false, jobAdReview: false, jobAdFollowup: false, jobAdComment: false }
  }
  if (needsCustomerList(row)) return row
  if (row.channel === 'comment') return { ...row, jobAdReview: false, jobAdComment: true }
  return { ...row, jobAdReview: false, jobAdFollowup: true }
}

export function jobQueue(row: UnifiedThread) {
  return isJobComment(row) || privateRecruitmentWaiting(row) || jobReviewWaiting(row)
}
