/**
 * Pinned cases for the 8 Oct "AI vs Agents" 5-star actions.
 *
 * Run: pnpm exec tsx scripts/check-confirmation-gate.ts
 *
 * Every customer line below is a real one from inbox_reply_audits (5-8 Oct),
 * split by what the agent did with the AI's confirmation: the ACCEPTED block
 * are turns where the agent sent the template unchanged (so the gate must stay
 * out of the way - 167 of them live, 0 held), the REJECTED block are turns the
 * agent threw it away.
 */

import { confirmationHold, missingFactsQuestion, withoutConfirmation } from '@/lib/inbox/confirmation-gate'
import { buildAssistSystemPrompt, promptAliases } from '@/lib/inbox/assist-prompt'
import { shortlistForPrompt } from '@/lib/inbox/prompt-catalogue'
import { isAfterSalesMessage, reportsFault } from '@/lib/inbox/after-sales'
import { dateStatedIn, detectAmendments, regionStatedIn, type Amendment } from '@/lib/inbox/order-amendment'
import type { QuickOrderProduct } from '@/lib/orders/quick-order'

let failures = 0
const check = (name: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) return console.log(`  ok   ${name}`)
  failures++
  console.log(`  FAIL ${name}\n       expected ${e}\n       actual   ${a}`)
}
const shape = (list: Amendment[]) =>
  Object.fromEntries(list.map((a) => [a.field, a.confirmed ? `apply:${a.to}` : `hold:${a.hold}`]))

console.log('\nGATE - accepted confirmations (agent sent the template as-is) must NOT be held')
for (const line of [
  'Wen can u deliver', 'Tomorrow then?', 'Payment by juice!', 'Can payment be made on delivery?',
  'Delivery possible in canot near albion?', 'Tomorrow?', 'Payment on delivery', 'Payment cash', 'price',
  'When can it be delivered', 'Get offers', 'Can delivery be done on Friday pls?', 'how much?',
  'Hello! Delivery at Riviere du Rempart plz?', 'Cash payment', 'Here my location when can you make the delivery',
  'les 3 pièces couleurs noir merci', 'Henrietta, Bord Cascade when will be the delivery scheduled',
  'Location shared: https://maps.google.com/?q=-20.1747862,57.4488959',
  'Bonsoir mo capave gagne 3 couleur noire ou faire delivery dans port louis', 'Do you delivery Beau bassin please',
  'Delivery how man days ?', 'Which color u hv plz', '57654321', 'Rose Hill', 'yes', 'Thanks, I will take one',
  'Merci, je prends 2', 'Can you deliver tomorrow at my address', 'buy 1 get 1 for me',
]) check(`no hold: ${line}`, confirmationHold(line, { hasOpenOrder: true }), null)

console.log('\nGATE - rejected confirmations (agent typed the real answer) must be held')
check('#921 postage', confirmationHold('Postage how much ?'), 'question')
check('#774 price objection', confirmationHold('I ll pay only rs475'), 'dispute')
check('#579 coming today (open order)', confirmationHold('Sir r u coming today', { hasOpenOrder: true }), 'delivery_status')
check('#579 coming today on a fresh lead is a buying question', confirmationHold('Sir r u coming today'), null)
check('#617 what time (open order)', confirmationHold('Bonjour à quelle heure le driver va passer svp?', { hasOpenOrder: true }), 'delivery_status')
check('#328 waiting today', confirmationHold("J'attend mon ptoduit aujourd'hui"), 'delivery_status')
check('#293 no delivery yet', confirmationHold('No delivery yet'), 'delivery_status')
check('#279 still out of stock', confirmationHold('Hello, automatic water dispenser still out of stock please?'), 'question')
check('#278 cancel', confirmationHold('Good morning. Please cancel my order'), 'cancel')
check('#181 ok thanks', confirmationHold('OK thanks'), 'thanks')
check('merci beaucoup', confirmationHold('Merci beaucoup!'), 'thanks')
check('#84 location tomorrow', confirmationHold('Will give u location 2morow'), 'later')
check('another product, vague', confirmationHold('Can I change it for another product'), 'change')
check('nobody called', confirmationHold('Nobody called me yesterday'), 'delivery_status')
check('empty text is not a hold', confirmationHold(''), null)

