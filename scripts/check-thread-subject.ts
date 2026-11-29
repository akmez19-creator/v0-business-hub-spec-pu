/**
 * Pinned cases for "the ad is history once it converted; our own pitch is the
 * subject" (Adav Ramloul, 9 Oct 2026) and the Rs 0 twin it exposed.
 *
 * Run: pnpm exec tsx scripts/check-thread-subject.ts
 *
 * The transcript below is Adav's real thread as the route builds it (platform
 * notices dropped): a W23 Car Phone Holder ad on 20 Sep, order confirmed and
 * delivered; on 8 Oct a comment on our Sun Protection Sleeve reel, answered by
 * the team with his colours; on 9 Oct his locality and number. The draft said
 * "3 x Car Phone Holder - Rs 0".
 */

import { confirmedOnThread, countsWritten, currentEnquiry, decideProduct, enquiryTranscript, pitchedProducts, restateSetCount, setUnits, setsCounted, turnsSinceConfirmation, unitsForSets, type DatedTurn } from '@/lib/inbox/thread-subject'
import { currentPurchaseConsent, orderInvitation } from '@/lib/inbox/confirmation-gate'
import { buildWhatsAppDraftHistory } from '@/lib/whatsapp/draft-policy'
import { matchProductName } from '@/lib/inbox/name-match'
import { buildAssistSystemPrompt } from '@/lib/inbox/assist-prompt'
import { priceFor, setSize, type QuickOrderProduct } from '@/lib/orders/quick-order'

let failures = 0
const check = (name: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) return console.log(`  ok   ${name}`)
  failures++
  console.log(`  FAIL ${name}\n       expected ${e}\n       actual   ${a}`)
}

type P = QuickOrderProduct & { aliases: string[] }
const product = (id: string, name: string, price: number, extra: Partial<P> = {}): P =>
  ({ id, name, price, bundle_prices: {}, is_b1g1: false, sold_out: false, aliases: [], ...extra }) as P

const mirror = product('mirror', 'Mirror Car phone holder', 0)
const twin = product('twin', 'Car Phone Holder', 0)
const sendem = product('sendem', 'Sendem Car Phone Holder', 475, { aliases: ['W23 Car Phone Holder'] })
const sleeve = product('sleeve', 'Sun Protection Sleeve', 0, { bundle_prices: { '3': 475 } })
const windowCleaner = product('mwc', 'Magnetic Window Cleaner', 475)
const catCutter = product('cat', 'Cat Cardboard Cutter', 375)
const catalogue = [mirror, twin, sendem, sleeve, windowCleaner, catCutter]

const CONFIRMATION = `1 x W23 Car Phone Holder - Rs 475\n🎉 Order Confirmation 🎉\nYour order has been confirmed!\n\n📦 Delivery Date:\n✔️ Delivery is scheduled on Monday 21 September 2026\n\n💳 Payment Options:\n-On Delivery: Cash / MCB Juice\n-Before Delivery: MCB Juice / Bank Transfer\n\n📌 Delivery Free\n\n⏰ Delivery Time:\nOur rider will call to confirm the delivery time and location.\nTime depends on the rider's route for the day.\n\nThank you for ordering with us!`
const PITCH = 'Hello! Sun Protection Sleeve - Set of 3 is Rs 475 per set, and you want 2 sets in Black and 1 set in Beige (skin color). Can you please share your contact number and where to deliver?'
const adav = [
  'Business: Adav Ramloul replied to an ad.',
  'Business: Hi, Adav! Please let us know how we can help you.',
  'Customer: Hello',
  'Business: Thanks Adav! Contact number for delivery please?',
  'Customer: 55364277',
  'Business: Where do you want your products to be delivered at?',
  'Customer: Montagne blanche',
  `Business: ${CONFIRMATION}`,
  `Business: ${PITCH}`,
  'Customer: Montagne blanche',
  'Customer: 55364277',
].join('\n')

const never = () => false
const pastW23 = (p: { name: string }) => p.name === 'Sendem Car Phone Holder'

console.log('\nThe ad product resolves to the row its alias names, not a twin that contains the words')
check('"W23 Car Phone Holder" -> Sendem (exact alias beats fuzzy name)', matchProductName('W23 Car Phone Holder', catalogue)?.name, 'Sendem Car Phone Holder')
check('"Car Phone Holder" -> the row of that exact name', matchProductName('Car Phone Holder', catalogue)?.name, 'Car Phone Holder')
check('"Sendem Car Phone Holder" -> itself', matchProductName('Sendem Car Phone Holder', catalogue)?.name, 'Sendem Car Phone Holder')
check('a near-miss still resolves when unique ("Sun Protection Sleeves")', matchProductName('Sun Protection Sleeves', catalogue)?.name, 'Sun Protection Sleeve')
check('"phone holder" sits in two names -> null for the agent to choose', matchProductName('phone holder', [mirror, twin]), null)
check('...but a unique alias containing it still resolves (existing alias fallback)', matchProductName('phone holder', catalogue)?.name, 'Sendem Car Phone Holder')

