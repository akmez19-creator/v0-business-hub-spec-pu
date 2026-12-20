/**
 * Pins the returning-client prefill rules with exact values:
 *   npx tsx scripts/check-returning-client-prefill.ts
 */
import assert from 'node:assert/strict'
import { applyAssistResult, editOrderField, newLeadSession, seedOrderFromRecord } from '../components/inbox/inbox-session'
import { prefillFromLastDelivery } from '../components/inbox/use-customer-record'

const last = { id: 'd1', customerName: 'Dada Sa Tah', contact2: '230 5711 2233', locality: 'st hilaire', notes: 'Blue gate, call before', products: 'Air Fryer', status: 'delivered', createdAt: '2026-08-12', pastOrders: 3, addressReusable: true }
const regions = ['Curepipe', 'St Hilaire', 'Rose Hill']

// 1. Locality matched case-insensitively to the ACTIVE list; alt phone normalised to 8 digits.
const p = prefillFromLastDelivery(last, regions)
assert.deepEqual(p, { fields: { customerName: 'Dada Sa Tah', contact1: '', contact2: '57112233', region: 'St Hilaire', notes: 'Blue gate, call before' }, localityNotInList: false })
// 1b. Matched by name (no number on the thread): the record's number rides along, normalised.
assert.equal(prefillFromLastDelivery(last, regions, '+230 5820 7097').fields.contact1, '58207097')
assert.equal(prefillFromLastDelivery(last, regions, '2123456').fields.contact1, '', 'a landline is never the order phone')

// 2. Locality no longer served -> left blank and flagged, never a value the dropdown cannot show.
const gone = prefillFromLastDelivery({ ...last, locality: 'Ebene' }, regions)
assert.equal(gone.fields.region, ''); assert.equal(gone.localityNotInList, true)

// 3. Fills only empty untouched fields, marks nothing touched.
let s = newLeadSession()
s = { ...s, order: { ...s.order, customerName: 'Typed Name' }, orderTouched: { notes: true } }
const seeded = seedOrderFromRecord(s, p.fields)
assert.equal(seeded.order.customerName, 'Typed Name')
assert.equal(seeded.order.region, 'St Hilaire')
assert.equal(seeded.order.contact2, '57112233')
assert.equal(seeded.order.notes, '')
assert.deepEqual(seeded.orderTouched, { notes: true })
assert.equal(seedOrderFromRecord(seeded, p.fields), seeded, 'no-op returns the same reference')

// 4. The AI reading THIS conversation overrides the record when it found something...
const withAi = applyAssistResult(seeded, 0, 0, false, { success: true, reply: 'hi', order: { ...seeded.order, region: 'Curepipe', customerName: '', contact2: '', notes: '', productId: null, qty: 1, deliveryDate: '' } })
assert.equal(withAi.order.region, 'Curepipe')
// ...but its blanks do not wipe what the record (or the ad) already filled.
assert.equal(withAi.order.customerName, 'Typed Name')
assert.equal(withAi.order.contact2, '57112233')

// 5. A different drop (or a response from before the history check was introduced)
// can still identify a customer, but its address and instructions stay in history.
for (const addressReusable of [false, undefined]) {
  const held = prefillFromLastDelivery({ ...last, addressReusable }, regions, '58207097')
  assert.deepEqual(held.fields, { customerName: last.customerName, contact1: '58207097', contact2: '57112233', region: '', notes: '' })
  assert.equal(held.localityNotInList, false)
}
const adding = prefillFromLastDelivery(last, regions, '58207097', true)
assert.equal(adding.fields.region, '')
assert.equal(adding.fields.notes, '')
assert.equal(adding.fields.contact1, '58207097')

// 6. Both arrival orders are safe. A pending decision blocks a late prefill and
// clears only the previous suggestion, preserving staff changes and contact data.
const uncertain = { status: 'unresolved', locality: null, reason: 'Different delivery areas' } as const
const known = seedOrderFromRecord(newLeadSession(), p.fields)
const waiting = applyAssistResult(known, 0, 0, false, { success: true, addressReview: uncertain, order: { ...known.order, region: 'Rose Hill', notes: '' } })
assert.equal(waiting.order.region, '')
assert.equal(waiting.order.notes, '')
assert.equal(waiting.order.customerName, last.customerName)
assert.equal(seedOrderFromRecord(waiting, p.fields).order.region, '')
assert.equal(applyAssistResult(waiting, 0, 0, false, { success: true, order: known.order }).order.region, '')
const late = seedOrderFromRecord(applyAssistResult(newLeadSession(), 0, 0, false, { success: true, addressReview: uncertain }), p.fields)
assert.equal(late.order.region, '')
assert.equal(late.order.notes, '')
assert.equal(late.order.contact2, '57112233')
const staff = applyAssistResult({ ...known, orderTouched: { region: true, notes: true } }, 0, 0, false, { success: true, addressReview: uncertain })
assert.equal(staff.order.region, 'St Hilaire')
assert.equal(staff.order.notes, last.notes)

// 7. Current evidence supersedes the old address without carrying over its landmark.
const resolved = applyAssistResult(waiting, 0, 0, false, { success: true, order: { ...waiting.order, region: 'Rose Hill' },
  addressReview: { status: 'verified', locality: 'Rose Hill', reason: 'Customer named the town' } })
assert.equal(resolved.order.region, 'Rose Hill')
assert.equal(seedOrderFromRecord(resolved, p.fields).order.notes, '')
const switched = applyAssistResult(known, 0, 0, false, { success: true, order: { ...known.order, region: 'Rose Hill', notes: '' } })
assert.equal(switched.order.notes, '')
assert.equal(switched.order.region, 'Rose Hill')
assert.equal(editOrderField(known, { ...known.order, region: 'Rose Hill' }, 'region').order.notes, '')
assert.equal(editOrderField(staff, { ...staff.order, region: 'Rose Hill' }, 'region').order.notes, last.notes)

console.log('returning-client prefill: 7 groups passed')
