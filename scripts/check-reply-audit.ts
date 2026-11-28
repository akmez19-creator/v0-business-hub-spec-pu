/**
 * Pinned cases for lib/inbox/reply-audit.
 *
 * Run: pnpm exec tsx scripts/check-reply-audit.ts
 *
 * The audit tells the admin what an agent did against the AI draft. The
 * classification must be truthful about the TEXT, not about which button was
 * pressed: a draft re-pasted by hand is still "sent as-is", and a draft the
 * agent kept two words of is "replaced", not "edited".
 */

import { classifyReplyOrigin, textSimilarity, wordDiff, orderFieldDiffs, auditedOrder, parseReplyAudit, EDIT_THRESHOLD } from '@/lib/inbox/reply-audit'

let failures = 0
const check = (name: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) return console.log(`  ok   ${name}`)
  failures++
  console.log(`  FAIL ${name}\n       expected ${e}\n       actual   ${a}`)
}

const DRAFT = 'Thank you! Your order of 1 x Magnetic Window Cleaner is confirmed for delivery on Friday in Rose Hill. Contact number please, so we can confirm your free home delivery.'

console.log('\nOrigin: the draft sent unchanged')
check('identical text', classifyReplyOrigin({ draftOrigin: 'ai', aiDraft: DRAFT, sentText: DRAFT }), { origin: 'ai', similarity: 100 })
check('only punctuation / spacing changed is still as-is', classifyReplyOrigin({ draftOrigin: 'manual', aiDraft: DRAFT, sentText: DRAFT.replace('!', '.').replace('  ', ' ') + ' ' }), { origin: 'ai', similarity: 100 })
check('re-typed by hand but the same words is as-is (text decides, not the button)', classifyReplyOrigin({ draftOrigin: 'manual', aiDraft: DRAFT, sentText: DRAFT.toLowerCase() }), { origin: 'ai', similarity: 100 })

console.log('\nOrigin: edited vs replaced')
{
  const edited = DRAFT.replace('Friday', 'Saturday').replace('Rose Hill', 'Quatre Bornes')
  const r = classifyReplyOrigin({ draftOrigin: 'manual', aiDraft: DRAFT, sentText: edited })
  check('two facts corrected = edited', r.origin, 'ai_edited')
  check('similarity stays high when two facts change', (r.similarity ?? 0) >= 80, true)
}
{
  const own = 'Bonjour, livraison possible demain matin? Merci de confirmer votre numero.'
  const r = classifyReplyOrigin({ draftOrigin: 'manual', aiDraft: DRAFT, sentText: own })
  check('own message in another language = replaced', r.origin, 'ai_replaced')
  check('similarity below the threshold', (r.similarity ?? 100) < EDIT_THRESHOLD, true)
}
check('one kept sentence out of many is replaced', classifyReplyOrigin({ draftOrigin: 'manual', aiDraft: DRAFT, sentText: 'Contact number please' }).origin, 'ai_replaced')

console.log('\nOrigin: no draft, order link')
check('no draft at all = manual, no similarity', classifyReplyOrigin({ draftOrigin: 'manual', aiDraft: null, sentText: 'Hello' }), { origin: 'manual', similarity: null })
check('blank draft counts as no draft', classifyReplyOrigin({ draftOrigin: 'manual', aiDraft: '   ', sentText: 'Hello' }), { origin: 'manual', similarity: null })
check('proforma link message', classifyReplyOrigin({ draftOrigin: 'order', aiDraft: DRAFT, sentText: 'Here is your order confirmation: https://x/y' }), { origin: 'order_link', similarity: null })

console.log('\nSimilarity')
check('identical = 100', textSimilarity('a b c', 'c b a'), 100)
check('disjoint = 0', textSimilarity('hello there', 'bonjour monde'), 0)
check('both empty = 100', textSimilarity('', '!!'), 100)
check('one empty = 0', textSimilarity('hello', ''), 0)
check('half shared', textSimilarity('a b c d', 'a b x y'), 50)

