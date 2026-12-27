import { closesThread, isClosingAcknowledgement } from '@/lib/inbox/acknowledgement'
import { classifyRecruitment } from '@/lib/recruitment/routing'

export type MessengerReviewCandidate = {
  recruitment?: boolean
  recruitmentAnswered?: boolean
  recruitmentCustomerReview?: boolean
  pageId: string; pageName: string; psid: string; conversationId: string | null
  customerName: string | null; lastAt: string; incomingAt: string; latestOutbound: string | null
  messageCount: number; unreadCount: number; product: string | null; adName: string | null
  pending: string[]; notice: 'capture' | 'handover' | null
  decision: string | null; reason: string | null; intent: string | null
}
export type ReviewTopic = 'sales' | 'orders' | 'support' | 'recruitment' | 'review'
export type ReviewItem = Pick<MessengerReviewCandidate, 'recruitment' | 'recruitmentAnswered' | 'recruitmentCustomerReview' | 'pageId' | 'pageName' | 'psid' | 'conversationId' | 'customerName' | 'lastAt' | 'incomingAt' | 'messageCount' | 'unreadCount' | 'product'> & {
  key: string
  version: string
  cause: 'capture' | 'handover' | 'short' | 'waiting'
  topic: ReviewTopic
  preview: string
  held: boolean
  canSuggest: boolean
}

function category(row: MessengerReviewCandidate): { topic: ReviewTopic; canSuggest: boolean } {
  const known = (topic: ReviewTopic) => ({ topic, canSuggest: false })
  const joined = row.pending.join(' ').toLowerCase()
  const customerJob = row.pending.some(text => classifyRecruitment({ text, recentJob: false }) === 'job')
  const recentJob = Boolean(row.latestOutbound && classifyRecruitment({ text: row.latestOutbound, recentJob: false }) === 'job')
  const intent = classifyRecruitment({ text: joined, recentJob })
  const issue = /\b(refund|exchange|return my|wrong item|damaged|broken|not working|rembours\w*|cass[eé]|echange|plainte)\b/.test(joined)
  const order = /\b(cancel\w*|annul\w*|anil\w*|kansel|my order|my delivery|change my|ma commande|mo koman[dne]*|tracking|ak[- ]?\d{5,})\b/.test(joined)
  if (intent === 'mixed' || (customerJob && (issue || order))) return known('review')
  if (issue) return known('support')
  if (order) return known('orders')
  if (intent === 'job' || customerJob) return known('recruitment')
  if (row.reason === 'complaint_or_after_sales' || row.intent === 'complaint') return known('support')
  if (row.intent === 'delivery_question' || row.reason === 'locality_unmatched') return known('orders')
  if (['price_enquiry', 'ready_to_order'].includes(row.intent ?? '')) return known('sales')
  if (row.pending.some(text => /^\[(attachment|image|photo|audio|unsupported|voice message)\]$/i.test(text))) return known('review')
  return { topic: 'review', canSuggest: true }
}

// A second, read-only view. It is deliberately not an input to the agent
// candidate list, follow-ups, the recruitment scanner or order creation.
export function reviewItem(row: MessengerReviewCandidate): ReviewItem | null {
  if (row.decision === 'sent' || !row.pending.length) return null
  const last = row.pending[row.pending.length - 1]
  const meaningful = row.pending.filter(text => !isClosingAcknowledgement(text))
  const short = row.messageCount > 1 && closesThread(last, row.latestOutbound)
  // Standalone thanks after a real answer stay closed. A short follow-up
  // cannot erase an unanswered request in the same sequence of messages.
  if (!row.notice && short && !meaningful.length) return null
  const { pageId, pageName, psid, customerName, conversationId, lastAt, incomingAt, messageCount, unreadCount, product } = row
  const key = 'messenger:' + pageId + ':' + psid
  const preview = (meaningful.length ? meaningful : row.pending).join(' · ').slice(0, 240)
  return {
    pageId, pageName, psid, customerName, conversationId, lastAt, incomingAt, messageCount, unreadCount, product,
    key, version: key + '/' + incomingAt + '/' + lastAt + '/' + messageCount, preview,
    cause: row.notice ?? (short ? 'short' : 'waiting'), held: row.decision === 'held',
    ...category(row),
    ...(row.recruitment ? { recruitment: true, topic: 'recruitment' as const, canSuggest: false } : {}),
    ...(row.recruitment && row.recruitmentCustomerReview ? { recruitmentCustomerReview: true, topic: 'review' as const } : {}),
  }
}
export function reviewRows(candidates: MessengerReviewCandidate[]) {
  return candidates.flatMap(row => {
    const item = reviewItem(row)
    return item ? [item] : []
  })
}
