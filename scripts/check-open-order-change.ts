/**
 * The reply to a change on a product already ordered must never be a second
 * Order Confirmation (Mamzelle Da, 11 Oct: "3 devenrent colour plz" on an open
 * Sun Protection Sleeve x1 drafted the full template, button "Create order &
 * send"). Pins which open orders count as changed in place and that the
 * fallback acknowledgement never reads as a confirmation.
 *
 *   pnpm exec tsx scripts/check-open-order-change.ts
 */
import { mentionsExistingBooking, openOrderChangedInPlace, openOrderChangeReply, requestsExistingOrderChange, saysDetailsAlreadyShared } from '../lib/inbox/open-order-change'
import { confirmationHold } from '../lib/inbox/confirmation-gate'
import { containsConfirmationTemplate, isOrderConfirmationMessage } from '../lib/inbox/assist-prompt'
import { extractPhone, extractPhones } from '../lib/orders/quick-order'

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${name}`)
  else { failed++; console.log(`  FAIL ${name}`, detail ?? '') }
}

const catalogue: Record<string, string> = { 'sun protection sleeve': 'sleeve', 'floor cleaner': 'floor', 'car phone holder': 'holder' }
const productIdOf = (name: string | null) => (name ? catalogue[name.trim().toLowerCase()] ?? null : null)
const today = '2026-10-11'
const sleeve = { id: 'o1', products: 'Sun Protection Sleeve', qty: 1, deliveryDate: '2026-10-13', business: 'MBM' }

console.log('open order changed in place')
check('Mamzelle: same set, "3 devenrent colour plz" -> the open order',
  openOrderChangedInPlace({ openOrders: [sleeve], today, productId: 'sleeve', qty: 1, customerNow: '3 devenrent colour plz\nDeferment colour', productIdOf })?.id === 'o1')
check('a day change on the same set -> the open order',
  openOrderChangedInPlace({ openOrders: [sleeve], today, productId: 'sleeve', qty: 1, customerNow: 'Can you come Saturday instead', productIdOf })?.id === 'o1')
check('open qty unknown -> still the open order',
  openOrderChangedInPlace({ openOrders: [{ ...sleeve, qty: null }], today, productId: 'sleeve', qty: 1, customerNow: 'black and white please', productIdOf })?.id === 'o1')
check('"make it 3" (qty 3 vs 1) -> not in place, confirmation flow keeps the quantity amendment',
  openOrderChangedInPlace({ openOrders: [sleeve], today, productId: 'sleeve', qty: 3, customerNow: 'make it 3', productIdOf }) === null)
check('another item asked -> not in place (addition flow)',
  openOrderChangedInPlace({ openOrders: [sleeve], today, productId: 'sleeve', qty: 1, customerNow: 'I want one more sleeve too', productIdOf }) === null)
check('a different product -> not in place (addition flow)',
  openOrderChangedInPlace({ openOrders: [sleeve], today, productId: 'floor', qty: 1, customerNow: 'and the floor cleaner', productIdOf }) === null)
check('order outside the amend window -> not in place',
  openOrderChangedInPlace({ openOrders: [{ ...sleeve, deliveryDate: '2026-10-01' }], today, productId: 'sleeve', qty: 1, customerNow: 'different colour please', productIdOf }) === null)
check('two open rows of the same product -> the team decides',
  openOrderChangedInPlace({ openOrders: [sleeve, { ...sleeve, id: 'o2' }], today, productId: 'sleeve', qty: 1, customerNow: 'different colour please', productIdOf }) === null)
check('no open order -> null',
  openOrderChangedInPlace({ openOrders: [], today, productId: 'sleeve', qty: 1, customerNow: 'different colour please', productIdOf }) === null)

console.log('what an existing customer actually asked for')
check('already placed an order is not a new order request', mentionsExistingBooking('Hi, I already placed an order.'))
check('already supplied details should not restart checkout', saysDetailsAlreadyShared('I already gave you my details.'))
check('Mauritian Creole details reminder is recognized', saysDetailsAlreadyShared('Mo finn donn mo nimero.'))
check('a delivery timing enquiry is about the existing order', confirmationHold('When will I receive it?', { hasOpenOrder: true }) === 'delivery_status')
check('saved address and payment without a change do not update anything', !requestsExistingOrderChange('Same address. Cash on delivery.', 'Your order is confirmed.'))
check('OK after the options list does not choose an option', !requestsExistingOrderChange('OK', 'Which colour: black or white?'))
check('an actual colour choice after the option question remains an update', requestsExistingOrderChange('Black and white please', 'Which colour would you like?'))
check('an explicit request to move an order remains an update', requestsExistingOrderChange('Can you deliver Saturday instead?', 'Your order is booked.'))
check('an explicit quantity correction remains an update', requestsExistingOrderChange('Make it 3 please', 'Confirmed.'))

console.log('every number in the thread (the open order lived under the corrected one)')
const mamzelle = 'Customer: Jo Luchmun 59528577/ 57547825\nCustomer: Bambous medcine\nCustomer: Mone mal met number last premier la 59428577\nUs: Your order for 1 x Sun Protection Sleeve is confirmed.\nCustomer: 3 devenrent colour plz'
check('all three numbers, in order, once each', JSON.stringify(extractPhones(mamzelle)) === JSON.stringify(['59528577', '57547825', '59428577']), extractPhones(mamzelle))
check('"the" phone is unchanged: still the first one typed', extractPhone(mamzelle) === '59528577')
check('a +230 prefix and a 4/4 split still read as one number', JSON.stringify(extractPhones('call +230 5942 8577 or 59428577')) === JSON.stringify(['59428577']))
check('a Meta link id is not a number', extractPhones('View comment https://facebook.com/564030381383143').length === 0)
check('no text -> none', extractPhones('').length === 0 && extractPhone('') === null)

console.log('fallback acknowledgement')
const withNotes = openOrderChangeReply({ productName: 'Sun Protection Sleeve', qty: 1, setSize: 3, deliveryDate: '2026-10-13', notes: 'Colours: 3 different colours (customer to choose)' })
const withoutNotes = openOrderChangeReply({ productName: 'Sun Protection Sleeve', qty: 1, setSize: 3, deliveryDate: '2026-10-13', notes: null })
check('states the noted change and the set', withNotes.includes('3 different colours') && withNotes.includes('1 x Sun Protection Sleeve - Set of 3'), withNotes)
check('names the delivery day', /13 October|13 Oct/.test(withNotes), withNotes)
check('is not an order confirmation (would create an order on send)', !isOrderConfirmationMessage(withNotes) && !containsConfirmationTemplate(withNotes), withNotes)
check('without notes: asks what to change, still no confirmation', withoutNotes.includes('what you would like changed') && !isOrderConfirmationMessage(withoutNotes), withoutNotes)
check('never quotes a price', !/\bRs\b/i.test(withNotes) && !/\bRs\b/i.test(withoutNotes))

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed')
process.exit(failed ? 1 : 0)