console.log('\nWhat the thread is about now')
check('an order was confirmed on this thread', confirmedOnThread(adav), true)
check('turns since the confirmation = our pitch + his two answers', turnsSinceConfirmation(adav).map((t) => `${t.from}:${t.text.slice(0, 20)}`), ['business:Hello! Sun Protectio', 'customer:Montagne blanche', 'customer:55364277'])
check('our own reply since then pitched exactly the sleeve', pitchedProducts(adav, catalogue).map((p) => p.name), ['Sun Protection Sleeve'])
check('before the confirmation nothing was pitched by name', pitchedProducts(adav.split('\nBusiness: Hello! Sun')[0], catalogue), [])
check('the confirmation header itself is not a pitch (nothing after it)', pitchedProducts(adav.split(`\nBusiness: ${PITCH}`)[0], catalogue), [])
check('longest name wins when one sits inside another', pitchedProducts('Business: Sendem Car Phone Holder is Rs 475 with free delivery - would you like one?', catalogue).map((p) => p.name), ['Sendem Car Phone Holder'])
check('a two-word alias in our reply names the product', pitchedProducts('Business: The W23 Car Phone Holder is Rs 475.', catalogue).map((p) => p.name), ['Sendem Car Phone Holder'])
check('two products pitched -> both listed (no single subject)', pitchedProducts('Business: We have the Magnetic Window Cleaner at Rs 475 and the Cat Cardboard Cutter at Rs 375.', catalogue).map((p) => p.name).sort(), ['Cat Cardboard Cutter', 'Magnetic Window Cleaner'])

console.log('\nDeciding the product')
const adavInput = { adProduct: sendem, adConverted: true, pitched: [sleeve], afterSales: false, customerNamesIt: never, heldBefore: pastW23 }
check('Adav: model said the Rs 0 twin -> the pitched sleeve', decideProduct({ ...adavInput, modelProduct: twin }), { product: sleeve, source: 'pitched' })
check('Adav: model said the old ad product -> the pitched sleeve', decideProduct({ ...adavInput, modelProduct: sendem }), { product: sleeve, source: 'pitched' })
check('Adav: model said nothing -> the pitched sleeve, not the stale ad', decideProduct({ ...adavInput, modelProduct: null }), { product: sleeve, source: 'pitched' })
check('Adav: model said the sleeve -> kept as the model\'s', decideProduct({ ...adavInput, modelProduct: sleeve }), { product: sleeve, source: 'model' })
check('customer names the model\'s product in their own words -> the model wins over the pitch', decideProduct({ ...adavInput, modelProduct: sendem, customerNamesIt: (p) => p.id === 'sendem' }), { product: sendem, source: 'model' })
check('converted ad, nothing pitched, model empty -> no product (ask), never the old ad', decideProduct({ adProduct: sendem, adConverted: true, pitched: [], afterSales: false, modelProduct: null, customerNamesIt: never, heldBefore: pastW23 }), { product: null, source: 'none' })
check('converted ad, nothing pitched, model picks something unnamed -> the model (ad cannot override)', decideProduct({ adProduct: sendem, adConverted: true, pitched: [], afterSales: false, modelProduct: sleeve, customerNamesIt: never, heldBefore: pastW23 }), { product: sleeve, source: 'model' })
const fresh = { adProduct: windowCleaner, adConverted: false, pitched: [] as P[], afterSales: false, customerNamesIt: never, heldBefore: never }
check('fresh lead (Roshni): model picked an unnamed product -> the ad wins', decideProduct({ ...fresh, modelProduct: catCutter }), { product: windowCleaner, source: 'ad' })
check('fresh lead: model picked the ad product -> model', decideProduct({ ...fresh, modelProduct: windowCleaner }), { product: windowCleaner, source: 'model' })
check('fresh lead: model empty -> the ad fills it', decideProduct({ ...fresh, modelProduct: null }), { product: windowCleaner, source: 'ad' })
check('fresh lead: our reply pitched the model\'s pick -> the ad does NOT swap it back', decideProduct({ ...fresh, pitched: [catCutter], modelProduct: catCutter }), { product: catCutter, source: 'model' })
check('fresh lead: customer named the model\'s pick -> model', decideProduct({ ...fresh, modelProduct: catCutter, customerNamesIt: (p) => p.id === 'cat' }), { product: catCutter, source: 'model' })
check('fresh lead: customer bought the model\'s pick before -> model', decideProduct({ ...fresh, modelProduct: catCutter, heldBefore: (p) => p.id === 'cat' }), { product: catCutter, source: 'model' })
check('after-sales: the model\'s read, never the ad', decideProduct({ ...fresh, afterSales: true, modelProduct: catCutter }), { product: catCutter, source: 'model' })
check('after-sales with nothing from the model -> none', decideProduct({ ...fresh, afterSales: true, modelProduct: null }), { product: null, source: 'none' })

