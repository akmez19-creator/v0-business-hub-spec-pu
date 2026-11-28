/**
 * A colour is asked, never used to hold the order - and it reaches the row.
 *
 * Poonam (7 Oct, Made By Moris, Sun Protection Sleeve ad): "A cottage" then
 * "Which color u hv plz". Product, phone (WhatsApp) and locality were all known
 * the moment she asked, so enforceConfirmationReply replaced the model's answer
 * with the template and her question went out unanswered. The owner's rule:
 * confirm the order, answer the colour in the same message, and when she picks
 * put it in notes on the order that already exists.
 *
 * Run: pnpm exec tsx scripts/check-product-options.ts
 */

import { describeStandbySkip } from '../lib/ai/standby'
import { buildAssistSystemPrompt, confirmationHeaderLine, enforceConfirmationReply, mentionsOption, optionQuestion, orderConfirmationTemplate, productOptions } from '../lib/inbox/assist-prompt'
import { customerWordsSince, detectAmendments, mergeNotes, type Amendment } from '../lib/inbox/order-amendment'
import { acknowledgesColourList, fixedColourDecision, readColourExceptions, removeLocalityMentions } from '../lib/inbox/product-colour-policy'
import type { QuickOrderProduct } from '../lib/orders/quick-order'

let failures = 0
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     want ${JSON.stringify(want)}\n     got  ${JSON.stringify(got)}`}`)
}
const shape = (list: Amendment[]) => Object.fromEntries(list.map((a) => [a.field, a.confirmed ? `apply:${a.to}` : `hold:${a.hold}`]))

// The live row after 7 Oct: six Color rows, has_variants still false, Set of 3 = Rs 475.
const sleeve: QuickOrderProduct = {
  id: 'c15ff04e',
  name: 'Sun Protection Sleeve',
  price: 0,
  bundle_prices: { '3': 475 },
  has_variants: false,
  variants: ['Beige', 'Black', 'Blue', 'Grey', 'Purple', 'White'].map((v, i) => ({ id: String(i), product_id: 'c15ff04e', attribute_name: 'Color', attribute_value: v })),
}
const plain: QuickOrderProduct = { id: 'p2', name: 'Magnetic Window Cleaner', price: 475, variants: [] }

console.log('\nproductOptions - what the catalogue offers')
check('sleeve colours', productOptions(sleeve), { label: 'colour', values: ['Beige', 'Black', 'Blue', 'Grey', 'Purple', 'White'] })
check('plain product has none', productOptions(plain), null)
check('other attribute keeps its name', productOptions({ variants: [{ id: '1', product_id: 'x', attribute_name: 'Capacity', attribute_value: '500ml' }] }), { label: 'capacity', values: ['500ml'] })

console.log('\noptionQuestion - one line, set-aware')
const option = productOptions(sleeve)!
check('set of 3 asks for colours', optionQuestion(option, 3), 'Which colours would you like for your set of 3? We have Beige, Black, Blue, Grey, Purple or White.')
check('single unit asks for one', optionQuestion(option, 0), 'Which colour would you like? We have Beige, Black, Blue, Grey, Purple or White.')

console.log('\nmentionsOption - when the text already deals with it')
check('customer asks in English', mentionsOption('Which color u hv plz', option), true)
check('notes hold the choice', mentionsOption('Colours: Black, White', option), true)
check('notes hold a preference against one', mentionsOption('Prefer colours: others colors than black', option), true)
check('French label', mentionsOption('Quelle couleur?', option), true)
check('plain thanks', mentionsOption('Thank you for ordering with us!', option), false)
check('empty notes', mentionsOption(null, option), false)

