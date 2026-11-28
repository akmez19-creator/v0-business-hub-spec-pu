/**
 * "Okay" / "Thank you" / "Ok" / 👍 after a reply from the team closes the
 * exchange: the customer is not waiting for anything. Measured 15 Sep 2026 -
 * four of the top eight "Needs reply" rows were exactly this.
 *
 * Kept deliberately narrow: a short message made ONLY of acknowledgement words
 * or emoji. "Ok but when?" or "Thanks, and the price?" still need a reply.
 *
 * And only after a reply that did not ask anything: see answersOurQuestion.
 */

import { isOrderConfirmationMessage } from './assist-prompt'

const ACK_WORDS = new Set([
  'ok', 'okay', 'oki', 'okk', 'okey', 'k', 'kk', 'okie', 'oke',
  'thanks', 'thank', 'thnks', 'thnk', 'you', 'u', 'thx', 'tnx', 'ty', 'thankyou', 'thanx', 'tks',
  'merci', 'mersi', 'beaucoup', 'bcp', 'bien', 'daccord', 'd', 'accord', 'dakor', 'dacor', 'korek', 'correct',
  'noted', 'alright', 'aright', 'right', 'sure', 'fine', 'great', 'perfect', 'super', 'top', 'nice', 'good', 'cool',
  'parfait', 'tres', 'très', 'bon', 'bonne', 'journee', 'journée', 'soiree', 'soirée', 'a', 'à', 'plus', 'tard', 'bientot', 'bientôt',
  'welcome', 'yes', 'yep', 'yup', 'oui', 'wi', 'ya', 'yeah',
  'received', 'got', 'it', 'done', 'sorted', 'seen',
  'have', 'day', 'god', 'bless', 'much', 'so', 'lot', 'very', 'many', 'and', 'too',
  'the', 'for', 'your', 'help', 'reply', 'response', 'info', 'information', 'le', 'la', 'pour', 'ki', 'ma', 'mo',
  'monn', 'gagn', 'gagne', 'recu', 'reçu', 'resevwar', 'bye', 'byee', 'ciao', 'ttyl',
])

// Digits are \p{Emoji_Component} (keycaps), so a phone number would pass - list the modifiers explicitly.
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\s\u200d\ufe0f]+$/u
const STRIP_COPY_PREFIX = /^(GREEN-API copy|History copy)\s*·\s*/

export function isClosingAcknowledgement(text: string | null | undefined): boolean {
  if (!text) return false
  const raw = text.replace(STRIP_COPY_PREFIX, '').trim()
  if (!raw || raw.length > 60) return false
  if (/[?]/.test(raw)) return false
  if (EMOJI_ONLY.test(raw)) return true
  const words = raw
    .toLowerCase()
    .replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u200d\ufe0f]/gu, ' ')
    .replace(/[.!,;:'’"()-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return true
  if (words.length > 8) return false
  return words.every((w) => ACK_WORDS.has(w))
}

/**
 * Our last message asked something, so a short "Yes" / "Ok" / 👍 after it is
 * the ANSWER, not a goodbye. Ganand Bhiwa (11 Oct): "St saint julien d
 * hotman?" - "Yes" - and the thread left Needs reply with the order never
 * taken. Measured over 7 days: 21 of 246 closing acknowledgements followed a
 * question of ours ("Where to deliver?" - 👍, "Monday okay?" - "Thank u").
 *
 * An order confirmation is not a question even when it ends on one (the
 * colour asked after the template): "Thanks" after it is the close the team
 * expects. Unknown previous message (older rows) keeps the old behaviour.
 */
export function answersOurQuestion(ourLastText: string | null | undefined): boolean {
  const text = (ourLastText ?? '').trim()
  if (!text || !text.includes('?')) return false
  return !isOrderConfirmationMessage(text)
}

/** The customer's last message closes the exchange: an acknowledgement that answers nothing we asked. */
export function closesThread(customerText: string | null | undefined, ourLastText: string | null | undefined): boolean {
  return isClosingAcknowledgement(customerText) && !answersOurQuestion(ourLastText)
}