console.log('\nSets are booked as units')
check('"2 sets in Black and 1 set in Beige" counts 3 sets', setsCounted(PITCH), 3)
check('"Set of 3" is a name, not a count', setsCounted('Sun Protection Sleeve - Set of 3 is Rs 475'), null)
check('"3 sets" counts 3', setsCounted('I want 3 sets please'), 3)
check('"can I have 3 black" names no sets', setsCounted('Interested can I have 3 black'), null)
check('"a set" / "the set" are not counts', setsCounted('I want a set, the set in black'), null)
check('"2 set of 3" counts 2', setsCounted('2 set of 3 svp'), 2)
check('"x2 sets" counts 2', setsCounted('x2 sets'), 2)
check('"deux sets" counts 2', setsCounted('je veux deux sets'), 2)
const since = turnsSinceConfirmation(adav).map((t) => t.text).join('\n')
check('Adav: model qty 3 on a Set of 3 with 3 sets counted -> 9 units', unitsForSets({ modelQty: 3, setSize: setSize(sleeve), textSinceConfirmation: since }), 9)
check('model already counted units (9) -> left alone', unitsForSets({ modelQty: 9, setSize: 3, textSinceConfirmation: since }), null)
check('model qty 1 (the floor) with "2 sets" -> 6', unitsForSets({ modelQty: 1, setSize: 3, textSinceConfirmation: 'Customer: 2 sets please' }), 6)
check('model qty 2 with "1 set" said -> left alone (2 singles)', unitsForSets({ modelQty: 2, setSize: 3, textSinceConfirmation: 'Customer: 1 set' }), null)
check('not a set product -> never touched', unitsForSets({ modelQty: 3, setSize: 0, textSinceConfirmation: since }), null)
check('Adav books 9 sleeves = 3 sets = Rs 1,425', priceFor(sleeve, 9), 1425)
check('qty 3 would have been one set at Rs 475', priceFor(sleeve, 3), 475)

