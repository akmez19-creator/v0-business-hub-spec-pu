/**
 * A thread whose customer side is only gap markers gets the team's opener;
 * one real word (or a photo the AI read) goes to the model as before.
 *
 * Run: pnpm exec tsx scripts/check-unreadable-opener.ts
 */

import { asksForPhoneNumber, isOrderConfirmationMessage, orderConfirmationTemplate } from '@/lib/inbox/assist-prompt'
import { customerLanguage } from '@/lib/inbox/customer-language'
import { hasReadableCustomerWords, UNREADABLE_OPENER } from '@/lib/inbox/opener'
import { ATTACHMENT_MARKER, MISSING_TEXT_MARKER, TRUNCATED_MARKER, UNAVAILABLE_MARKER } from '@/lib/whatsapp/draft-policy'

let failures = 0
const check = (name: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) return console.log(`  ok   ${name}`)
  failures++
  console.log(`  FAIL ${name}\n       expected ${e}\n       actual   ${a}`)
}

console.log('\nNOTHING READABLE - opener')
check('greg: one unavailable message', hasReadableCustomerWords(`Customer: ${UNAVAILABLE_MARKER}`), false)
check('photo the AI could not see, no caption', hasReadableCustomerWords(`Customer: ${ATTACHMENT_MARKER}`), false)
check('text that never reached the app', hasReadableCustomerWords(`Customer: ${MISSING_TEXT_MARKER}`), false)
check('truncated header then a marker', hasReadableCustomerWords(`${TRUNCATED_MARKER}\nCustomer: ${UNAVAILABLE_MARKER}`), false)
check('our own greeting does not count as their words', hasReadableCustomerWords(`Customer: ${UNAVAILABLE_MARKER}\nBusiness: Hello, which product are you interested in?`), false)
check('bare emoji is not a word', hasReadableCustomerWords('Customer: 👍'), false)
check('empty transcript', hasReadableCustomerWords(''), false)

console.log('\nSOMETHING READABLE - model')
check('one word', hasReadableCustomerWords('Customer: Hi'), true)
check('marker then words', hasReadableCustomerWords(`Customer: ${UNAVAILABLE_MARKER}\nCustomer: price plz`), true)
check('photo WITH a caption', hasReadableCustomerWords(`Customer: ${ATTACHMENT_MARKER} is this still available`), true)
check('photo the AI read (Messenger note)', hasReadableCustomerWords('Customer: [photo - what it shows: our Sun Protection Sleeve ad]'), true)
check('reaction described by the client', hasReadableCustomerWords('Customer: (reacted 👍 to the previous message)'), true)
check('a number alone is a fact', hasReadableCustomerWords('Customer: 57654321'), true)

console.log('\nOPENER TEXT')
check('the team\u2019s wording', UNREADABLE_OPENER, 'Hello, which product are you interested in?')
check('not an order confirmation (sending must not create an order)', isOrderConfirmationMessage(UNREADABLE_OPENER), false)
check('not read as asking for the phone', asksForPhoneNumber(UNREADABLE_OPENER), false)

// Anoushka (11 Oct): the draft asked for the number as an instruction, not a
// question, so it read as a confirmation and Send refused it for lacking a phone.
console.log('\nASKING FOR THE NUMBER - question or instruction')
const ANOUSHKA = 'Yes Anoushka, the price is Rs 399 as shown in the ad. Delivery can be done on Monday 12 October. Just send your contact number to confirm your order 😊'
check('Anoushka: instruction form asks for the phone', asksForPhoneNumber(ANOUSHKA), true)
check('Anoushka: not an order confirmation', isOrderConfirmationMessage(ANOUSHKA), false)
check('"Contact number please to confirm your order."', asksForPhoneNumber('Contact number please to confirm your order.'), true)
check('French instruction', asksForPhoneNumber('Il me reste juste votre numéro de téléphone pour confirmer la commande !'), true)
check('Kreol instruction', asksForPhoneNumber('Avoy ou nimero pou nou konfirm la komann.'), true)
check('question form still asks', asksForPhoneNumber('Which number can we use to confirm?'), true)
check('rider will contact you is not a request', asksForPhoneNumber('Confirmed! The rider will contact you on delivery day.'), false)
check('a number stated is not a request', asksForPhoneNumber('Noted, we will deliver Monday to 5789 1234.'), false)
const TEMPLATE_WITH_NUMBER_LINE = orderConfirmationTemplate('Monday 12 October') + '\nThe rider will call your number before delivery.'
check('the team\u2019s template stays a confirmation whatever follows it', isOrderConfirmationMessage(TEMPLATE_WITH_NUMBER_LINE), true)

// Anoushka's fourth redraft answered "How many days for delivery kindly?" in French.
console.log('\nCUSTOMER LANGUAGE')
check('English', customerLanguage(['Curepipe is possible please ? And is payment on delivery ?', 'Yes please 🙏 Rs 399 right ?', 'How many days for delivery kindly ?']), 'English')
check('French', customerLanguage(['Bonjour, c\u2019est combien le prix svp ? Livraison possible à Curepipe ?']), 'French')
check('Kreol around English nouns', customerLanguage(['Trianon si ou fer delivery? mo bizin enn pou dime']), 'Mauritian Kreol')
check('name and number alone say nothing', customerLanguage(['Mr supanee supramanien\nAmaury\n57589907']), null)
check('nothing', customerLanguage([]), null)

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed')
process.exit(failures ? 1 : 0)
