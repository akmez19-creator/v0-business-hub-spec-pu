import assert from 'node:assert/strict'
import { buildWhatsAppDraftTranscript, type DraftMessage } from '@/lib/whatsapp/draft-policy'
import { checkDeliveryPin, currentDeliveryPin, isCurrentPinCutoff, nameGivenWithPin, withoutPinMetadata } from '@/lib/whatsapp/delivery-pin'
import { locationBody } from '@/lib/whatsapp/message-body'

const nearby = { lat: -20.259, lng: 57.481 }
const far = { lat: -20.008, lng: 57.62 }
const locality = [{ name: 'Vacoas' }, { name: 'Petit Raffray' }, { name: 'Pamplemousses' }, { name: 'Sainte Croix' }]
const text = (body: string, direction = 'in'): DraftMessage => ({ direction, type: 'text', body })
const pin = (at = nearby, name?: string): DraftMessage => ({ direction: 'in', type: 'location', body: locationBody({ latitude: at.lat, longitude: at.lng, name }) })

const labelled = pin(nearby, 'Petit Raffray')
const pinOnly = currentDeliveryPin([labelled])!
assert.deepEqual(pinOnly.pin, nearby)
assert.equal(nameGivenWithPin(pinOnly, locality), null, 'map labels are not customer locality confirmation')
assert.equal(checkDeliveryPin(pinOnly, null, null).state, 'needs_locality')
assert.equal(buildWhatsAppDraftTranscript([withoutPinMetadata(labelled)]), 'Customer: [delivery map pin shared]')

const afterQuestion = currentDeliveryPin([labelled, text('Which village or neighbourhood?', 'out'), text('Vacoas, near the market')])!
assert.equal(nameGivenWithPin(afterQuestion, locality), 'Vacoas')
assert.deepEqual(checkDeliveryPin(afterQuestion, 'Vacoas', nearby), { state: 'ready', locality: 'Vacoas', pin: nearby })
assert.equal(checkDeliveryPin(afterQuestion, 'Vacoas', far).state, 'review')
assert.equal(checkDeliveryPin(afterQuestion, 'Vacoas', null).state, 'review')
assert.equal(nameGivenWithPin(currentDeliveryPin([pin(), text('Route des Pamplemousses, Sainte Croix')])!, locality), 'Sainte Croix')
assert.equal(nameGivenWithPin(currentDeliveryPin([text('Vacoas'), pin(), text('Actually, Petit Raffray')])!, locality), 'Petit Raffray')
assert.equal(nameGivenWithPin(currentDeliveryPin([pin(), text('I live in Vacoas but please deliver to Sainte Croix')])!, locality), 'Sainte Croix')
assert.equal(nameGivenWithPin(currentDeliveryPin([pin(), text('Vacoas or Sainte Croix')])!, locality), null)
assert.equal(nameGivenWithPin(currentDeliveryPin([pin(), text('Vacoas'), text('Can you deliver in the afternoon?')])!, locality), 'Vacoas')
assert.deepEqual(currentDeliveryPin([pin(), pin(far)])?.pin, far)
assert.equal(checkDeliveryPin(currentDeliveryPin([pin(), pin({ lat: 0, lng: 0 })])!, 'Vacoas', nearby).state, 'review')
assert.equal(currentDeliveryPin([pin(), text('Order Confirmation\nYour order has been confirmed!\nDelivery Date: Tuesday', 'out')]), null)
assert.equal(currentDeliveryPin([pin(), text('Hello! Can I get more info on this?')]), null)
assert.equal(currentDeliveryPin([text(labelled.body as string)]), null, 'plain text does not impersonate a native pin')
assert.equal(currentDeliveryPin([{ ...labelled, direction: 'out' }]), null, 'outbound pins are not customer pins')
const start = Date.parse('2026-12-18T08:00:00Z')
const fresh = start + 49 * 60 * 60_000
const turns = [
  { from: 'customer', text: '[delivery map pin shared]', at: start },
  { from: 'customer', text: 'Vacoas', at: fresh },
  { from: 'customer', text: '[delivery map pin shared]', at: fresh + 1000 },
] as const
for (const invalid of [undefined, null, 0, NaN, String(fresh), start, fresh - 1, fresh + 9000]) {
  assert.equal(isCurrentPinCutoff(turns, invalid), false, 'missing, stale or unrecognised boundary')
}
assert.equal(isCurrentPinCutoff(turns, fresh), true)
assert.equal(isCurrentPinCutoff(turns, fresh + 1000), true, 'a new ad may start the enquiry later')
const scoped = [{ ...pin(far), at: start }, { ...text('Vacoas'), at: fresh }]
assert.equal(currentDeliveryPin(scoped.filter(row => row.at >= fresh)), null, 'a previous enquiry cannot supply the pin')
const current = currentDeliveryPin([...scoped, { ...pin(), at: fresh + 1000 }].filter(row => row.at >= fresh))!
assert.deepEqual(current, { pin: nearby, customerTexts: ['Vacoas'] })
console.log('WhatsApp delivery pin checks passed')