console.log('\nenforceConfirmationReply - Poonam, all known, colour still open')
const base = { productName: 'Sun Protection Sleeve', qty: 1, amount: 475, deliveryDate: '2026-10-08', openOrders: [] as { products: string | null; amount: number; deliveryDate: string | null }[] }
{
  const model = 'We have Black, White, Grey, Blue, Purple and Beige. Which would you like?'
  const got = enforceConfirmationReply({ ...base, reply: model, askOption: option, setSize: 3 })
  // The header counts SETS the way the team writes it (115 of its own sends in 45 days: "1 x Sun Protection Sleeve - Set of 3 - Rs 475").
  const want = `1 x Sun Protection Sleeve - Set of 3 - Rs 475\n\n${orderConfirmationTemplate('Thursday 8 October 2026')}\n\nWhich colours would you like for your set of 3? We have Beige, Black, Blue, Grey, Purple or White.`
  check('template sent AND the colour question follows it', got, want)
  check('question is the last thing she reads', got?.trimEnd().endsWith('Purple or White.'), true)
}
{
  // She said "black and white" before the facts were complete: notes carry it, nothing to ask.
  const got = enforceConfirmationReply({ ...base, reply: 'Noted!', askOption: null, setSize: 3 })
  check('colour already in notes - plain template, no question', got, `1 x Sun Protection Sleeve - Set of 3 - Rs 475\n\n${orderConfirmationTemplate('Thursday 8 October 2026')}`)
}
{
  // The model already wrote the template itself but forgot the colour. Its
  // own header line ("1 x ... - Rs 475") is replaced by the team's wording.
  const model = `1 x Sun Protection Sleeve - Rs 475\n\n${orderConfirmationTemplate('Thursday 8 October 2026')}`
  const headed = `1 x Sun Protection Sleeve - Set of 3 - Rs 475\n\n${orderConfirmationTemplate('Thursday 8 October 2026')}`
  const got = enforceConfirmationReply({ ...base, reply: model, askOption: option, setSize: 3 })
  check('model template kept, question appended', got, `${headed}\n\nWhich colours would you like for your set of 3? We have Beige, Black, Blue, Grey, Purple or White.`)
  const withAsk = `${model}\n\nWhich colours would you like?`
  check('model template already asks - only the header line is ours', enforceConfirmationReply({ ...base, reply: withAsk, askOption: option, setSize: 3 }), `${headed}\n\nWhich colours would you like?`)
  check('model template with our header and its own question - untouched', enforceConfirmationReply({ ...base, reply: `${headed}\n\nWhich colours would you like?`, askOption: option, setSize: 3 }), null)
}
{
  // Adav Ramloul (9 Oct): 2 sets Black + 1 set Beige = 9 units, written as 3 sets;
  // the model's "9 x" header would read as nine sets to the customer.
  const model = `9 x Sun Protection Sleeve - Rs 1,425\n\n${orderConfirmationTemplate('Saturday 10 October 2026')}`
  check('3 sets: header counts sets, amount from the catalogue', enforceConfirmationReply({ ...base, reply: model, qty: 9, amount: 1425, deliveryDate: '2026-10-10', askOption: null, setSize: 3 }), `3 x Sun Protection Sleeve - Set of 3 - Rs 1,425\n\n${orderConfirmationTemplate('Saturday 10 October 2026')}`)
  check('a name that already says "Set of 3" is not doubled', confirmationHeaderLine({ productName: 'Silicone Broom - Set of 3', qty: 3, amount: 575, setSize: 3 }), '1 x Silicone Broom - Set of 3 - Rs 575')
  check('4 units of a set of 3 = 2 sets', confirmationHeaderLine({ productName: 'Sun Protection Sleeve', qty: 4, amount: 950, setSize: 3 }), '2 x Sun Protection Sleeve - Set of 3 - Rs 950')
  check('a plain product keeps the plain header', confirmationHeaderLine({ productName: 'Magnetic Window Cleaner', qty: 2, amount: 950 }), '2 x Magnetic Window Cleaner - Rs 950')
}
{
  // No option on the product: exactly the old behaviour.
  const got = enforceConfirmationReply({ ...base, productName: 'Magnetic Window Cleaner', reply: 'ok', askOption: null })
  check('plain product unchanged', got, `1 x Magnetic Window Cleaner - Rs 475\n\n${orderConfirmationTemplate('Thursday 8 October 2026')}`)
}
{
  // Open order, not an addition: the model's answer stands (her colour reply lands here).
  const open = [{ products: 'Sun Protection Sleeve', amount: 475, deliveryDate: '2026-10-08' }]
  check('open order, colour answer - model reply stands', enforceConfirmationReply({ ...base, openOrders: open, reply: 'Noted - Black and White for your set.', askOption: null }), null)
}