console.log('\nAn unpriced product can never be confirmed')
check('the Rs 0 twin prices at 0 for any qty', [priceFor(twin, 1), priceFor(twin, 3)], [0, 0])
const prompt = buildAssistSystemPrompt({ catalogue: [twin, sleeve], businessContext: '', deliveryFacts: 'Saturday (2026-10-10)', nextDelivery: 'Saturday 10 October 2026 (2026-10-10)', knownName: 'Adav Ramloul', knownPhone: null, productHint: 'Sendem Car Phone Holder', adName: 'MBM - W23 Car Phone Holder - 2', adConverted: true, pitchedProduct: 'Sun Protection Sleeve' })
check('prompt: an unpriced product is listed as PRICE NOT SET, never "Rs 0"', [/Car Phone Holder: PRICE NOT SET/.test(prompt), /Car Phone Holder: Rs 0/.test(prompt)], [true, false])
  check('prompt: a set product says one set is the norm and only "sets" multiplies', /Sun Protection Sleeve: Rs 475 \(Set of 3 - sold only as a set of 3, customers nearly always buy one: "3 pcs" = 1 set = qty 3; only "2 sets" = qty 6\)/.test(prompt), true)
  check('prompt: the quantity rule names the one-set phrasings and the confirmation example is one set', [/"3 pairs", "3 noir", "all 3 black", "2 black and 1 cream"[^.]*ONE set/.test(prompt), /1 x Sun Protection Sleeve - Set of 3 - Rs 475/.test(prompt), /3 x Sun Protection Sleeve - Set of 3 - Rs 1,425/.test(prompt)], [true, true, false])

  // Set quantity from the customer's words (11 Oct): 39 sleeve sends in 14 days booked 3 sets for one.
  const one = (text: string | string[], modelQty = 9) => setUnits({ modelQty, setSize: 3, customerTexts: Array.isArray(text) ? text : [text] })
  check('sets: "3 pairs" with the model at 9 is one set (3 units)', one('3 pairs for rs475, 1 black 1 cream 1 pink'), 3)
  check('sets: "3 noir pou moi" is one set', one('3 noir pou moi svp'), 3)
  check('sets: "2 black, 1 cream" is one set', one('2 black, 1 cream pls'), 3)
  check('sets: "Need 3, 2black and 1 beige" is one set', one('Need 3, 2black and 1 beige Olivia Bel air R /S 58538326'), 3)
  check('sets: "3 pairs,1 black,1 white and 1 Grey" is one set', one('hello,can I have 3 pairs,1 black,1 white and 1 Grey at central Flacq'), 3)
  check('sets: "trois couleurs différentes" is one set', one('je veux les trois couleurs differentes'), 3)
  check('sets: "1 set of 3 pairs" is one set', one('1 set of 3 pairs black'), 3)
  check('sets: "3 pairs 4 me plz" - text-speak 4 is not a count', one('3 pairs 4 me plz'), 3)
  check('sets: "need 3..one pair each colour" is one set', one('Hi.. need 3..one pair each colour.'), 3)
  check('sets: "un numero de contact" - the article is not a count', one('mo besoin 3 a curpipe. possible envois moi un numero de contact merci'), 3)
  check('sets: no count at all with the model at 9 is one set', one('Yes confirm, Rose Hill, 5712 3456'), 3)
  check('sets: a phone number and a price are not counts', one('57123456, rs 475 ok, 15hr delivery, Rs 1 425'), 3)
  check('sets: "Saturday 17 oct" is a date, "2 pairs" is one set', one(['Need 2 pairs please', 'No please Better next Saturday 17 oct then'], 6), 3)
  check('sets: "Apt 45 Avenue" is a house number', one(['2 black 1 cream', 'Apt 45 Avenue Residence, Quatre Bornes'], 9), 3)
  check('sets: "2 sets" stays 2 sets (6 units)', one('2 sets please, black and cream'), 6)
  check('sets: "2 sets black + 1 set beige" is 3 sets (9 units)', one('2 sets in Black and 1 set in Beige', 3), 9)
  check('sets: "1 set ... and another set ..." is two sets', [one('give me 1 set with black, white and grey And another set with black, white and beige', 6), one('give me 1 set with black, white and grey And another set with black, white and beige', 3)], [null, 6])
  check('sets: "1 set only" then "1 set of 3" is ONE set, not two', one(['I need 2 pairs', '1 pair black and 1 pair beige', 'No 1 set only', '1 set of 3'], 3), null)
  check('sets: "Not 4set only 4 piece" then "One set" is one set', [one(['Can I take4', 'Not 4set only 4 piece', 'One set'], 3), one(['Can I take4', 'Not 4set only 4 piece', 'One set'], 12)], [null, 3])
  check('sets: "2 blacks, 3 nude and 1 white" is two sets - the model stands', one('hello. Can I have 2 blacks, 3 nude and 1 white please?', 6), null)
  check('sets: "6" without the word sets is six units - the model stands', one('I want 6, 3 black 3 cream', 6), null)
  check('sets: "2 black 2 cream" is more than a set - the model stands', one('2 black 2 cream'), null)
  check('sets: "12 pairs" is a count, two digits before a counted noun', countsWritten('12 pairs please'), [12])
  check('sets: "Quatre Bornes" is a place, not four', countsWritten('Apt 45 Avenue Residence, Quatre Bornes'), [])
  check('sets: "Not 4set only 4 piece" denies the set count', setsCounted('Not 4set only 4 piece'), null)
  check('sets: "Not 4set only 4 piece" - four pieces is past a set, the model stands', one('Not 4set only 4 piece', 4), null)
  check('sets: "2 set of 3" with the model at 2 is UNDER-booked - two sets (6)', one('Ok I need 2 set of 3', 2), 6)
  check('sets: the model already at one set changes nothing', one('3 pairs', 3), null)
  check('sets: a single-unit product is never touched', setUnits({ modelQty: 2, setSize: 1, customerTexts: ['2 pcs'] }), null)
  check('sets: "pair of three set" counts the pack, not three packs', setsCounted('I want a pair of three set'), null)
  const restated = restateSetCount('Order confirmation:\n3 x Sun Protection Sleeve - Set of 3 - Rs 1,425\nDelivery Saturday. Total Rs 1425.', { productName: 'Sun Protection Sleeve', setSize: 3, fromQty: 9, toQty: 3, fromAmount: 1425, toAmount: 475 })
  check('sets: the prose is restated to one set and the set price', [/1 x Sun Protection Sleeve - Set of 3 - Rs 475/.test(restated), /Total Rs 475\./.test(restated), /1,?425/.test(restated)], [true, true, false])
  check('sets: nothing to restate leaves the text alone', restateSetCount('1 x Sun Protection Sleeve - Set of 3 - Rs 475', { productName: 'Sun Protection Sleeve', setSize: 3, fromQty: 3, toQty: 3, fromAmount: 475, toAmount: 475 }), '1 x Sun Protection Sleeve - Set of 3 - Rs 475')