console.log('\nWord diff')
check('swap one word', wordDiff('deliver on Friday please', 'deliver on Saturday please'), [
  { kind: 'same', text: 'deliver on' }, { kind: 'removed', text: 'Friday' }, { kind: 'added', text: 'Saturday' }, { kind: 'same', text: 'please' },
])
check('pure addition at the end', wordDiff('Thank you', 'Thank you very much'), [{ kind: 'same', text: 'Thank you' }, { kind: 'added', text: 'very much' }])
check('pure removal at the start', wordDiff('Hello! Thank you', 'Thank you'), [{ kind: 'removed', text: 'Hello!' }, { kind: 'same', text: 'Thank you' }])
check('empty draft', wordDiff('', 'Hi'), [{ kind: 'added', text: 'Hi' }])

console.log('\nOrder comparison')
{
  const ai = auditedOrder({ customerName: 'Disha', contact1: '', region: 'Rose Hill', productId: 'p1', qty: 1, notes: '', deliveryDate: '2026-10-09', salesType: 'sale', contact2: '', sourceDeliveryId: null })
  check('blank AI fields are dropped', ai, { customerName: 'Disha', region: 'Rose Hill', productId: 'p1', qty: 1, deliveryDate: '2026-10-09', salesType: 'sale' })
  const sent = auditedOrder({ customerName: 'Disha Sewdine', contact1: '57000000', region: 'rose hill', productId: 'p1', qty: 2, notes: 'Blue', deliveryDate: '2026-10-09', salesType: 'sale', contact2: '', sourceDeliveryId: null })
  const diffs = orderFieldDiffs(ai, sent)
  check('case-only locality difference is not a diff; name, phone, qty, notes are', diffs.map((d) => d.field), ['customerName', 'contact1', 'qty', 'notes'])
  check('phone the AI never had shows as null on the AI side', diffs.find((d) => d.field === 'contact1'), { field: 'contact1', ai: null, sent: '57000000' })
  check('nothing on either side = no diffs', orderFieldDiffs(null, null), [])
  check('all-blank order is null', auditedOrder({ customerName: '', contact1: '', contact2: '', region: '', productId: null, qty: 0 as unknown as number, notes: '', deliveryDate: '', salesType: 'sale', sourceDeliveryId: null }), { qty: 0, salesType: 'sale' })
}

console.log('\nServer-side parse')
check('garbage is rejected', parseReplyAudit({ hello: 1 }), null)
check('unknown origin is rejected', parseReplyAudit({ origin: 'robot' }), null)
{
  const parsed = parseReplyAudit({
    origin: 'ai_edited', similarity: 83.4, orderAction: 'created', customerName: 'Poonam', customerText: 'Which color u hv plz',
    aiDraft: DRAFT, aiNotice: null, aiError: '', business: 'AK', salesType: 'sale',
    aiOrder: { customerName: 'Poonam', qty: 1, productId: 'p1', junk: 'x' }, sentOrder: { customerName: 'Poonam', qty: 1, productId: 'p1', notes: 'Black' },
    touchedFields: ['notes', 7, 'contact1'], amendments: [{ field: 'deliveryDate', from: '2026-10-08', to: '2026-10-09' }, 'bad'], hasAttachment: 'yes',
  })
  check('similarity rounded, action kept', [parsed?.similarity, parsed?.orderAction], [83, 'created'])
  check('empty strings become null', [parsed?.aiNotice, parsed?.aiError], [null, null])
  check('unknown order keys dropped', parsed?.aiOrder, { customerName: 'Poonam', productId: 'p1', qty: 1 })
  check('non-string touched fields dropped', parsed?.touchedFields, ['notes', 'contact1'])
  check('malformed amendments dropped', parsed?.amendments, [{ field: 'deliveryDate', from: '2026-10-08', to: '2026-10-09' }])
  check('hasAttachment must be boolean true', parsed?.hasAttachment, false)
  check('bad action falls back to none', parseReplyAudit({ origin: 'manual', orderAction: 'deleted' })?.orderAction, 'none')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
