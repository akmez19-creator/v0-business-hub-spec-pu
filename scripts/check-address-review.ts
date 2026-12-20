/** Offline customer text → review → confirmation and automatic booking gate. */
import assert from 'node:assert/strict'
import { addressConversation, areaQuestion, includeDeliveryArea, reviewAddress, reviewMatches, type AddressInput, type AddressReview } from '../lib/inbox/address-review'
import { ambiguousLocalityIn, matchAddress, workingHoursLocality } from '../lib/inbox/locality-match'
import type { LocalityResolution } from '../lib/inbox/locality-resolve'
import { enforceConfirmationReply } from '../lib/inbox/assist-prompt'
import { decide, type GateInput } from '../lib/inbox-ai-agent/gate'

const rows = ['Bassin', 'Beau Bassin', 'Grand Bassin', 'Port Louis', 'Chebel', 'Quatre Bornes', 'Rose Hill',
  'Bois Cheri Moka', 'Bois Cheri South', 'Moka', 'Grand Bay', 'Pointe Aux Piments', 'Pointe Aux Sables',
  'Forest Side', 'Eau Coulee', 'Curepipe', 'Vacoas', 'Reunion', 'Petit Raffray'].map(name => ({ name }))
let calls = 0
const customer = (text: string) => ({ from: 'customer', text })
const business = (text: string) => ({ from: 'business', text })
const high = (locality: string): LocalityResolution => ({ locality, confidence: 'high', why: '', alternatives: [], source: 'model' })
async function read(text: string | string[], proposed: string | null, override: Partial<AddressInput> = {}, answer?: LocalityResolution) {
  const messages = (typeof text === 'string' ? [text] : text).map(customer)
  const { texts } = addressConversation(messages, rows)
  const raw = texts.join('\n')
  const named = matchAddress(raw, rows, r => r.name, { fuzzy: false })?.row.name ?? null
  return reviewAddress({ rows, texts, proposed, named, resolved: null,
    ambiguous: ambiguousLocalityIn(raw, rows, r => r.name),
    workingHours: workingHoursLocality(raw, rows.map(r => r.name)), ...override }, async () => {
    calls++
    if (!answer) throw new Error('simulated timeout')
    return answer
  })
}

