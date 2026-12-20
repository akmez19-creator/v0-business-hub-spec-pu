/**
 * A returning customer on a thread without a number (Messenger, comments) is
 * not asked for it again: the number on their record is a KNOWN FACT, and the
 * confirmation states it (and the address on file) so they can correct it.
 *
 * Run: pnpm exec tsx scripts/check-customer-on-file.ts
 *
 * Marie-Ange Nayna Nauvel, 9 Oct: "Interested can I have 3 black" on the thread
 * that carried her 31 Aug Spatula Tongs confirmation; the panel had found her
 * record and filled Sodnac, the draft still asked "Kindly share your contact
 * number and delivery address".
 */

import { buildAssistSystemPrompt, enforceConfirmationReply, isOrderConfirmationMessage, mentionsPhone, orderConfirmationTemplate, sameAsLastOrderLine } from '@/lib/inbox/assist-prompt'
import { holdInstruction, orderInvitation, purchaseIntent } from '@/lib/inbox/confirmation-gate'
import { uniqueLocalMobile, usableLookupName } from '@/lib/inbox/customer-on-file'

let failures = 0
const check = (name: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) return console.log(`  ok   ${name}`)
  failures++
  console.log(`  FAIL ${name}\n       expected ${e}\n       actual   ${a}`)
}

console.log('\nLOOKUP KEY - only a real full name identifies a customer')
check('full profile name', usableLookupName('Marie-Ange Nayna Nauvel'), 'Marie-Ange Nayna Nauvel')
check('placeholder', usableLookupName('Facebook user'), null)
check('one word', usableLookupName('Kavish'), null)
check('number shown as the name', usableLookupName('+230 5820 7097'), null)
check('empty', usableLookupName(''), null)

console.log('\nONE NUMBER - every row under the name must agree')
check('same line written three ways', uniqueLocalMobile(['5820 7097', '+230 58207097', '23058207097', null]), '58207097')
check('two different people', uniqueLocalMobile(['58207097', '57112233']), null)
check('landline only', uniqueLocalMobile(['2123456']), null)
check('nothing on file', uniqueLocalMobile([]), null)

console.log('\nCONFIRMATION - states what came from the record, never asks for it')
const onFile = { phone: '58207097', locality: 'Sodnac' }
const base = { reply: 'Perfect, Sun Protection Sleeve (Set of 3), all Black. Kindly share your contact number and delivery address to confirm your order.', productName: 'Sun Protection Sleeve', qty: 1, amount: 475, deliveryDate: '2026-10-10', openOrders: [] }
const line = sameAsLastOrderLine(onFile)
check('the line names number and address, no question', line, 'Same as your last order: 5820 7097, delivery to Sodnac - tell us if anything has changed.')
check('number only when the address was given in this chat', sameAsLastOrderLine({ phone: '58207097', locality: null }), 'Same as your last order: 5820 7097 - tell us if anything has changed.')
const built = enforceConfirmationReply({ ...base, onFile })
check('model asked for the number -> rebuilt with the line in front of the template', built, `1 x Sun Protection Sleeve - Rs 475\n${line}\n\n${orderConfirmationTemplate('Saturday 10 October 2026')}`)
check('sending it creates the order (not read as a request for the number)', isOrderConfirmationMessage(built), true)
const withColour = enforceConfirmationReply({ ...base, onFile, askOption: { label: 'colour', values: ['Black', 'White'] }, setSize: 3 })
check('still an order confirmation with the colour question appended', isOrderConfirmationMessage(withColour), true)
check('colour question kept after the template', /Thank you for ordering with us!\n\n[^\n]*Black[^\n]*White/.test(withColour ?? ''), true)
const templated = `1 x Sun Protection Sleeve - Rs 475\n\n${orderConfirmationTemplate('Saturday 10 October 2026')}`
check('model wrote the template but not the number -> rebuilt so the number is shown', enforceConfirmationReply({ ...base, reply: templated, onFile }), `1 x Sun Protection Sleeve - Rs 475\n${line}\n\n${orderConfirmationTemplate('Saturday 10 October 2026')}`)
const stated = `1 x Sun Protection Sleeve - Rs 475\nWe will call 5820 7097 and deliver to Sodnac.\n\n${orderConfirmationTemplate('Saturday 10 October 2026')}`
check('model already states the number -> its wording stands', enforceConfirmationReply({ ...base, reply: stated, onFile }), null)
check('no record -> unchanged behaviour', enforceConfirmationReply({ ...base, reply: templated }), null)
check('mentionsPhone accepts the 4/4 space', mentionsPhone('call 5820 7097 pls', '58207097'), true)
check('mentionsPhone rejects a longer id', mentionsPhone('ref 158207097', '58207097'), false)

