import assert from 'node:assert/strict'
import { buildWhatsAppDraftHistory, isUnreadableRow, REACTION_MARKER, type DraftMessage } from '@/lib/whatsapp/draft-policy'
import { hasReadableCustomerWords } from '@/lib/inbox/opener'

// Cedric, wa 23059787050 (8 Nov - 3 Dec): all text except 👍 reactions, which
// held every later turn "photo or voice note unread" until a person booked him.
const cedric: DraftMessage[] = [
  { direction: 'in', type: 'text', body: 'Hello! Can I get more info on this?', media_id: null },
  { direction: 'out', type: 'text', body: 'Oil Splash Guard is Rs 475 (Buy 1 Get 1 Free)', media_id: null },
  { direction: 'in', type: 'reaction', body: '', media_id: null },
  { direction: 'in', type: 'text', body: 'Cedric Maninte \n59787050 cité la chaux Mahébourg', media_id: null },
]

assert.equal(cedric.filter(isUnreadableRow).length, 0, 'a reaction is not an unreadable turn')

const { transcript } = buildWhatsAppDraftHistory(cedric.map((m, i) => ({ ...m, at: i })))
assert.ok(transcript.includes(`Customer: ${REACTION_MARKER}`), 'the model sees that a reaction happened')
assert.ok(transcript.includes('cité la chaux Mahébourg'), 'and reads the address after it')
assert.equal(hasReadableCustomerWords(`Customer: ${REACTION_MARKER}`), false, 'a reaction alone is not words to answer')

const photo: DraftMessage[] = [...cedric, { direction: 'in', type: 'image', body: '', media_id: 'm1' }]
assert.equal(photo.filter(isUnreadableRow).length, 1, 'a photo is still unreadable')
assert.throws(() => buildWhatsAppDraftHistory(photo.map((m, i) => ({ ...m, at: i }))), /attachment/, 'and still blocks until reviewed')

const blank: DraftMessage[] = [...cedric, { direction: 'in', type: 'text', body: '', media_id: null }]
assert.equal(blank.filter(isUnreadableRow).length, 1, 'a text whose words never arrived is still a gap')
const unsupported: DraftMessage[] = [...cedric, { direction: 'in', type: 'unsupported', body: '', media_id: null }]
assert.equal(unsupported.filter(isUnreadableRow).length, 1, 'a deleted / view-once message is still a gap')

console.log('check-whatsapp-reactions: ok')