async function main() {
  for (const [text, proposal, expected] of [
    ['Yes.at bbassin', 'Bassin', 'Beau Bassin'],
    ['Chateaux neuf bbassin', 'Bassin', 'Beau Bassin'],
    ['bbasssin', 'Bassin', 'Beau Bassin'],
    ['B. Bassin', 'Grand Bassin', 'Beau Bassin'],
    ['Bassin', 'Beau Bassin', 'Bassin'],
    ['Grand Bassin', 'Bassin', 'Grand Bassin'],
    ['Bassin Road Quatre Bornes', 'Bassin', 'Quatre Bornes'],
    ['Chebel, bbassin', 'Bassin', 'Chebel'],
    ['Pointe aux pimeny', 'Pointe Aux Sables', 'Pointe Aux Piments'],
    ['I live in BBassin, deliver to Port Louis on Monday', 'Beau Bassin', 'Port Louis'],
    ['I work at Port Louis, deliver to bbassin', 'Port Louis', 'Beau Bassin'],
    ['Livrez à Beau Bassin, je travaille à Port Louis', 'Port Louis', 'Beau Bassin'],
    ['Working hours - Forest Side\nAfter working hours - Eau Coulee', 'Eau Coulee', 'Forest Side'],
    ['One red or black. Port Louis', 'Port Louis', 'Port Louis'],
    ['Please send black not red. Vacoas', 'Vacoas', 'Vacoas'],
    ['Vacoas, I will pay cash, not Juice', 'Vacoas', 'Vacoas'],
    ['Vacoas, not before 2pm please', 'Vacoas', 'Vacoas'],
    ['Vacoas, do not deliver before 2pm', 'Vacoas', 'Vacoas'],
    ['Vacoas, do not send pictures', 'Vacoas', 'Vacoas'],
    ['Vacoas, no delivery fee?', 'Vacoas', 'Vacoas'],
    ['Vacoas. Do not call before noon.', 'Vacoas', 'Vacoas'],
    ['Deliver to Vacoas, not before 2pm', 'Vacoas', 'Vacoas'],
    ['Not available Monday, Vacoas', 'Vacoas', 'Vacoas'],
    ['I do not work in the morning. Vacoas', 'Vacoas', 'Vacoas'],
    ['I will not be available before 12. Vacoas', 'Vacoas', 'Vacoas'],
    ['Not in the morning. Vacoas', 'Vacoas', 'Vacoas'],
    ['Quatre Bornes', 'Quatre Bornes', 'Quatre Bornes'],
    ['Rose Hill', 'Grand Bay', 'Rose Hill'],
    ['Bois Chéri Sud', 'Grand Bay', 'Bois Cheri South'],
  ]) {
    const result = await read(text, proposal)
    assert.equal(result?.locality, expected, text)
    assert.equal(result?.status, 'verified', text)
  }
  for (const [text, proposed] of [
    ['I live in BBassin, I work in Port Louis', 'Beau Bassin'],
    ['I work in Port Louis and live in BBassin', 'Port Louis'],
    ['Beau Bassin or Port Louis', 'Beau Bassin'],
    ['Bassin ou Beau Bassin', 'Bassin'],
    ['Do not deliver to Port Louis', 'Port Louis'],
    ["Don't deliver to Vacoas", 'Vacoas'],
    ['Do not send to Vacoas', 'Vacoas'],
    ['No delivery to Vacoas', 'Vacoas'],
    ['Vacoas, not at my place', 'Vacoas'],
    ['Not for Vacoas', 'Vacoas'],
    ['Not at Vacoas', 'Vacoas'],
    ['Not in Port Louis', 'Port Louis'],
    ['I do not live in Vacoas', 'Vacoas'],
    ['Not bbasssin', 'Beau Bassin'],
    ['Pas à Vacoas', 'Vacoas'],
    ['Pa kot Vacoas', 'Vacoas'],
    ['Not available Monday, Vacoas or Port Louis', 'Vacoas'],
    ['Vacoas not Port Louis', 'Vacoas'],
    ['Not Beau Bassin, Port Louis', 'Beau Bassin'],
    ['Bois Chéri', 'Grand Bay'],
  ]) {
    assert.equal((await read(text, proposed))?.status, 'unresolved', text)
  }
  assert.equal((await read(['Beau Bassin', 'Actually not Beau Bassin, Port Louis'], 'Beau Bassin'))?.status, 'unresolved')
  assert.equal((await read(['Beau Bassin', 'No, Port Louis'], 'Beau Bassin'))?.locality, 'Port Louis')
  assert.equal((await read(['Do you deliver to Port Louis?', 'I am in Beau Bassin'], 'Port Louis'))?.locality, 'Beau Bassin')
  assert.equal((await read(['Bois Chéri', 'Moka'], 'Moka'))?.locality, 'Bois Cheri Moka')
  assert.equal((await read(['Bois Chéri', 'South'], 'Grand Bay'))?.locality, 'Bois Cheri South')
  assert.equal((await read('yes', 'Port Louis', { temporary: true, record: 'Port Louis' }))?.status, 'unresolved')
  assert.equal((await read('same as last time', null, { record: 'Rose Hill' }))?.status, 'check')
  assert.equal((await read('how much?', null)), null)
  assert.equal((await read('road nearby', null, { resolved: { ...high('Bassin'), confidence: 'medium' } }))?.status, 'unresolved')
  assert.equal(calls, 0, 'Plain names, known ambiguities and history do not call another model')
  assert.equal((await read('Rse hil', 'Rose Hill'))?.status, 'unresolved')
  assert.equal((await read('Rse hil', 'Rose Hill', {}, high('Rose Hill')))?.status, 'check')
  assert.equal((await read('Rse hil', 'Rose Hill', {}, high('Grand Bay')))?.status, 'unresolved')
  assert.equal(calls, 3, 'At most one independent read per uncertain decision')

  const question = areaQuestion(['Bois Cheri Moka', 'Bois Cheri South'], 'French')
  const waiting = [customer('Bois Chéri'), business(question)]
  const answer = addressConversation([...waiting, customer('Sud')], rows)
  assert.equal(answer.alreadyAsked, true)
  assert.equal((await read(answer.texts, 'Grand Bay'))?.locality, 'Bois Cheri South')
  assert.equal((await read(addressConversation([...waiting, customer('Yes')], rows).texts, 'Grand Bay'))?.status, 'unresolved')
  assert.deepEqual(addressConversation([...waiting, customer('Rose Hill')], rows).texts, ['Rose Hill'])
  const review = (await read('bbassin', 'Bassin'))!
  assert.equal(reviewMatches(review, 'Bassin'), false)
  assert.equal(reviewMatches(review, 'BEAU BASSIN'), true)
  assert.equal(reviewMatches(undefined, 'Beau Bassin'), false)
  const confirm = enforceConfirmationReply({ reply: '', productName: 'Bag', amount: 499, qty: 1, openOrders: [], isAddition: false, deliveryDate: '2027-01-12' })!
  const reply = includeDeliveryArea(confirm + '\nDelivery area: Bassin.', 'Beau Bassin', 'English')
  assert.equal(includeDeliveryArea(reply, 'Beau Bassin', 'English'), reply)
  assert.ok(reply.includes('Delivery area: Beau Bassin.') && !reply.includes('area: Bassin.'))
  const gate = (region: string, addressReview: AddressReview, text = reply, addition = false) => {
    const input: GateInput = { channel: 'messenger', business: 'MBM', ordersEnabled: true, thread: { outsideWindow: false, adId: null },
      openOrders: addition ? 1 : 0, today: '2027-01-10', previousOutbound: null,
      addOn: addition ? { id: 'root', deliveryDate: '2027-01-12', sameProduct: false, locality: 'Beau Bassin' } : null,
      assist: { success: true, reply: text, readyToOrder: true, addressReview, addition, order: {
        customerName: 'Test', contact1: '50000000', contact2: '', region, productId: 'bag', productName: 'Bag', qty: 1, amount: 499,
        notes: '', deliveryDate: '2027-01-12', salesType: 'sale', sourceDeliveryId: null } } }
    return decide(input)
  }
  assert.equal(gate('Bassin', review).kind, 'hold')
  assert.equal(gate('Beau Bassin', review).kind, 'send')
  const unresolved = (await read('Bois Chéri', 'Grand Bay'))!
  assert.equal(gate('Grand Bay', unresolved).kind, 'hold')
  assert.equal(gate('', unresolved, '').kind, 'hold')
  assert.deepEqual(gate('', unresolved, question), { kind: 'send', order: null, reply: question })
  const extra = 'I will add 1 Bag to your order for Rs 499.'
  assert.equal(gate('Port Louis', (await read('Port Louis', 'Port Louis'))!, extra, true).kind, 'hold')
  assert.equal(gate('Beau Bassin', review, extra, true).kind, 'send')
  console.log('Address review, alternatives, fallback, confirmation and booking checks passed.')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
