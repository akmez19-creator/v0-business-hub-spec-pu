import type { Applicant, Settings } from '@/lib/recruitment/contract'

export const reasons = {
  edit: ['Edited answer', 'WhatsApp shows an edit. AI couldn’t verify the corrected answer against the original message.'],
  removed: ['Deleted message', 'The sender removed a message. AI won’t act on the missing text.'],
  media: ['Photo or voice note', 'The original chat contains a photo or voice note. AI still needs enough context to reply.'],
  quoted: ['Reply to an earlier message', 'AI couldn’t confirm which earlier question the applicant answered.'],
  content: ['Content unavailable', 'AI couldn’t retrieve the message content. Check the original chat in Messenger or WhatsApp.'],
  reaction: ['Last event was a reaction', 'Earlier questions may still need a reply. A reaction cannot confirm an interview.'],
  receipt: ['Acknowledgement only', 'The chat shows an acknowledgement. AI couldn’t verify a follow-up.'],
  unverified: ['Unverified reply', 'AI couldn’t verify who sent the reply or whether it went through. Check the chat before replying again.'],
  response: ['Possible answer', 'Someone replied outside Recruitment. AI couldn’t confirm that the reply answered the applicant’s question.'],
  mixed: ['Possible customer issue', 'The chat may include a customer request. Check the original conversation before continuing recruitment.'],
  text: ['More context needed', 'AI verified the message text but couldn’t determine the next recruitment step.'],
  attachment: ['Original message needed', 'Recruitment could not verify this text or attachment. Check the original before replying.'],
  earlier: ['Earlier message unresolved', 'An earlier message or attachment still needs verification.'],
  outside: ['Outside activity', 'Someone replied outside Recruitment. Check the original chat to avoid a duplicate reply.'],
  scheduled: ['Booked follow-up', 'A message needs review after booking. The existing appointment stays in place.'],
  held: ['No verified reply', 'The review ended without a reply. The applicant is still visible.'],
  delivery: ['Check delivery', 'A send failed or delivery is uncertain. Check the original chat before retrying.'],
  channel: ['Check original chat', 'An attachment or activity outside Recruitment needs checking in Messenger or WhatsApp.'],
  paused: ['AI paused', 'Automatic recruitment replies are off.'],
  closed: ['Closed for AI review', 'The reply window, message date or application stage prevents an automatic reply.'],
  protected: ['Protected chat', 'AI paused for a takeover, opt-out, customer issue or a restriction in the application history.'],
  unclear: ['Unclear enquiry', 'There is too little context to confirm this is a recruitment request.'],
  unavailable: ['Status unavailable', 'Refresh to check whether AI review is available.'],
} as const
type Blocked = keyof typeof reasons
export const limit = 500

export const needsAttention = (a: Applicant) => Boolean(a.reason || a.draft || a.canReply)
export function replyGroup(a: Applicant) {
  if (a.replyState === 'sending') return 'queued'
  if (a.replyState) return a.replyState
  // Older responses have no replyState. Keep their drafts and warnings visible.
  if (needsAttention(a) || a.sendStatus === 'failed' || a.sendStatus === 'unknown') return 'review'
  return a.sendStatus === 'sending' ? 'queued' : 'other'
}

// The server decides eligibility. Neither a draft nor the ability to reply
// manually is permission for the AI to continue a conversation.
export function status(a: Applicant, mode: Settings['mode']): Blocked | 'eligible' | null {
  if (replyGroup(a) !== 'review') return null
  if (a.sendStatus === 'failed' || a.sendStatus === 'unknown' || a.sendStatus === 'sending') return 'delivery'
  if (!a.replyState || !a.aiReview) return 'unavailable'
  if (a.aiReview==='closed' && a.stage==='scheduled' && a.slotId && !a.reason?.startsWith('Reply window closed')) return 'scheduled'
  if (a.aiReview==='channel' || a.aiReview==='unclear') {
    if (a.sourceCheck && a.sourceCheck !== 'text') {
      if (a.sourceCheck === 'unavailable') return 'content'
      if (a.sourceCheck === 'activity') return 'outside'
      // An older tab may receive a newer source code. Keep the generic block.
      if (Object.hasOwn(reasons, a.sourceCheck)) return a.sourceCheck
    }
    if (a.reason?.startsWith('Automatic review ended') || a.reason?.startsWith('No reply sent.')) return 'held'
    if (a.reason?.startsWith('A reply outside Recruitment')) return 'outside'
    if (a.reason?.startsWith('Review earlier recruitment')) return 'earlier'
    if (a.sourceCheck === 'text') return 'text'
    if (a.reason?.startsWith('Check the original message and any attachments')) return 'attachment'
  }
  if (a.aiReview !== 'eligible') return a.aiReview
  if (mode !== 'automatic') return 'paused'
  if (a.owner || a.mine || a.channel === 'manual') return 'protected'
  return 'eligible'
}

export const attentionLabels = {
  eligible: 'AI can continue',
  outside: 'Activity outside Recruitment',
  history: 'Message or attachment to verify',
  context: 'More context needed',
  reaction: 'Reactions',
  delivery: 'Failed or uncertain sends',
  protected: 'Protected or mixed chats',
  closed: 'Reply window or stage',
  scheduled: 'After booking',
  paused: 'AI paused',
  unavailable: 'Status unavailable',
} as const
export type AttentionGroup = keyof typeof attentionLabels
export type AttentionFilter = { attention?: AttentionGroup, onAttention?: (group?: AttentionGroup) => void }

// Use the same primary reason for the count, list filter and applicant detail.
// For instance a failed send takes precedence over a reaction in the thread.
function groupOf(reason: Blocked | 'eligible'): AttentionGroup {
  switch (reason) {
    case 'response': case 'receipt': case 'unverified': return 'outside'
    case 'edit': case 'removed': case 'media': case 'quoted': case 'earlier':
    case 'attachment': case 'content': case 'channel': return 'history'
    case 'text': case 'held': case 'unclear': return 'context'
    case 'mixed': return 'protected'
    default: return reason
  }
}

export function attentionGroup(a: Applicant, mode: Settings['mode']) {
  const reason = status(a, mode)
  return reason ? groupOf(reason) : null
}

export function reviewLabel(a: Applicant, mode: Settings['mode']) {
  const reason = status(a, mode)
  return reason === 'eligible' ? 'AI eligible' : reason ? reasons[reason][0] : null
}

export function reviewSummary(applicants: Applicant[], mode: Settings['mode']) {
  const counts = new Map<Blocked, number>()
  const breakdown: Partial<Record<AttentionGroup, number>> = {}
  const ids: string[] = []
  for (const applicant of applicants) {
    const reason = status(applicant, mode)
    if (!reason) continue
    const group = groupOf(reason)
    breakdown[group] = (breakdown[group] ?? 0) + 1
    if (reason === 'eligible') ids.push(applicant.id)
    else counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  const blocked = Array.from(counts.values()).reduce((a, b) => a + b, 0)
  return { counts, blocked, breakdown, total: ids.length, ids: ids.slice(0, limit) }
}