console.log('\nbuildAssistSystemPrompt - the model is told the colours')
{
  const prompt = buildAssistSystemPrompt({ catalogue: [sleeve, plain], businessContext: '', deliveryFacts: 'Thursday 8 Oct (2026-10-08)', nextDelivery: 'Thursday 8 October 2026 (2026-10-08)', knownName: 'Poonam', knownPhone: '59030072', knownPhoneSource: 'whatsapp', productHint: 'Sun Protection Sleeve' })
  check('product line lists the colours', prompt.includes('Sun Protection Sleeve: Rs 475 (Set of 3 - Rs 475) - colours available: Beige, Black, Blue, Grey, Purple, White') || prompt.includes('- colours available: Beige, Black, Blue, Grey, Purple, White'), true)
  check('plain product line has no colours', /Magnetic Window Cleaner: Rs 475[^\n]*colours/.test(prompt), false)
  check('rule: an optional colour does not hold an agreed order', prompt.includes('A missing choice on an otherwise agreed order is not a reason to hold it back'), true)
  check('rule: notes carry the choice', prompt.includes('"Colours: Black, White, Blue"'), true)
}

console.log('\nfixed colour policy - saved instructions over stale catalogue and replies')
{
  const saved = 'Sun Protection Sleeve - Set of 3 are sold in sets of 3 , available color available is sportswear color light purple unisex only'
  const rules = readColourExceptions(saved)
  check('the existing saved rule already works as-is', rules.fixedColourFor(sleeve.name), 'light purple')
  check('other business instructions are kept', readColourExceptions(`${saved}\nUse local language.`).context.includes('Use local language.'), true)
  check('canonical rule replaces an outdated legacy value', readColourExceptions(`Fixed colour | ${sleeve.name} | Navy\n${saved}`).fixedColourFor(sleeve.name), 'Navy')
  check('a similarly named product does not take the exception', rules.fixedColourFor('Sun Protection Sleeve Kids'), null)
  const stool = { ...sleeve, name: 'Cozy Stool' }
  const prompt = buildAssistSystemPrompt({ catalogue: [sleeve, stool], businessContext: saved, deliveryFacts: '', nextDelivery: '', knownName: '', knownPhone: null })
  const sleeveLine = prompt.split('\n').find((line) => line.startsWith(`${sleeve.name}:`)) ?? ''
  check('effective sleeve facts say only light purple for all pieces', sleeveLine.includes('FIXED COLOUR: light purple only for all pieces in the set'), true)
  check('effective sleeve facts omit old catalogue options', sleeveLine.includes('colours available'), false)
  check('other products still list their choices', /Cozy Stool:.*colours available/.test(prompt), true)
  const decide = (customer: string, previousReply = 'We have Blue, Purple and White.', reply = 'Noted, one of each. Your order is confirmed.', notes = 'Colours: Blue, Purple, White. Please call before delivery.') => fixedColourDecision({ customer, previousReply, fixed: 'light purple', catalogueColours: ['Blue', 'Purple', 'White'], reply, notes, language: 'English', setSize: 3 })
  for (const message of ['One of each please', '1 Blue 1 White 1 Purple', '3 devenrent colour plz', 'Ok', 'No light purple']) {
    const result = decide(message)
    check(`${message}: no booking, ask about the actual set`, [result.hold, result.replacement, result.notes], [true, 'All 3 pieces in the set come in light purple only. Does that work for you?', 'Please call before delivery.'])
  }
  check('a question about the fixed shade does not book', decide('Is it light purple?').hold, true)
  const correction = decide('One of each please').replacement!
  check('an explicit yes to the corrected single option is accepted', decide('Yes', correction).notes, 'Please call before delivery. | Colour: light purple')
  check('a later address alone does not accept the fixed option', decide('Cottage', correction).hold, true)
  check('thanks alone does not accept a corrected single option', decide('Thanks', correction).hold, true)
  check('Kreol fixed shade is an explicit choice', decide('mauve kler svp', correction).accepted, true)
  check('address containing a colour is not a variant request', decide(removeLocalityMentions('Black River', ['Black River']), 'Where to deliver?', 'The rider will call before delivery.').hold, false)
  check('wrong model offer is replaced even after a non-colour request', decide('Price please', 'How can we help?').replacement, 'All 3 pieces in the set come in light purple only.')
  check('an unrelated delivery question does not bypass pending consent', decide('What time is delivery?', correction, 'The rider will call before delivery.').hold, true)
  check('a vague promise of all colours is also corrected', decide('Price please', 'How can we help?', 'All colours available.').replacement, 'All 3 pieces in the set come in light purple only.')
  check('OK after listed choices is not a selection for normal products either', acknowledgesColourList('OK', 'We have Blue, Purple and White.', ['Blue', 'Purple', 'White']), true)
  check('OK after a price is not a colour choice turn', acknowledgesColourList('OK', 'It costs Rs 475.', ['Blue', 'Purple', 'White']), false)
}