check('prompt: the subject is the pitched product and the old ad is named as older', [/THE CURRENT SUBJECT IS "Sun Protection Sleeve"/.test(prompt), /NOT the ad that first opened the chat \("MBM - W23 Car Phone Holder - 2" -> "Sendem Car Phone Holder"\), which is older/.test(prompt), /AD THE CUSTOMER CLICKED/.test(prompt)], [true, true, false])
const historyOnly = buildAssistSystemPrompt({ catalogue: [sendem], businessContext: '', deliveryFacts: '', nextDelivery: '', knownName: '', knownPhone: null, productHint: 'Sendem Car Phone Holder', adName: 'MBM - W23 Car Phone Holder - 2', adConverted: true })
check('prompt: a converted ad with no new pitch is EARLIER AD, not the subject', [/EARLIER AD: "MBM - W23 Car Phone Holder - 2"/.test(historyOnly), /AD THE CUSTOMER CLICKED/.test(historyOnly)], [true, false])
const freshPrompt = buildAssistSystemPrompt({ catalogue: [sendem], businessContext: '', deliveryFacts: '', nextDelivery: '', knownName: '', knownPhone: null, productHint: 'Sendem Car Phone Holder', adName: 'MBM - W23 Car Phone Holder - 2' })
check('prompt: a fresh lead keeps the clicked-ad wording', /AD THE CUSTOMER CLICKED: "MBM - W23 Car Phone Holder - 2" -> catalogue product "Sendem Car Phone Holder"/.test(freshPrompt), true)

console.log('\nReturning customer: only the current enquiry can authorize a booking')
const at = (value: string) => Date.parse(value)
const oldAt = at('2026-11-16T17:34:00Z')
const inboundAt = at('2026-11-24T09:59:00Z')
const clickAt = '2026-11-24T09:59:03Z'
const oldTurns: DatedTurn[] = [
  { from: 'business', text: 'Order Confirmation: Ice Cube Mold', at: oldAt - 60_000 },
  { from: 'customer', text: 'Cash on delivery', at: oldAt },
  { from: 'business', text: 'Payment method noted.', at: oldAt },
]
const quoted: DatedTurn[] = [...oldTurns, { from: 'customer', text: 'Price pls', at: inboundAt }]
const whatsappHistory = buildWhatsAppDraftHistory(quoted.map(({ from, text, at }) => ({ direction: from === 'customer' ? 'in' : 'out', type: 'text', body: text, at })))
check('stored WhatsApp timestamps survive rendering without leaking into the transcript', [whatsappHistory.turns, whatsappHistory.transcript], [quoted, enquiryTranscript(quoted)])
const reopened = currentEnquiry(whatsappHistory.turns, clickAt)
check('an ad click timestamp from WhatsApp starts a fresh enquiry without a button greeting', [reopened.freshAd, reopened.restarted, enquiryTranscript(reopened.turns)], [true, true, 'Customer: Price pls'])
check('old cash-on-delivery and the new ad click do not authorize an order', currentPurchaseConsent(reopened.turns), { consent: false, priceQuestion: true, invitation: null, productId: null, quoted: false })
check('an older ad from before the confirmation cannot carry forward', currentEnquiry(quoted, '2026-11-16T17:20:00Z').freshAd, false)
const invitation = orderInvitation('Gap Storage', 475, 1, 'Price pls', 'English')
check('quote contains the new item and asks for consent without confirming', invitation, 'Gap Storage is Rs 475, including free home delivery. Would you like to order one?')
const inviteTurn: DatedTurn = { from: 'business', text: invitation, at: inboundAt + 60_000 }
const yesTurn: DatedTurn = { from: 'customer', text: 'Yes please', at: inboundAt + 90_000 }
const followUp = currentEnquiry([...quoted, inviteTurn, yesTurn], clickAt)
const namedTestProduct = (text: string) => text.includes('Gap Storage') ? 'gap-storage' : text.includes('Ice Cube Mold') ? 'mold' : null
check('a current yes after the quoted item is valid consent', currentPurchaseConsent(followUp.turns, namedTestProduct), { consent: true, priceQuestion: false, invitation, productId: 'gap-storage', quoted: true })
const longDelay = currentEnquiry([...quoted, inviteTurn, { ...yesTurn, at: at('2026-11-27T10:00:00Z') }], clickAt)
check('a yes several days later does not accept an expired invitation', [longDelay.freshAd, currentPurchaseConsent(longDelay.turns).consent], [false, false])
check('an OK after a general quote leaves a price enquiry unapproved', currentPurchaseConsent([{ from: 'customer', text: 'Price?' }, { from: 'business', text: 'Gap Storage is Rs 475.' }, { from: 'customer', text: 'OK' }]), { consent: false, priceQuestion: true, invitation: null, productId: null, quoted: false })
check('an OK after a colour list is not consent', currentPurchaseConsent([{ from: 'business', text: 'The colours are grey and black. Which colour?' }, { from: 'customer', text: 'OK' }]).consent, false)
check('an explicit buy and then a delivery detail still counts', currentPurchaseConsent([{ from: 'customer', text: 'I’ll take one' }, { from: 'business', text: 'Where should we deliver?' }, { from: 'customer', text: 'Rose Hill' }]).consent, true)
check('a newer price question overrides earlier interest or consent', currentPurchaseConsent([{ from: 'customer', text: 'Please book one' }, { from: 'customer', text: 'Komie sa?' }]).priceQuestion, true)
check('conditional buying language is not consent', currentPurchaseConsent([{ from: 'customer', text: 'I’ll take one if it is the right size' }]).consent, false)
check('a product followed by a price question is still an enquiry', currentPurchaseConsent([{ from: 'customer', text: 'Gap Storage price?' }]).priceQuestion, true)
check('a different product does not inherit consent', currentPurchaseConsent([{ from: 'customer', text: 'Please book one' }, { from: 'customer', text: 'Ice Cube Mold' }], (text) => text.includes('Ice Cube Mold') ? 'mold' : null, 'gap-storage').consent, false)
check('an agreeing customer can still ask a separate delivery question after consent', currentPurchaseConsent([{ from: 'customer', text: 'Je veux commander' }, { from: 'customer', text: 'Livraison le vendredi ?' }]).consent, true)
check('a quote without an invitation is not accepted by OK plus old details', currentPurchaseConsent([
  { from: 'business', text: 'Gap Storage is Rs 475, with free delivery.' }, { from: 'customer', text: 'OK' },
  { from: 'customer', text: 'Same address and cash as last time' },
], namedTestProduct), { consent: false, priceQuestion: false, invitation: null, productId: null, quoted: true })
check('requesting information about a named product is not consent', currentPurchaseConsent([{ from: 'customer', text: 'I want to know how Gap Storage works' }], namedTestProduct).consent, false)
check('explicit add-on instruction can authorize the named item', currentPurchaseConsent([{ from: 'customer', text: 'I already ordered. Please add Gap Storage too.' }], namedTestProduct).productId, 'gap-storage')
check('asking to add an address is not an add-on', currentPurchaseConsent([{ from: 'customer', text: 'Please add my new delivery address' }], namedTestProduct).consent, false)
check('asking for one more day is not an add-on', currentPurchaseConsent([{ from: 'customer', text: 'I need one more day' }], namedTestProduct, 'gap-storage').consent, false)
check('asking for an invoice for the item is not an order', currentPurchaseConsent([{ from: 'customer', text: 'I need my invoice for Gap Storage' }], namedTestProduct).consent, false)
check('an old explicit order is not consent for the newly quoted product', currentPurchaseConsent([
  { from: 'customer', text: 'I want Gap Storage' }, { from: 'business', text: 'Ice Cube Mold is Rs 475.' }, { from: 'customer', text: 'Okay' },
], namedTestProduct).consent, false)
check('a human-written confirmation cuts off consent earlier in the same day', currentEnquiry([
  { from: 'customer', text: 'I want Gap Storage' }, { from: 'business', text: 'Your order for Gap Storage is booked.' }, { from: 'customer', text: 'Same address please' },
], null).turns, [{ from: 'customer', text: 'Same address please' }])

