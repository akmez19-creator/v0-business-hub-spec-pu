/**
 * A chat that opens with nothing we can read still gets a reply.
 *
 * greg (WhatsApp, 9 Oct 01:10): his only message was a view-once / unsupported
 * item Meta never delivered; the composer said "No readable message text is
 * available for AI assistance." and the agent had to type the opener by hand.
 * Measured over 60 days: 162 WhatsApp conversations whose every inbound message
 * was unreadable - 141 answered by hand, 21 never answered. The hand-typed first
 * replies were "Hello" (36), "Kindly, let us know which product you are
 * interested in?" (23), "Please provide us with the specific product you are
 * interested in." (15), "Hello, Which product are you interested in?" (9).
 */

import { ATTACHMENT_MARKER, MISSING_TEXT_MARKER, REACTION_MARKER, TRUNCATED_MARKER, UNAVAILABLE_MARKER } from '@/lib/whatsapp/draft-policy'

/** The team's own opener, sent as-is: no model call, nothing to hallucinate from. */
export const UNREADABLE_OPENER = 'Hello, which product are you interested in?'

const MARKERS = [ATTACHMENT_MARKER, UNAVAILABLE_MARKER, MISSING_TEXT_MARKER, TRUNCATED_MARKER, REACTION_MARKER]

/**
 * True when at least one "Customer:" line of the prompt transcript carries
 * words of its own - anything that is not one of the gap markers. Business
 * lines never count: our own greeting is not something to answer.
 */
export function hasReadableCustomerWords(transcript: string): boolean {
  return transcript.split('\n').some((line) => {
    if (!line.startsWith('Customer:')) return false
    let rest = line.slice('Customer:'.length)
    for (const marker of MARKERS) rest = rest.split(marker).join(' ')
    return /[\p{L}\p{N}]/u.test(rest)
  })
}
