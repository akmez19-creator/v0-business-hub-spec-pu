/**
 * A reaction and an edit both arrive with an empty body, with their real content
 * sitting inside `raw`. The transcript used to drop both and tell the agent there
 * was "nothing to read" - hiding thumbs-up acknowledgements and, worse, the
 * corrected words a customer settled on (localities, quantities, delivery times).
 *
 * Run: pnpm exec tsx scripts/check-transcript-payloads.ts
 */
import { normaliseMessages, toTurns } from '../lib/inbox/lead-actions'
import type { UnifiedThread } from '../lib/inbox/unified'

const thread = { channel: 'whatsapp', nativeId: '230', phoneNumberId: '1' } as unknown as UnifiedThread

let pass = 0
let fail = 0
function check(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++
  else {
    fail++
    console.error(`  FAIL ${name}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`)
    return
  }
  console.log(`  ok   ${name}`)
}

const row = (over: Record<string, unknown>) => ({
  id: 'm1', direction: 'in', type: 'text', body: null, mediaId: null, mediaMime: null,
  createdAt: '2026-09-23T18:26:47.000Z', ...over,
})

const one = (over: Record<string, unknown>) => normaliseMessages(thread, { messages: [row(over)] })[0]

console.log('Reactions')
{
  // Lena's real payload: type=reaction, empty body, emoji only in raw.
  const m = one({ type: 'reaction', reactionEmoji: '\u{1F44D}' })
  check('emoji is surfaced', m.reaction, '\u{1F44D}')
  check('a reaction is not "unavailable"', m.unavailable, false)
  check('a reaction has no body text', m.text, '')
}
{
  const m = one({ type: 'reaction', reactionEmoji: '' })
  check('removed reaction is still a reaction, not unreadable', m.reaction === '' && m.unavailable === false, true)
}

console.log('\nEdits')
{
  // The customer corrected their locality. This is the message that counts.
  const m = one({ type: 'edit', editedBody: 'Montagn long' })
  check('corrected text becomes the message', m.text, 'Montagn long')
  check('marked as edited', m.edited, true)
  check('an edit is not "unavailable"', m.unavailable, false)
}
{
  const m = one({ type: 'edit', editedBody: '   ' })
  check('a blank edit stays unreadable', m.unavailable, true)
}

console.log('\nStill genuinely unreadable')
{
  check('deleted message is flagged deleted, not blank', one({ type: 'revoke' }).deleted, true)
  check('deleted message is not lumped into unavailable', one({ type: 'revoke' }).unavailable, false)
  check('Meta-unavailable stays unavailable', one({ type: 'unsupported' }).unavailable, true)
  check('a plain text message is never unavailable', one({ body: 'hello' }).unavailable, false)
  check('media still renders, never unavailable', one({ type: 'image', mediaId: 'abc' }).unavailable, false)
}

console.log('\nWhat the AI is told')
{
  const turns = toTurns(thread, normaliseMessages(thread, {
    messages: [
      row({ id: 'a', type: 'text', body: 'Need two please' }),
      row({ id: 'b', type: 'edit', editedBody: 'Need one please' }),
      row({ id: 'c', type: 'reaction', reactionEmoji: '\u{1F44D}' }),
      row({ id: 'd', type: 'revoke' }),
    ],
  }))
  check('the corrected order reaches the model', turns.map((t) => t.text).includes('Need one please'), true)
  check('the reaction is described, not dropped', turns.some((t) => t.text.includes('reacted')), true)
  check('a deleted message adds no turn', turns.length, 3)
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