// Joanna (24-25 Nov): Make Up Pen ad, our quote asked where to deliver, she answered with
// her place, the next draft asked her AGAIN whether she wanted to order, and "Bjr oui" was
// not read as a yes because of the greeting in front.
const namesPen = (text: string) => text.includes('Make Up Pen') ? 'pen' : null
const isPlace = (text: string) => /curepipe/i.test(text)
const joanna: DatedTurn[] = [
  { from: 'customer', text: 'Bonjour ! Puis-je en savoir plus à ce sujet ?' },
  { from: 'business', text: 'Make Up Pen - Set de 3 à Rs 475. Livraison gratuite. Où souhaitez-vous la livraison ?' },
  { from: 'customer', text: 'À curepipe forest side' },
]
check('a delivery place given in answer to our quote question is the order', currentPurchaseConsent(joanna, namesPen, 'pen', isPlace).productId, 'pen')
check('the same answer without a recognisable place or number is not', currentPurchaseConsent(joanna, namesPen, 'pen').consent, false)
check('a place answer to a quote that asked nothing is not consent', currentPurchaseConsent([joanna[0], { from: 'business', text: 'Make Up Pen - Set de 3 à Rs 475.' }, joanna[2]], namesPen, 'pen', isPlace).consent, false)
check('a question in the answer is not consent', currentPurchaseConsent([...joanna.slice(0, 2), { from: 'customer', text: 'Curepipe, livraison quand ?' }], namesPen, 'pen', isPlace).consent, false)
check('a greeted yes to our invitation is a yes', currentPurchaseConsent([
  ...joanna, { from: 'business', text: orderInvitation('Make Up Pen - Set of 3', 475, 3, 'À curepipe forest side', 'French') }, { from: 'customer', text: 'Bjr oui' },
], namesPen, 'pen').consent, true)
  check('a B1G1 product is quoted with its offer', orderInvitation('500G Waterproof Sealer', 475, 0, 'Price pls', 'English', true), '500G Waterproof Sealer is Rs 475 (Buy 1 Get 1 Free), including free home delivery. Would you like to order one?')
  check('a B1G1 quote in French', orderInvitation('Bath Mat', 475, 0, 'Prix ?', 'French', true), 'Bath Mat est à Rs 475 (1 acheté = 1 offert), livraison gratuite à domicile. Souhaitez-vous commander ?')
  check('"Yes please" accepts a B1G1 invitation', currentPurchaseConsent([{ from: 'business', text: orderInvitation('Bath Mat', 475, 0, 'Price', 'English', true) }, { from: 'customer', text: 'Yes please' }]).consent, true)
  // Soorlah (29 Nov): "Helo can I have this item pls" with the ad screenshot, later "Yes, I'm still interested."
  const namesPenSet = (t: string) => /make up pen/i.test(t) ? 'pen' : null
  check('"can I have this item pls" is an order', currentPurchaseConsent([{ from: 'customer', text: 'Helo can I have this item pls' }], namesPenSet, 'pen').consent, true)
  check('"Can I have this in blue?" is a question, not an order', currentPurchaseConsent([{ from: 'customer', text: 'Can I have this in blue?' }], namesPenSet, 'pen').consent, false)
  check('"Yes, I\'m still interested." after our quote is the yes', currentPurchaseConsent([{ from: 'business', text: 'Make Up Pen - Set of 3, Rs 475. Which village or town for delivery?' }, { from: 'customer', text: 'Qbornes' }, { from: 'business', text: 'If you’re still interested in the Make Up Pen set, let me know.' }, { from: 'customer', text: "Yes, I'm still interested." }], namesPenSet, 'pen').consent, true)
  check('"Not interested anymore" is not', currentPurchaseConsent([{ from: 'business', text: 'Make Up Pen - Set of 3, Rs 475.' }, { from: 'customer', text: 'Not interested anymore' }], namesPenSet, 'pen').consent, false)
  // Cot (29 Nov): invitation + "Where to deliver?" as two messages, then "Ouii" + "La preneuse".
  const robotInvite = orderInvitation('Automatic Sweeping Robot', 675, 0, 'Bonjour', 'French')
  const namesRobot = (t: string) => /sweeping robot/i.test(t) ? 'robot' : null
  const isPreneuse = (t: string) => /preneuse/i.test(t)
  check('"Ouii" after our two-message invitation is a yes', currentPurchaseConsent([{ from: 'business', text: robotInvite }, { from: 'business', text: 'Where to deliver?' }, { from: 'customer', text: 'Ouii' }], namesRobot, 'robot').consent, true)
  check('the place after "Ouii" still answers our question', currentPurchaseConsent([{ from: 'business', text: robotInvite }, { from: 'business', text: 'Where to deliver?' }, { from: 'customer', text: 'Ouii' }, { from: 'customer', text: 'La preneuse' }], namesRobot, 'robot', isPreneuse).consent, true)
  check('a question to our two-message invitation is not consent', currentPurchaseConsent([{ from: 'business', text: robotInvite }, { from: 'business', text: 'Where to deliver?' }, { from: 'customer', text: 'Livraison quand ?' }], namesRobot, 'robot', isPreneuse).consent, false)
  check('four unrelated answers later, a yes no longer answers the invitation', currentPurchaseConsent([{ from: 'business', text: robotInvite }, { from: 'customer', text: 'Hmm' }, { from: 'customer', text: 'Let me think' }, { from: 'customer', text: 'Maybe' }, { from: 'customer', text: 'Ouii' }], namesRobot, 'robot').consent, false)
  check('a row named what we wrote beats a row that only has it as an alias', pitchedProducts(`Business: ${robotInvite}`, [{ id: 'a', name: 'Sweeping Robot', aliases: ['Automatic Sweeping Robot'] }, { id: 'b', name: 'Automatic Sweeping Robot', aliases: [] }] as never).map((p: { id: string }) => p.id), ['b'])
  const moldInvite = orderInvitation('Ice Cube Mold', 475, 3, 'Prix ?', 'French')