console.log('\nmergeNotes - onto what the order already carries')
check('empty order notes take the colour', mergeNotes('', 'Colours: Black, White'), 'Colours: Black, White')
check('rider instruction kept, colour added', mergeNotes('call before 4pm', 'Colours: Black'), 'call before 4pm | Colours: Black')
check('same text - nothing', mergeNotes('Colours: Black', 'colours: black'), null)
check('already contained - nothing', mergeNotes('call before 4pm | Colours: Black', 'Colours: Black'), null)
check('superset replaces', mergeNotes('Colours: Black', 'Colours: Black, White'), 'Colours: Black, White')
check('nothing incoming', mergeNotes('call before 4pm', ''), null)

console.log('\ndetectAmendments - her colour reaches the open order')
{
  const open = { deliveryDate: '2026-10-08', qty: 1, locality: 'Cottage', products: 'Sun Protection Sleeve', notes: '' }
  const next = { deliveryDate: '2026-10-08', qty: 1, region: 'Cottage', productName: 'Sun Protection Sleeve', notes: 'Colours: Black, White' }
  check('reply states both colours - applied', shape(detectAmendments({ open, next, text: 'Noted Poonam - Black and White for your set of 3. See you Thursday!' })), { notes: 'apply:Colours: Black, White' })
  check('reply only asks - held', shape(detectAmendments({ open, next, text: 'Black or White?' })), { notes: 'hold:the message only asks about it' })
  check('reply silent on colour - held', shape(detectAmendments({ open, next, text: 'Our rider will call you.' })), { notes: 'hold:the message does not state it' })
  check('notes unchanged - no amendment', detectAmendments({ open: { ...open, notes: 'Colours: Black, White' }, next, text: 'ok' }), [])
  check('adding a second item - its notes are its own', detectAmendments({ open, next, text: 'Black and White noted.', addingItem: true }), [])
  const merged = detectAmendments({ open: { ...open, notes: 'after 4pm' }, next, text: 'Black and White noted, after 4pm.' })
  check('merged with the rider instruction', shape(merged), { notes: 'apply:after 4pm | Colours: Black, White' })
  check('shows what the order had', merged[0]?.from, 'after 4pm')
  // The customer's own words state a labelled note too - "Noted!" alone used to leave it unticked.
  check('customer named the colours, reply only says noted - applied', shape(detectAmendments({ open, next, text: 'Noted, thank you!', customerText: 'black and white please' })), { notes: 'apply:Colours: Black, White' })
  check('customer only asked about the colours - held', shape(detectAmendments({ open, next, text: 'Noted, thank you!', customerText: 'black or white?' })), { notes: 'hold:the message does not state it' })
}

