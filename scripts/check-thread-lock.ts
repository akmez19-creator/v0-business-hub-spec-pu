/**
 * The claim rule must be identical in every tab, because each one decides on
 * its own from the same roster - if two tabs disagreed about who holds a lead,
 * both agents would type and the duplicate would come back.
 *
 * Run: pnpm exec tsx scripts/check-thread-lock.ts
 */
import { holderOf, type PresenceEntry } from '../hooks/use-inbox-presence'
import { findDuplicate, orderPhone, orderProduct, type ExistingOrder } from '../lib/orders/duplicate-order'

let failures = 0
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) console.log(`      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`)
}

const at = (userId: string, since: number, extra: Partial<PresenceEntry> = {}): PresenceEntry =>
  ({ userId, name: userId, threadKey: 't1', since, ...extra })

console.log('Thread lock: the first agent on a lead holds it')
check('nobody on the lead means nobody holds it', holderOf([]), null)
check('a single agent holds it', holderOf([at('munsah', 100)])?.userId, 'munsah')
check('the earliest arrival wins', holderOf([at('akash', 200), at('munsah', 100)])?.userId, 'munsah')
check('order of the roster does not matter', holderOf([at('munsah', 100), at('akash', 200)])?.userId, 'munsah')

// Two tabs must never disagree, so an exact tie needs a deterministic winner.
check('an exact tie is broken the same way everywhere',
  holderOf([at('zoe', 100), at('akash', 100)])?.userId, 'akash')

console.log('\nTaking over is deliberate and beats arrival order')
check('a takeover beats the earlier arrival',
  holderOf([at('munsah', 100), at('akash', 200, { claimedAt: 500 })])?.userId, 'akash')
check('the newest takeover wins',
  holderOf([at('munsah', 100, { claimedAt: 600 }), at('akash', 200, { claimedAt: 500 })])?.userId, 'munsah')
check('leaving releases the lead to whoever is left',
  holderOf([at('akash', 200)])?.userId, 'akash')

console.log('\nDuplicate orders: same person, same product, same day')
const open: ExistingOrder[] = [{
  id: 'd1', contact_1: '52521413', products: 'Grip Tape', delivery_date: '2026-09-24',
  status: 'pending', cancelled_at: null, qty: 1,
}]
const line = (o: Partial<{ products: string; contact1: string; deliveryDate: string }> = {}) =>
  findDuplicate({ products: 'Grip Tape', contact1: '52521413', deliveryDate: '2026-09-24', ...o }, open)?.id ?? null

check('the same order again is refused', line(), 'd1')
check('the 230 prefix is the same number', line({ contact1: '23052521413' }), 'd1')
check('spacing and case do not hide it', line({ products: 'grip  tape' }), 'd1')
check('a timestamped date still collides', line({ deliveryDate: '2026-09-24T00:00:00.000Z' }), 'd1')
check('a different product is allowed', line({ products: 'Oil Sprayer V1' }), null)
check('another day is allowed', line({ deliveryDate: '2026-09-25' }), null)
check('another customer is allowed', line({ contact1: '57612113' }), null)

// A finished or cancelled order must never block the next real sale.
const closed = (status: string, cancelled: string | null = null): ExistingOrder[] =>
  [{ ...open[0], status, cancelled_at: cancelled }]
check('a delivered order does not block a repeat sale',
  findDuplicate({ products: 'Grip Tape', contact1: '52521413', deliveryDate: '2026-09-24' }, closed('delivered')), null)
check('a cancelled order does not block a replacement',
  findDuplicate({ products: 'Grip Tape', contact1: '52521413', deliveryDate: '2026-09-24' }, closed('pending', '2026-09-23')), null)
check('an assigned order still blocks',
  findDuplicate({ products: 'Grip Tape', contact1: '52521413', deliveryDate: '2026-09-24' }, closed('assigned'))?.id, 'd1')

// Missing data must never match everything.
check('no phone matches nothing', line({ contact1: '' }), null)
check('no product matches nothing', line({ products: '' }), null)
check('no date matches nothing', line({ deliveryDate: '' }), null)

console.log('\nNormalising')
check('phone drops the country code', orderPhone('+230 5252 1413'), '52521413')
check('product folds accents and punctuation', orderProduct('  Grip-Tape!  '), 'grip tape')

console.log(failures ? `\n${failures} FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
