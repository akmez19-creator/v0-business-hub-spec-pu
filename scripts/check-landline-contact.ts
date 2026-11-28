/**
 * A fixed line is a contact number. Geraldine Loumeau Raffray (Messenger, 12
 * Oct) wrote "6868850 Floreal" and then "6868850" again, and the AI answered
 * "Contact number please" both times - only 8-digit mobiles were read, yet 46
 * of 9,532 orders in 90 days are booked on a landline. Pins: which 7-digit
 * runs are a fixed line (and which are a price, a mobile with a stray space or
 * the 230 prefix), that the gate and the agent accept one, that the one-line
 * mobile invitation never reads as a request for the number, and that the
 * team's question follows the thread's language rather than the latest line.
 *
 *   pnpm exec tsx scripts/check-landline-contact.ts
 */
import { extractLandlines, extractPhones, isLandline, localContactDigits } from '../lib/orders/quick-order'
import { asksForPhoneNumber, isOrderConfirmationMessage, orderConfirmationTemplate } from '../lib/inbox/assist-prompt'
import { MOBILE_ALSO_LINES, missingFactsQuestion, mobileAlsoLine, orderInvitation, prefersFrench } from '../lib/inbox/confirmation-gate'

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${name}`)
  else { failed++; console.log(`  FAIL ${name}`, detail ?? '') }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

console.log('extractLandlines - fixed lines customers actually typed')
check('Geraldine: "6868850 Floreal"', same(extractLandlines('Customer: 6868850 Floreal'), ['6868850']), extractLandlines('Customer: 6868850 Floreal'))
check('the bare number on its own', same(extractLandlines('6868850'), ['6868850']))
check('spaced 3/4', same(extractLandlines('mon numero 686 8850'), ['6868850']))
check('dashed 3-4', same(extractLandlines('tel: 686-8850.'), ['6868850']))
check('+230 prefix', same(extractLandlines('+230 686 8850'), ['6868850']))
check('230 glued', same(extractLandlines('2306868850'), ['6868850']))
check('Benjamin: "call my mum on 6970176"', same(extractLandlines('Could you ask the rider to call my mum on 6970176 like last time'), ['6970176']))
check('Port Louis (2), Plaines Wilhems (4), Rodrigues (8)', same(extractLandlines('2129832 or 4542110 or 8311234'), ['2129832', '4542110', '8311234']))
check('same number twice counts once', same(extractLandlines('Customer: 6868850 Floreal\nCustomer: 6868850'), ['6868850']))
check('a landline is never read as a mobile', extractPhones('6868850 Floreal').length === 0)

console.log('\nextractLandlines - 7-digit runs that are NOT a fixed line')
check('a mobile with a stray space is not "8017304" (Wan Maryse)', extractLandlines('My phn number is 5 8017304.\n2 grey').length === 0, extractLandlines('My phn number is 5 8017304.'))
check('"+230 5903 7804" does not start a landline at 230', extractLandlines('Ci-après mes contacts :\n+230 5903 7804\n+230 5514 6637').length === 0)
check('a price is not a number: "Rs 475 1425"', extractLandlines('3 pairs Rs 475 1425 total').length === 0)
check('"Rs475" glued', extractLandlines('Rs475 1425').length === 0)
check('price then a mobile further down (our confirmation text)', extractLandlines('3 x Sun Protection Sleeve - Rs 475\nSame as your last order: 5253 8118, delivery to Sodnac').length === 0)
check('the tail of a mobile is not a landline', extractLandlines('59428577').length === 0)
check('inside an 8-digit non-mobile run', extractLandlines('ref 24681357').length === 0)
check('a date', extractLandlines('on 2026-10-12 at 20261012').length === 0)
check('landline right before a mobile stays out, the mobile is read', extractLandlines('my n 2613560 59495601 at Triolet').length === 0 && same(extractPhones('my n 2613560 59495601 at Triolet'), ['59495601']))
check('a link id', extractLandlines('https://facebook.com/2468135790123').length === 0)
check('empty', extractLandlines('').length === 0)

console.log('\nlocalContactDigits / isLandline')
check('mobile', localContactDigits('5738 1465') === '57381465')
check('mobile with 230', localContactDigits('+230 5738 1465') === '57381465')
check('landline', localContactDigits('6868850') === '6868850')
check('landline with 230', localContactDigits('+230 686 8850') === '6868850')
check('a 2-prefix landline that happens to start 230 is kept as typed', localContactDigits('2305123') === '2305123')
check('neither', localContactDigits('1234567') === null && localContactDigits('+91 97591 23456') === null && localContactDigits('') === null)
check('isLandline shape', isLandline('6868850') && isLandline('2129832') && !isLandline('57381465') && !isLandline('1234567') && !isLandline('686885'))

console.log('\nthe mobile invitation after a confirmation on a fixed line')
const template = orderConfirmationTemplate('Tuesday 13 October')
for (const [lang, line] of Object.entries(MOBILE_ALSO_LINES)) {
  const withLine = `1 x Sun Protection Sleeve - Rs 475\n${template}\n\n${line}`
  check(`${lang}: the line is not read as asking for the number`, asksForPhoneNumber(line) === false)
  check(`${lang}: confirmation + line still creates the order`, isOrderConfirmationMessage(withLine) === true)
  check(`${lang}: confirmation + colour question + line is not a phone request`, asksForPhoneNumber(`${withLine}\n\nWhich colour would you like?`) === false)
}
check('a real request is still a request', asksForPhoneNumber('Contact number please to confirm your order.') === true)
check('a real request next to our line is still a request', asksForPhoneNumber(`${MOBILE_ALSO_LINES.en}\nJust send your contact number to confirm your order`) === true)
check('mobileAlsoLine picks the language', mobileAlsoLine(true) === MOBILE_ALSO_LINES.fr && mobileAlsoLine(false) === MOBILE_ALSO_LINES.en)

console.log('\nthe language of the team\'s lines')
check('French thread, numeric latest line -> French', prefersFrench('6868850 Floreal', 'French') === true)
check('Kreol thread -> French wording', prefersFrench('6868850', 'Mauritian Kreol') === true)
check('English thread, French word in the line -> English', prefersFrench('merci 6868850', 'English') === false)
check('no language known: the French-word test decides (model kept "Merci beaucoup !")', prefersFrench('6868850 Floreal\nMerci beaucoup !', null) === true)
check('no language known, nothing French -> English', prefersFrench('6868850 Floreal', null) === false)
check('missingFactsQuestion follows the thread language', missingFactsQuestion(['locality'], '6868850', 'French') === 'Dans quelle localité souhaitez-vous être livré(e) svp ?')
check('missingFactsQuestion without a language is unchanged (EN)', missingFactsQuestion(['phone'], 'I need one p this black') === 'Contact number please, so we can confirm your free home delivery.')
check('missingFactsQuestion without a language is unchanged (FR)', missingFactsQuestion(['phone', 'locality'], "Bonjour, j'ai besoin 3 paires svp") === 'Votre numéro de contact et votre localité svp, pour confirmer votre livraison gratuite à domicile.')
check('orderInvitation follows the thread language', orderInvitation('Sun Protection Sleeve', 475, 3, 'ok', 'French').startsWith('Sun Protection Sleeve (lot de 3) est à Rs 475'))

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