console.log('\ndetectAmendments - a free-text rider instruction is read for its substance, not verbatim')
{
  // Gina Sonoo, 11 Oct: "Ph after 2 pm as busy wt exams." -> the AI agent acknowledged it and the note stayed unwritten.
  const open = { deliveryDate: '2026-10-13', qty: 1, locality: 'Morcellement St Andre', products: 'Sun Protection Sleeve', notes: '' }
  const next = { deliveryDate: '2026-10-13', qty: 1, region: 'Morcellement St Andre', productName: 'Sun Protection Sleeve', notes: 'Rider to call after 2pm as customer is busy with exams.' }
  const note = 'apply:Rider to call after 2pm as customer is busy with exams.'
  check('paraphrased in the reply - applied', shape(detectAmendments({ open, next, text: "Noted Gina! We'll make sure the rider calls after 2pm for delivery since you're busy with exams. Good luck!" })), { notes: note })
  check('spread over two sentences - applied', shape(detectAmendments({ open, next, text: 'The rider will call after 2pm. Good luck with your exams!' })), { notes: note })
  check('stated by the customer, reply only says noted - applied', shape(detectAmendments({ open, next, text: 'Noted Gina!', customerText: 'Ph after 2 pm as busy wt exams.' })), { notes: note })
  check('a generic rider line is not the instruction - held', shape(detectAmendments({ open, next, text: 'Our rider will call you before coming.' })), { notes: 'hold:the message does not state it' })
  check('the reply only asks - held', shape(detectAmendments({ open, next, text: 'Should the rider call after 2pm because of your exams?' })), { notes: 'hold:the message only asks about it' })
  // The time in a note is not optional: "call before 4pm" is not "the rider will call before coming".
  const timed = { ...next, notes: 'Call before 4pm' }
  check('a time the reply drops - held', shape(detectAmendments({ open, next: timed, text: 'Our rider will call you before coming.' })), { notes: 'hold:the message does not state it' })
  check('the time kept - applied', shape(detectAmendments({ open, next: timed, text: 'Sure, the rider will call you before 4 pm.' })), { notes: 'apply:Call before 4pm' })
  // An old note the model keeps carrying (Calile, 11 Oct: "before 1pm if possible" under a reply about the offer) is not re-stated by that reply.
  check('a carried-over note under an unrelated reply - held', shape(detectAmendments({ open, next: { ...next, notes: 'before 1pm if possible' }, text: 'Yes Calile, the offer is Buy 1 Get 1 Free for Rs 475, already confirmed for Tuesday.', customerText: 'treefrog??' })), { notes: 'hold:the message does not state it' })
}