console.log('\nGUARD HELPERS - the template is cut out, the model\'s own words stay')
{
  const reply = 'Hello Sandhya, noted.\n1 x Weekly Pill Box - Rs 375\n\n🎉 Order Confirmation 🎉\nYour order has been confirmed!\n\n📦 Delivery Date:\n✔️ Delivery is scheduled on Friday 9 October 2026\n\n📌 Delivery Free\n\nThank you for ordering!\n\nAnything else?'
  check('template + price line removed, words kept', withoutConfirmation(reply), 'Hello Sandhya, noted.\n\nAnything else?')
  check('template-only reply becomes empty', withoutConfirmation('1 x Weekly Pill Box - Rs 375\n\n🎉 Order Confirmation 🎉\nYour order has been confirmed!\nThank you for ordering!'), '')
  check('plain reply untouched', withoutConfirmation('Which product would you like?'), 'Which product would you like?')
  check('phone missing (EN)', missingFactsQuestion(['phone'], 'I need one p this black'), 'Contact number please, so we can confirm your free home delivery.')
  check('locality missing (EN)', missingFactsQuestion(['locality'], 'one for me 57652663'), 'Where do you want your products to be delivered at?')
  check('both missing (FR)', missingFactsQuestion(['phone', 'locality'], "Bonjour, j'ai besoin 3 paires svp"), 'Votre numéro de contact et votre localité svp, pour confirmer votre livraison gratuite à domicile.')
  check('product missing', missingFactsQuestion(['product'], 'Dipo dans l\'après midi'), 'Quel produit souhaitez-vous commander svp ?')
}

console.log('\nPROMPT - hold, stock and other names reach the model')
{
  const sleeve = { id: 's1', name: 'Sun Protection Sleeve', price: 375, bundle_prices: null, is_b1g1: false, aliases: ['Arm Sleeves', 'Sun Protection Sleeve - Set of 3', 'MBM - Sun Protection Sleeve - Set of 3 - Black White Grey Pink Blue Beige'], shownAliases: ['Arm Sleeves', 'Sun Protection Sleeve - Set of 3'] } as QuickOrderProduct & { aliases: string[]; shownAliases: string[] }
  const dispenser = { id: 'd1', name: 'Automatic Water Dispenser', price: 575, bundle_prices: null, is_b1g1: false, sold_out: true } as QuickOrderProduct
  check('aliases: name-prefixed and long ones dropped, max 2', promptAliases(sleeve), ['Arm Sleeves'])
  const base = { catalogue: [sleeve, dispenser], businessContext: '', deliveryFacts: 'Friday 9 October (2026-10-09)', nextDelivery: 'Friday 9 October (2026-10-09)', openOrders: [], pastOrders: [] } as unknown as Parameters<typeof buildAssistSystemPrompt>[0]
  const held = buildAssistSystemPrompt({ ...base, hold: 'question' })
  check('hold line present', held.includes('THE LATEST CUSTOMER MESSAGE IS A QUESTION, NOT AN ORDER'), true)
  check('no hold line without a hold', /THE LATEST CUSTOMER MESSAGE IS [A-Z]/.test(buildAssistSystemPrompt(base)), false)
  // Owner (11 Oct): stock data is unreliable - a sold_out flag never reaches the model.
check('sold_out never printed', held.includes('OUT OF STOCK'), false)
check('sold_out product listed as available', held.includes('Automatic Water Dispenser: Rs 575'), true)
check('stock rule says available', held.includes('STOCK IS NEVER A REASON TO REFUSE'), true)
  check('also-called shown', held.includes('Sun Protection Sleeve: Rs 375 (also called: Arm Sleeves)'), true)
  check('intent gate rule present', held.includes('FIRST READ WHAT THE LATEST CUSTOMER MESSAGE IS'), true)
  check('never substitute rule present', held.includes('NEVER SUBSTITUTE A PRODUCT'), true)
  check('never confirm without phone/locality', held.includes('NEVER send the ORDER CONFIRMATION TEMPLATE while the phone number or the locality is still missing'), true)
  check('qty never read from a product name', held.includes('Never read a count out of a product name'), true)

  const oldPaymentNote = 'For payment, send Juice to our WhatsApp number.'
  const paymentPrompt = buildAssistSystemPrompt({ ...base, businessContext: oldPaymentNote })
  const paymentRule = paymentPrompt.slice(paymentPrompt.lastIndexOf('PAYMENT FACTS'))
  check('corrected payment facts follow the old settings', paymentPrompt.indexOf('PAYMENT FACTS') > paymentPrompt.indexOf(oldPaymentNote), true)
  check('advance Juice uses the MCB bank account', /MCB bank account 000451718127.*bank-account transfer option in MCB Juice/.test(paymentRule), true)
  check('old contact numbers are not supplied as payment destinations', /5250\s?0684|5940\s?6784/.test(paymentPrompt), false)
  check('an ambiguous transfer includes a warning not to retry', paymentRule.includes('explicitly say not to pay again until the team checks it'), true)
  check('the team verifies receipts', paymentRule.includes('do not ask for it again or claim payment was received'), true)
}