check('"Mais oui, une commande (lot de 3)." accepts the invitation', currentPurchaseConsent([{ from: 'business', text: moldInvite }, { from: 'customer', text: 'Mais oui, une commande(lot de 3).' }]).consent, true)
check('"Oui oui." accepts the invitation', currentPurchaseConsent([{ from: 'business', text: moldInvite }, { from: 'customer', text: 'Oui oui.' }]).consent, true)
check('"Yes. Cash on delivery, Rose Hill, 57000000" accepts the invitation', currentPurchaseConsent([{ from: 'business', text: invitation }, { from: 'customer', text: 'Yes. Cash on delivery, Rose Hill, 57000000' }]).consent, true)
check('"Yes but how much is delivery?" does not', currentPurchaseConsent([{ from: 'business', text: invitation }, { from: 'customer', text: 'Yes but how much is delivery?' }]).consent, false)
check('"Ok if it is available on Friday" does not', currentPurchaseConsent([{ from: 'business', text: invitation }, { from: 'customer', text: 'Ok if it is available on Friday' }]).consent, false)
check('"Suis pas intereser" does not', currentPurchaseConsent([{ from: 'business', text: moldInvite }, { from: 'customer', text: 'Suis pas intereser' }]).consent, false)
check('a greeting alone is not a yes', currentPurchaseConsent([
  ...joanna, { from: 'business', text: orderInvitation('Make Up Pen - Set of 3', 475, 3, 'À curepipe forest side', 'French') }, { from: 'customer', text: 'Bonjour' },
], namesPen, 'pen').consent, false)