console.log('\ndetectAmendments - the model notes in English; the thread may be French; places are not colours')
{
  const regions = ['Montagne Blanche', 'Black River', 'Terre Rouge', 'Rose Hill', 'Cottage']
  const open = { deliveryDate: '2026-10-13', qty: 1, locality: 'Cottage', products: 'Sun Protection Sleeve', notes: '' }
  const next = { deliveryDate: '2026-10-13', qty: 1, region: 'Cottage', productName: 'Sun Protection Sleeve', notes: 'Colours: Beige, Grey, White' }
  // Josie Carver-Pydiah, 11 Oct: "Beige , gris , et blanc" -> "c'est noté pour les couleurs Beige, Gris et Blanc" - held until now.
  check('French reply states the English note', shape(detectAmendments({ open, next, text: "Parfait Josie, c'est noté pour les couleurs Beige, Gris et Blanc. Merci beaucoup!", regions })), { notes: 'apply:Colours: Beige, Grey, White' })
  check('French customer states it, reply only says noté', shape(detectAmendments({ open, next, text: "C'est noté, merci!", customerText: 'Beige , gris , et blanc . Merci', regions })), { notes: 'apply:Colours: Beige, Grey, White' })
  check('"creme" is cream', shape(detectAmendments({ open, next: { ...next, notes: 'Colours: 2 Black, 1 Cream' }, text: 'Noted!', customerText: 'need 3 pairs 2 black and 1 creme', regions })), { notes: 'apply:Colours: 2 Black, 1 Cream' })
  // A labelled note with a free-text tail (Lovina, 11 Oct) is read for its substance.
  check('labelled note with a tail - substance', shape(detectAmendments({ open, next: { ...next, notes: 'Colours: Beige, Blue, Grey. Payment on delivery.' }, text: 'Your order is confirmed: 1 x Sun Protection Sleeve - Set of 3 (1 Beige, 1 Blue, 1 Grey). Payment on delivery.', regions })), { notes: 'apply:Colours: Beige, Blue, Grey. Payment on delivery.' })
  // Places we deliver to are blanked before colours are read, on both sides (the order's own place, so no address moves).
  const at = (place: string) => ({ open: { ...open, locality: place }, next: { ...next, region: place } })
  check('Montagne Blanche is not "white"', shape(detectAmendments({ ...at('Montagne Blanche'), next: { ...at('Montagne Blanche').next, notes: 'Colour: White' }, text: 'Confirmed for delivery to Montagne Blanche on Tuesday.', regions })), { notes: 'hold:the message does not state it' })
  check('Black River is not "black"', shape(detectAmendments({ ...at('Black River'), next: { ...at('Black River').next, notes: 'Colour: Black' }, text: 'Our rider will come to Black River on Tuesday.', regions })), { notes: 'hold:the message does not state it' })
  check('Terre Rouge is not "red", Rose Hill not a colour', shape(detectAmendments({ open, next: { ...next, notes: 'Colour: Red' }, text: 'Delivery to Terre Rouge, then Rose Hill.', regions })), { notes: 'hold:the message does not state it' })
  check('a real colour next to a place still counts', shape(detectAmendments({ ...at('Montagne Blanche'), next: { ...at('Montagne Blanche').next, notes: 'Colour: White' }, text: 'Noted, White it is - delivery to Montagne Blanche on Tuesday.', regions })), { notes: 'apply:Colour: White' })
}

console.log('\ncustomerWordsSince - the words a note may come from')
{
  const thread = [
    { fromBusiness: false, text: 'Deliver before 4pm please', createdAt: '2026-10-11T15:01:00Z' },
    { fromBusiness: true, text: '1 x Sun Protection Sleeve ... Order Confirmation', createdAt: '2026-10-11T15:03:00Z' },
    { fromBusiness: false, text: '2 sets please for these colours', createdAt: '2026-10-11T15:05:00Z' },
    { fromBusiness: true, text: 'Which colours?', createdAt: '2026-10-11T15:06:00Z' },
    { fromBusiness: false, text: 'Beige grey and white for both sets', createdAt: '2026-10-11T15:07:00Z' },
  ]
  check('since the order was created - both bursts, not the words the confirmation already had', customerWordsSince(thread, '2026-10-11T15:03:00Z'), '2 sets please for these colours\nBeige grey and white for both sets')
  check('a minute of slack covers the message that triggered the confirmation', customerWordsSince(thread, '2026-10-11T15:01:30Z'), 'Deliver before 4pm please\n2 sets please for these colours\nBeige grey and white for both sets')
  check('no creation time - the burst since our last message', customerWordsSince(thread, null), 'Beige grey and white for both sets')
  check('order newer than every message - nothing', customerWordsSince(thread, '2026-10-11T16:00:00Z'), '')
}

console.log('\ndescribeStandbySkip - name the provider that actually failed')
check('OpenAI minute limit', describeStandbySkip({ tier: 'openai', statusCode: 429, reason: '429 Rate limit reached for gpt-4.1' }), 'OpenAI: at its per-minute limit')
check('Gateway no balance', describeStandbySkip({ tier: 'gateway', statusCode: 402, reason: '402 A positive credit balance is required for all requests' }), 'Vercel AI Gateway: out of credits')
check('Gemini prepaid depleted', describeStandbySkip({ tier: 'gemini', statusCode: 402, reason: '402 Your prepayment credits are depleted.' }), 'Gemini (Google): out of credits')
check('timeout', describeStandbySkip({ tier: 'openai', reason: 'The operation was aborted due to timeout' }), 'OpenAI: did not answer in time')

console.log(failures ? `\n${failures} FAILED` : '\nall ok')
process.exit(failures ? 1 : 0)