console.log('\nPROMPT - the record is a known fact')
const prompt = buildAssistSystemPrompt({ catalogue: [], businessContext: '', deliveryFacts: 'Saturday 10 October (2026-10-10)', nextDelivery: 'Saturday 10 October 2026 (2026-10-10)', knownName: 'Marie-Ange Nayna Nauvel', knownPhone: '58207097', knownPhoneSource: 'record', knownLocality: 'Sodnac', openOrders: [], pastOrders: [] } as unknown as Parameters<typeof buildAssistSystemPrompt>[0])
check('phone on file named as a known fact', /Phone number: 58207097 \(the number on their previous orders/.test(prompt), true)
check('address on file named as a known fact', /Delivery locality: Sodnac/.test(prompt), true)
const typed = buildAssistSystemPrompt({ catalogue: [], businessContext: '', deliveryFacts: '', nextDelivery: '', knownName: '', knownPhone: '58207097', knownPhoneSource: 'conversation', knownLocality: 'Sodnac', openOrders: [], pastOrders: [] } as unknown as Parameters<typeof buildAssistSystemPrompt>[0])
check('typed number: no locality fact (the chat decides)', /Delivery locality:/.test(typed), false)

console.log('\nINTENT - facts on file are not the customer\'s "yes" (Rajen Vayty, 9 Oct: "Hi" was confirmed)')
const pitch = 'Business: Sun Protection Sleeve (Set of 3) is Rs 475, including free home delivery. Which colours would you like, and where should we deliver?'
check('"Hi" under a product post', purchaseIntent('Customer: Hi'), false)
check('"Price plse" after our pitch (Marie-Ange, 8 Oct 21:46)', purchaseIntent(`${pitch}\nCustomer: Price plse`), false)
check('"Interested can I have 3 black" (Marie-Ange, 8 Oct 23:16)', purchaseIntent(`${pitch}\nCustomer: Interested can I have 3 black`), true)
check('"how much?"', purchaseIntent('Customer: how much?'), false)
check('"Do you deliver to Curepipe?" is the ask (agents confirm #108 "Do you delivery Beau bassin please")', purchaseIntent('Customer: Do you deliver to Curepipe?'), true)
check('"Can you send me the price"', purchaseIntent('Customer: Can you send me the price'), false)
check('"send me a photo pls"', purchaseIntent('Customer: send me a photo pls'), false)
check('"at 10 pls" is a time, not a quantity', purchaseIntent('Customer: at 10 pls'), false)
check('"Deliver at 10 pls" is a delivery request', purchaseIntent('Customer: Deliver at 10 pls'), true)
check('"need one pls"', purchaseIntent('Customer: need one pls'), true)
check('"I want 2"', purchaseIntent('Customer: I want 2'), true)
check('"I\'d like to order"', purchaseIntent("Customer: I'd like to order"), true)
check('"2 pls"', purchaseIntent('Customer: 2 pls'), true)
check('"3 black"', purchaseIntent('Customer: 3 black'), true)
check('"How do I order it?"', purchaseIntent('Customer: How do I order it?'), true)
check('"Mo le enn"', purchaseIntent('Customer: Mo le enn'), true)
check('"Je veux 2 svp"', purchaseIntent('Customer: Je veux 2 svp'), true)
check('"Ki prix svp" is a price question', purchaseIntent('Customer: Ki prix svp'), false)
check('"yes" to "Would you like to order one?"', purchaseIntent('Business: EMS Foot Massager is Rs 475, free home delivery. Would you like to order one?\nCustomer: yes'), true)
check('"ok" to "Did you receive it?" is not an order', purchaseIntent('Business: Did you receive it?\nCustomer: ok'), false)
check('"Black" to "which colour would you like?"', purchaseIntent('Business: Which colour would you like?\nCustomer: Black'), true)
check('"Price plse" to "which colour?" is still not an order', purchaseIntent('Business: Which colours would you like, and where should we deliver?\nCustomer: Price plse'), false)
check('"make it 3" counts as a quantity', purchaseIntent('Customer: sorry make it 3'), true)
check('intent before our last confirmation does not carry to a new "Hi"', purchaseIntent(`Customer: I want one\nBusiness: 1 x Spatula Tongs - Rs 475\n${orderConfirmationTemplate('Monday 31 August 2026')}\nCustomer: Hi`), false)
check('intent split across two bubbles', purchaseIntent('Customer: Hello\nCustomer: I need one for my mother'), true)
const places = ['Vacoas', 'Bain Boeuf', 'Glen Park', 'Rose Hill', 'Modern', 'Phoenix', 'Sodnac', 'Bel Air', 'Riche Terre']
check('"Delivery to Bain Boeuf please.." (#1087) names a place', purchaseIntent('Customer: Delivery to Bain Boeuf please..', { localities: places }), true)
check('"VACOAS" alone (#1206) is an address line', purchaseIntent('Customer: VACOAS', { localities: places }), true)
check('"Am in Glen park Vacoas" (#374)', purchaseIntent('Customer: Am in Glen park Vacoas', { localities: places }), true)
check('"is it modern?" is not the locality Modern', purchaseIntent('Customer: is it modern?', { localities: places }), false)
check('"I live in Modern" is', purchaseIntent('Customer: I live in Modern', { localities: places }), true)
check('a long sentence with a single-word town and no cue is not an address', purchaseIntent('Customer: my cousin in law told me about this product and phoenix is nice', { localities: places }), false)
check('"Payment by juice!" (#922) is arranging the order', purchaseIntent('Customer: Payment by juice!'), true)
check('"Livraison vendredi alors" (#264)', purchaseIntent('Customer: Livraison vendredi alors'), true)
check('"Tomorrow then?" (#1030)', purchaseIntent('Customer: Tomorrow then?'), true)
check('"Wen can u deliver" (#1053)', purchaseIntent('Customer: Wen can u deliver'), true)
check('"Can delivery be done on Friday pls?" (#611)', purchaseIntent('Customer: Can delivery be done on Friday pls?'), true)
check('"Do you delivery Beau bassin please" (#108)', purchaseIntent('Customer: Do you delivery Beau bassin please'), true)
check('"Get offers" (#1081) - the offer button, confirmed by the team', purchaseIntent('Customer: Get offers'), true)
check('"Please add washing machine cleaner also" (#532)', purchaseIntent('Customer: Please add washing machine cleaner also'), true)
check('"Faire li 2 pou moi" (#280)', purchaseIntent('Customer: Faire li 2 pou moi'), true)
check('"Sir r u coming today" is about a delivery they expect, not a new order', purchaseIntent('Customer: Sir r u coming today'), false)
check('"not received yet, it was for monday" is not an order', purchaseIntent('Customer: not received yet, it was for monday'), false)
check('"Hi" still nothing, even with the locality list', purchaseIntent('Customer: Hi', { localities: places }), false)
check('"Good afternoon..." (#1157) is a greeting, not a chosen time', purchaseIntent('Customer: Good afternoon...'), false)
check('"Good evening can I have the price pls" (#1669)', purchaseIntent('Customer: Good evening can I have the price pls'), false)
check('"Paid cash" (#1219) is about an order they already have', purchaseIntent('Customer: Paid cash'), false)
check('"Flacq but will contact you next week" (#1629) in an older bubble does not make "Hi" an order', purchaseIntent('Customer: Flacq but will contact you next week\nCustomer: Hi', { localities: ['Flacq'] }), false)
check('"Hello! Can I get more info on this?" is the ad button', purchaseIntent('Customer: Hello! Can I get more info on this?'), false)
check('"Can I get 2 piece plz" (#1170)', purchaseIntent('Customer: Can I get 2 piece plz'), true)
check('"Ste croix caveau" names Sainte Croix', purchaseIntent('Customer: Ste croix caveau Père Laval', { localities: ['Sainte Croix'] }), true)
check('"At rosehill" names Rose Hill', purchaseIntent('Customer: At rosehill', { localities: ['Rose Hill'] }), true)
check('"Lescalier" names L\'Escalier', purchaseIntent('Customer: Lescalier', { localities: ["L'Escalier"] }), true)
check('a shared location pin is the address', purchaseIntent('Customer: Location shared: https://maps.google.com/?q=-20.17,57.44'), true)
const enquiry = holdInstruction('no_intent')
check('hold instruction forbids the template and asks whether to order', /do not[^.]*send the order confirmation template/i.test(enquiry) && /whether they (?:want|would like) to order/i.test(enquiry), true)
check('fallback pitch EN (set product)', orderInvitation('Sun Protection Sleeve', 475, 3, 'Hi'), 'Sun Protection Sleeve (Set of 3) is Rs 475, including free home delivery. Would you like to order one?')
check('fallback pitch FR', orderInvitation('EMS Foot Massager', 475, 0, 'Bonjour, prix svp'), 'EMS Foot Massager est à Rs 475, livraison gratuite à domicile. Souhaitez-vous commander ?')
check('record prompt line no longer says "go straight" unconditionally', /A number on file is not an order/.test(prompt), true)

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed')
process.exit(failures ? 1 : 0)
