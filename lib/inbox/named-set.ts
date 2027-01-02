import { MAX_QUICK_ORDER_QTY, type QuickOrderProduct } from '@/lib/orders/quick-order'
import { fold } from './confirmation-gate'
import { setsCounted } from './thread-subject'

// A paid item named "... - Set of 3" already buys all three pieces.
// Its multi-buy tiers count sets. Zero-price catalogue sets instead use
// physical quantities throughout Quick order and must keep that convention.
export function namedSetSize(product: QuickOrderProduct | null) {
  if (!product || product.is_b1g1 || product.has_variants || product.variants?.length || !(Number(product.price) > 0)) return 0
  const match = /^(.+?)\s+[-–—]\s+set of ([1-9]\d?)$/i.exec(product.name.trim())
  if (!match || /\b(?:sets?|packs?|pairs?|b1g1|free|bundle|pcs)\b/i.test(match[1])) return 0
  const size = Number(match[2])
  return size > 1 && size <= MAX_QUICK_ORDER_QTY ? size : 0
}

// Counted product words must come from the already selected catalogue name.
// Never infer a product from these words, or discard extra order instructions.
export function namedSetQuestion(product: QuickOrderProduct | null, text: string, french = false) {
  const size = namedSetSize(product)
  if (!size || !product || text.length > 150 || /[^a-z0-9 .,!?]/i.test(text)) return null
  const line = fold(text).replace(/^(?:hi|hello|good morning|good afternoon)[, ]+/, '')
    .replace(/^(?:can i have|can i get|could i have|i want|i need|i would like|need|want) /, '')
    .replace(/[.!? ]+$/, '')
  const match = /^(\d{1,2}|[a-z]+) ([a-z ]+?)(?:[, ]+(?:please|plz|pls))?(?: *\. *the sensor detection)?$/.exec(line)
  if (!match || setsCounted(match[1] + ' sets') !== size) return null
  const words = fold(product.name).split(/\s+[-–—]\s+set of /)[0].split(' ')
  const subject = match[2].trim().split(' ')
  if (subject.length < 2 || !subject.every(word => words.includes(word) || (word.endsWith('s') && words.includes(word.slice(0, -1))))) return null
  return question(size, french)
}

function question(size: number, french: boolean) {
  return french
    ? `Voulez-vous ${size} pièces au total (1 lot) ou ${size} lots (${size * size} pièces au total) ?`
    : `Do you mean ${size} pieces in total (1 set) or ${size} sets (${size * size} pieces in total)?`
}

// null = not our question, 0 = neither of the two choices is clear.
// Only a direct response to the exact question can convert pieces to sets.
export function namedSetChoice(size: number, previous: string, answer: string): number | null {
  if (!size || (previous.trim() !== question(size, false) && previous.trim() !== question(size, true))) return null
  if (/https?:|[\r\n]/i.test(answer)) return 0
  const match = /^(\d{1,4}|[a-z]+) (pieces|pcs|lots?|sets?)(?: (?:in total|au total|only))?(?:,? (?:please|plz|pls|svp))?[.! ]*$/.exec(fold(answer))
  if (!match) return 0
  const n = Number(match[1]) || setsCounted(match[1] + ' sets')
  if (!n) return 0
  const paid = /^(?:pieces|pcs)$/.test(match[2]) ? n / size : n
  return paid === 1 || paid === size ? paid : 0
}