console.log('\nSHORTLIST - a product named by one of its other names comes in')
{
  const catalogue = [
    { name: 'Mini Iron', aliases: ['Mini Fer à Repasser', 'Portable Steam Iron'] },
    { name: 'Sun Protection Sleeve', aliases: ['Arm Sleeves'] },
    { name: 'Silver Crest Air Fryer' },
    { name: 'Air Fryer Basket - Set Of 3', aliases: ['air fryer basket'] },
    { name: 'Magnetic Window Cleaner' },
  ]
  const names = (t: string) => shortlistForPrompt({ catalogue, transcript: t }).map((p) => p.name)
  check('"arm sleeves" -> Sun Protection Sleeve', names('Customer: 1 arm sleeves please'), ['Sun Protection Sleeve'])
  check('"fer à repasser" -> Mini Iron', names('Customer: mini fer à repasser combien?'), ['Mini Iron'])
  check('#159 "air fryer basket" ranks the basket above the appliance', names('Customer: And 1 air fryer basket')[0], 'Air Fryer Basket - Set Of 3')
  check('unrelated words bring nothing', names('Customer: hello, do you deliver to Rose Hill?'), [])
}

console.log('\nAFTER-SALES - heat / power / leak faults are faults')
check('#686 not getting hot', isAfterSalesMessage('Hello the mini Iron is not getting hot'), true)
check('ne chauffe pas', reportsFault('Le fer ne chauffe pas'), true)
check('not turning on', reportsFault('It is not turning on since yesterday'), true)
check('leaking', reportsFault('The dispenser is leaking'), true)
check('hot air styler is a product, not a fault', reportsFault('I want the hot air styler'), false)
check('warm welcome is not a fault', reportsFault('Thanks for the warm welcome, I want one'), false)