// Asmita (25 Nov): "Hi can I have 2 plz" -> quote + "Where to deliver?" -> "Riviere du rempart" -> invitation -> "Two"
const namesHose = (text: string) => text.includes('Hose Nozzle Gun Set') ? 'hose' : null
const asmita: DatedTurn[] = [
  { from: 'customer', text: 'Hello! Can I get more info on this?' }, { from: 'customer', text: 'Hi can I\nHave 2 plz' },
  { from: 'business', text: 'Hose Nozzle Gun Set Rs 475 (2 for Rs 775). Free home delivery. Where to deliver?' },
]
check('"can I have 2 plz" is an order', currentPurchaseConsent(asmita.slice(0, 2), namesHose, 'hose').consent, true)
check('the place after our "Where to deliver?" keeps the order', currentPurchaseConsent([...asmita, { from: 'customer', text: 'Riviere du rempart' }], namesHose, 'hose', (t) => /rempart/i.test(t)).consent, true)
check('"Two" after our invitation is an order', currentPurchaseConsent([{ from: 'business', text: orderInvitation('Hose Nozzle Gun Set', 475, 0, 'hi', 'English') }, { from: 'customer', text: 'Two' }], namesHose, 'hose').consent, true)
check('a count after a plain quote answers the price question and orders', currentPurchaseConsent([{ from: 'customer', text: 'Price?' }, { from: 'business', text: 'Hose Nozzle Gun Set is Rs 475.' }, { from: 'customer', text: '2 pls' }], namesHose, 'hose'), { consent: true, priceQuestion: false, invitation: 'Hose Nozzle Gun Set is Rs 475.', productId: 'hose', quoted: true })
check('a place after a plain quote ends the price question without ordering', currentPurchaseConsent([{ from: 'customer', text: 'Price?' }, { from: 'business', text: 'Hose Nozzle Gun Set is Rs 475.' }, { from: 'customer', text: 'Riviere du rempart' }], namesHose, 'hose', () => true), { consent: false, priceQuestion: false, invitation: null, productId: null, quoted: true })
check('"2 days?" after a quote is a question, not a count', currentPurchaseConsent([{ from: 'business', text: 'Hose Nozzle Gun Set is Rs 475.' }, { from: 'customer', text: '2 days?' }], namesHose, 'hose').consent, false)

const clarify = 'Is this about your existing order, or would you like to place a new one?'
check('"Existing order" answering our clarification is not consent for a new order', currentPurchaseConsent([
  { from: 'customer', text: 'I would like to order tw0 guns' }, { from: 'customer', text: '2 for 775' }, { from: 'business', text: clarify },
  { from: 'customer', text: 'When will they be delivered?' }, { from: 'customer', text: 'Existing order' },
], namesHose, 'hose').consent, false)
check('"A new one please" answering the clarification keeps the order', currentPurchaseConsent([
  { from: 'customer', text: 'I would like to order two' }, { from: 'business', text: clarify }, { from: 'customer', text: 'A new one please' },
], namesHose, 'hose').consent, true)
check('"when is my order coming" is about the existing order', currentPurchaseConsent([{ from: 'customer', text: 'Please book one' }, { from: 'customer', text: 'When is my order coming?' }], namesHose, 'hose').consent, false)

const addonInvitation = 'Gap Storage is Rs 475. Would you like to add one to your order?'
const acceptedAddon: DatedTurn[] = [{ from: 'business', text: addonInvitation }, { from: 'customer', text: 'Yes please' }]
check('yes to a current named add-on invitation is consent', currentPurchaseConsent(acceptedAddon, namedTestProduct).productId, 'gap-storage')
const completedAddon = currentEnquiry([...acceptedAddon,
  { from: 'business', text: '1 x Gap Storage - Rs 475 added to your order.' }, { from: 'customer', text: 'OK' },
], null)
check('the OK after a booked add-on does not book another', [completedAddon.turns.length, currentPurchaseConsent(completedAddon.turns, namedTestProduct).consent], [1, false])

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed')
process.exit(failures ? 1 : 0)
