import 'server-only'
import { classifyReviewBatch } from '@/lib/messenger/review-ai'
import { topicCandidate } from './topic-candidate'

export { topicCandidate }

// The caller verifies a private, original inbound, no ad and no open customer
// issue, and rechecks that same exchange after the model returns. A suggestion
// alone never grants ownership or permission to send a reply.
export async function checkTopics(items: { id: string, pending: string[] }[]): Promise<Set<string>> {
  if (!items.length || items.length > 12 || new Set(items.map(item => item.id)).size !== items.length) return new Set()
  const candidates = items.filter(({ id, pending }) => id.trim() && pending.length === 1 && topicCandidate(pending[0]))
  if (!candidates.length) return new Set()
  try {
    // Pass the original wording through the existing privacy filter. Never
    // send the expanded spelling, which could bias the independent AI check.
    const topics = await classifyReviewBatch(candidates)
    return new Set(candidates.filter(({ id }) => topics.get(id) === 'recruitment').map(item => item.id))
  } catch {
    return new Set()
  }
}