console.log('\nAMENDMENTS - counts, days and twin localities')
{
  const regions = ['Quinze Cantons No.1', 'Quinze Cantons No.2', "Saint Julien d'Hotman", 'Saint Julien Village', 'Ebene', 'Ebene Cybercity', 'Pereybere', 'Roches Noires', 'Grand Bay', 'Rose Hill', 'Dagotiere', 'Morcellement St Andre']

  // #505 Yushi: the product NAME carries "3Pcs"; the message states no count.
  const yushi = { open: { deliveryDate: '2026-10-09', qty: 1, locality: 'Rose Hill', products: '3Pcs Baking Set' }, next: { deliveryDate: '2026-10-09', qty: 1, region: 'Rose Hill', productName: '3Pcs Baking Set' } }
  check('#505 "3Pcs Baking Set" is a name, not a quantity',
    shape(detectAmendments({ ...yushi, text: 'Hello Yushi, the 3Pcs Baking Set does not have colour options; your order stays as confirmed.', regions })), {})
  check('a real count still moves it',
    shape(detectAmendments({ ...yushi, text: 'Noted Yushi, I have updated your order to 2 x 3Pcs Baking Set.', regions })), { qty: 'apply:2' })

  // #969: the current address is named and the other place is a question.
  const pere = { open: { deliveryDate: '2026-10-09', qty: 1, locality: 'Pereybere', products: 'Oil Sprayer' }, next: { deliveryDate: '2026-10-09', qty: 1, region: 'Pereybere', productName: 'Oil Sprayer' } }
  check('#969 Roches Noires offered, Pereybere kept',
    shape(detectAmendments({ ...pere, text: 'We can deliver to Roches Noires as well on Friday 9 October. Or should we keep it scheduled for Pereybere?', regions })), {})
  // #412: two places in one sentence - the appointment town is not the address.
  const gb = { open: { deliveryDate: '2026-10-09', qty: 1, locality: 'Grand Bay', products: 'Oil Sprayer' }, next: { deliveryDate: '2026-10-09', qty: 1, region: 'Grand Bay', productName: 'Oil Sprayer' } }
  check('#412 Grand Bay named, Rose Hill is the appointment',
    shape(detectAmendments({ ...gb, text: 'Noted, we will deliver before 12pm at Grand Bay as you have an appointment in Rose Hill.', regions })), {})
  check('a single other place promised still moves it',
    shape(detectAmendments({ ...gb, text: 'Noted, we will deliver to Rose Hill instead on Friday 9 October.', regions })), { region: 'apply:Rose Hill' })

  // #796 / #643: twins that share their two distinctive words.
  const qc = { open: { deliveryDate: '2026-10-09', qty: 1, locality: 'Quinze Cantons No.2', products: 'Oil Sprayer' }, next: { deliveryDate: '2026-10-09', qty: 1, region: 'Quinze Cantons No.2', productName: 'Oil Sprayer' } }
  check('#796 naming the current twin does not move to the other twin',
    shape(detectAmendments({ ...qc, text: 'Delivery to Quinze Cantons No.2 on Friday 9 October.', regions })), {})
  check('#796 naming the other twin moves and ticks the right one',
    shape(detectAmendments({ ...qc, text: 'Delivery to Quinze Cantons No.1 on Friday 9 October.', regions })), { region: 'apply:Quinze Cantons No.1' })
  const sj = { open: { deliveryDate: '2026-10-09', qty: 1, locality: "Saint Julien d'Hotman", products: 'Oil Sprayer' }, next: { deliveryDate: '2026-10-09', qty: 1, region: "Saint Julien d'Hotman", productName: 'Oil Sprayer' } }
  check('#643 curly apostrophe still names the current twin',
    shape(detectAmendments({ ...sj, text: 'We deliver to Saint Julien d’Hotman on Friday 9 October.', regions })), {})
  check('#643 panel moved to the Village is ticked only when the text says Village',
    shape(detectAmendments({ ...sj, next: { ...sj.next, region: 'Saint Julien Village' }, text: 'We deliver to Saint Julien d’Hotman on Friday.', regions })), { region: 'hold:the message does not state it' })

  check('regionStatedIn: longest full name wins', regionStatedIn('We deliver to Ebene Cybercity on Friday.', regions), 'Ebene Cybercity')
  check('regionStatedIn: two candidates is no answer', regionStatedIn('We deliver to Ebene and to Rose Hill on Friday.', regions), null)
  check('regionStatedIn: a question is no answer', regionStatedIn('Shall we deliver to Rose Hill?', regions), null)

  // #931 Salonee: the draft named Saturday from DELIVERY DAYS AVAILABLE, the panel kept Friday.
  const options = ['2026-10-09', '2026-10-10', '2026-10-12', '2026-10-13']
  check('#931 the reply names Saturday 10 October', dateStatedIn('✔️ Delivery is scheduled on Saturday 10 October 2026', options), '2026-10-10')
  check('two days named is no answer', dateStatedIn('Friday 9 October or Monday 12 October?', options), null)
  check('a day outside our options is ignored', dateStatedIn('Delivery on Sunday 11 October', options), null)
  check('no day named', dateStatedIn('1 x Oil Sprayer - Rs 475', options), null)
}

console.log(failures ? `\n${failures} FAILED\n` : '\nall pinned cases pass\n')
process.exit(failures ? 1 : 0)
