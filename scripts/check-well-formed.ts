/**
 * Pins the 11 Oct 2026 failure: every AI draft on a thread from the Floating
 * Boat ad 120250039256220621 died with "OpenAI: Invalid body: failed to parse
 * JSON value" because the ad caption cut at 600 UTF-16 units ended inside an
 * emoji. Run: pnpm exec tsx scripts/check-well-formed.ts
 */
import { clip, wellFormed } from '@/lib/text/well-formed'

let failed = 0
function check(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` -> got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const LONE_ESCAPE = /\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f][0-9a-f]{2})/i
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

// The real shape: 599 plain characters then an emoji, cut at 600 = half the emoji.
const caption = `${'A'.repeat(599)}🔥 BIG PROMO`
const naive = caption.slice(0, 600)
check('naive slice leaves a lone surrogate', LONE.test(naive), true)
check('naive slice serialises as a lone escape', LONE_ESCAPE.test(JSON.stringify({ system: naive })), true)
const safe = clip(caption, 600)
check('clip drops the half emoji', LONE.test(safe), false)
check('clip keeps the text before it', safe, 'A'.repeat(599))
check('clip serialises cleanly', LONE_ESCAPE.test(JSON.stringify({ system: safe })), false)

// A cut that lands between whole characters keeps the emoji.
check('clip keeps a complete emoji', clip('🔥🔥🔥', 4), '🔥🔥')
check('clip under the limit is untouched', clip('🌊🏴‍☠️ A SHIP', 600), '🌊🏴‍☠️ A SHIP')
check('clip of empty text', clip('', 600), '')

// wellFormed removes stray halves anywhere, never touches whole pairs or text.
check('wellFormed strips a lone high surrogate', wellFormed('price \uD83D pls'), 'price  pls')
check('wellFormed strips a lone low surrogate', wellFormed('\uDE00 hello'), ' hello')
check('wellFormed keeps pairs and accents', wellFormed('Rs 675 🚢 livraison à Rosé-Hill ✨'), 'Rs 675 🚢 livraison à Rosé-Hill ✨')
check('wellFormed keeps a ZWJ flag sequence', wellFormed('🏴‍☠️'), '🏴‍☠️')

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed')
process.exit(failed ? 1 : 0)
