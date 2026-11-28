/**
 * Pinned cases for lib/inbox/order-amendment.
 *
 * Run: pnpm exec tsx scripts/check-order-amendment.ts
 *
 * The first case is the real thread that prompted this (Sungalee Malini,
 * 18 Sep): the reply promises a new DAY but only ASKS about the address, and
 * the panel happened to hold a stale "Ebene". The day must move; the address
 * must not.
 */

import { detectAmendments, type Amendment } from '@/lib/inbox/order-amendment'
import { AMEND_WINDOW_DAYS, amendableOrders, isAmendable, shiftYmd } from '@/lib/inbox/ride-with'

let failures = 0
const check = (name: string, actual: unknown, expected: unknown) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) return console.log(`  ok   ${name}`)
  failures++
  console.log(`  FAIL ${name}\n       expected ${e}\n       actual   ${a}`)
}

/** Compact view: field -> ticked or the reason it is not. */
const shape = (list: Amendment[]) =>
  Object.fromEntries(list.map((a) => [a.field, a.confirmed ? `apply:${a.to}` : `hold:${a.hold}`]))

console.log('\nSungalee Malini - "next week instead", address still a question')
{
  const open = { deliveryDate: '2026-09-19', qty: 1, locality: 'Munsah', products: 'Washing Machine Cleaner' }
  const text =
    'No problem Malini, we can deliver next week instead. Should we deliver to Rose Hill or do you prefer another location? Please confirm which address is best for you for Monday 21 September.'
  const next = { deliveryDate: '2026-09-21', qty: 1, region: 'Ebene', productName: 'Washing Machine Cleaner' }
  check('day promised, stale Ebene held back', shape(detectAmendments({ open, next, text })), {
    deliveryDate: 'apply:2026-09-21',
    region: 'hold:the message does not state it',
  })

  // Same thread once she answers and the agent writes the address as a fact.
  const agreed = 'Perfect, we deliver to Rose Hill on Monday 21 September.'
  check('address stated, both apply', shape(detectAmendments({ open, next: { ...next, region: 'Rose Hill' }, text: agreed })), {
    deliveryDate: 'apply:2026-09-21',
    region: 'apply:Rose Hill',
  })

  // Asking about the day too must not move it.
  const asking = 'Can we deliver on Monday 21 September instead?'
  check('day only asked', shape(detectAmendments({ open, next: { ...next, region: 'Munsah' }, text: asking })), {
    deliveryDate: 'hold:the message only asks about it',
  })
}

console.log('\nNothing changed - the panel is prefilled from the open order')
{
  const open = { deliveryDate: '2026-09-19', qty: 1, locality: 'Munsah', products: 'Washing Machine Cleaner' }
  check('no amendments', detectAmendments({
    open,
    next: { deliveryDate: '2026-09-19', qty: 1, region: 'Munsah', productName: 'Washing Machine Cleaner' },
    text: 'Your order is confirmed for Saturday 19 September 2026.',
  }), [])
}

console.log('\nQuantity')
{
  const open = { deliveryDate: '2026-09-21', qty: 1, locality: 'Rose Hill', products: 'Washing Machine Cleaner' }
  const next = { deliveryDate: '2026-09-21', qty: 2, region: 'Rose Hill', productName: 'Washing Machine Cleaner' }
  check('"2 x" applies', shape(detectAmendments({ open, next, text: '2 x Washing Machine Cleaner - Rs 575, delivered Monday 21 September.' })), { qty: 'apply:2' })
  // "Rs 575" and "12 tablets" are digits that are NOT the quantity.
  check('a bare price is not a quantity', shape(detectAmendments({ open, next, text: 'The price is Rs 575 for the 12 tablets pack.' })), { qty: 'hold:the message does not state it' })
}

console.log('\nQuantity: the message is the contract, even when the panel was not touched')
{
  // Disha Sewdine, 23 Sep: she wrote "2 for me", the draft promised 2, and the
  // panel still mirrored the open order at 1. Nothing differed, so nothing was
  // proposed and the quantity had to be changed by hand.
  const open = { deliveryDate: '2026-09-24', qty: 1, locality: 'Candos', products: 'Magnetic Window Cleaner' }
  const next = { deliveryDate: '2026-09-24', qty: 1, region: 'Candos', productName: 'Magnetic Window Cleaner' }
  const says = (text: string) => shape(detectAmendments({ open, next, text }))

  check('a promised quantity moves the order',
    says("No problem, Disha! I've updated your order to 2 x Magnetic Window Cleaner, total Rs 775."),
    { qty: 'apply:2' })
  check('plain "x2" wording', says('Noted, your order is now x2 Magnetic Window Cleaner.'), { qty: 'apply:2' })

  // Numbers our own messages carry that are NOT the count.
  check('a price alone changes nothing', says('The total for your order is Rs 775 with free delivery.'), {})
  check('warranty years are not a quantity', says('Your order includes a 2 year warranty on the device.'), {})
  check('a question only offers', says('Would you like 2 x Magnetic Window Cleaner instead?'), {})
  check('conflicting counts stay manual', says('Your order is updated to 2 x Magnetic Window Cleaner and 1 x Floor Cleaner.'), {})
  check('restating the current quantity changes nothing', says('Confirming your order of 1 x Magnetic Window Cleaner.'), {})

  // The panel still wins when the agent has set it by hand.
  check('panel quantity still applies',
    shape(detectAmendments({ open, next: { ...next, qty: 3 }, text: 'Your order is updated to 3 x Magnetic Window Cleaner.' })),
    { qty: 'apply:3' })

  // Adding a SECOND item: "2 x" describes the new row, not the open one.
  check('adding an item leaves the open row alone',
    shape(detectAmendments({ open, next: { ...next, productName: null }, addingItem: true,
      text: 'Noted, we add 2 x Floor Cleaner to your order.' })),
    {})
}

console.log('\nProduct: an addition is not a swap')
{
  const open = { deliveryDate: '2026-09-21', qty: 1, locality: 'Rose Hill', products: 'Washing Machine Cleaner' }
  const next = { deliveryDate: '2026-09-21', qty: 1, region: 'Rose Hill', productName: 'Floor Cleaner' }
  check('add-on wording changes nothing', shape(detectAmendments({ open, next, text: 'Noted, we add the Floor Cleaner to your order. New total Rs 750, delivered together on Monday 21 September.' })), {})
  check('"instead of" swaps the row', shape(detectAmendments({ open, next, text: 'Sure, we will send the Floor Cleaner instead of the Washing Machine Cleaner on Monday 21 September.' })), { product: 'apply:Floor Cleaner' })
}

console.log('\nDate wording the team actually uses')
{
  const open = { deliveryDate: '2026-09-19', qty: 1, locality: 'Rose Hill', products: 'Washing Machine Cleaner' }
  const base = { qty: 1, region: 'Rose Hill', productName: 'Washing Machine Cleaner' }
  const says = (text: string, ymd = '2026-09-21') =>
    detectAmendments({ open, next: { ...base, deliveryDate: ymd }, text })[0]?.confirmed ?? false
  check('"Monday 21 September"', says('Delivery is scheduled on Monday 21 September 2026.'), true)
  check('"21/09"', says('We deliver 21/09.'), true)
  check('"21 Sept"', says('Your delivery moves to 21 Sept.'), true)
  check('bare weekday', says('We will come Monday instead.'), true)
  check('weekday with a competing number', says('Rs 375, we come Monday.'), true)
  check('wrong day named', says('We deliver Tuesday 22 September.'), false)
}

console.log('\nLocality: the message is the contract, even when the panel was not touched')
{
  // Malini: panel and order both hold Ebene, but the draft promises Rose Hill.
  // Sending that with the order untouched puts the rider back at Ebene.
  const open = { deliveryDate: '2026-09-19', qty: 1, locality: 'Ebene', products: 'Washing Machine Cleaner' }
  const next = { deliveryDate: '2026-09-21', qty: 1, region: 'Ebene', productName: 'Washing Machine Cleaner' }
  const regions = ['Ebene', 'Rose Hill', 'Curepipe', 'Port Louis', 'Quatre Bornes']
  const says = (text: string) => shape(detectAmendments({ open, next, text, regions }))

  check('a promised locality moves the order',
    says("No problem Malini, we'll deliver to Rose Hill instead on Monday 21 September."),
    { deliveryDate: 'apply:2026-09-21', region: 'apply:Rose Hill' })
  check('postponing without naming a place keeps the address',
    says('No problem Malini, we move your delivery to Monday 21 September.'),
    { deliveryDate: 'apply:2026-09-21' })
  check('asking about the address does not move it',
    says('We move it to Monday 21 September. Should we deliver to Rose Hill or keep Ebene?'),
    { deliveryDate: 'apply:2026-09-21' })
  check('repeating the address on the order changes nothing',
    says('We deliver to Ebene on Monday 21 September as planned.'),
    { deliveryDate: 'apply:2026-09-21' })
  // Our own words name places for other reasons; only a sending sentence counts.
  check('a place named without sending it there is ignored',
    says('Our Rose Hill team packs it today. Delivery stays Monday 21 September.'),
    { deliveryDate: 'apply:2026-09-21' })
  check('"your order will come to Curepipe" moves it',
    says('Your order will come to Curepipe on Monday 21 September.'),
    { deliveryDate: 'apply:2026-09-21', region: 'apply:Curepipe' })
  // The panel still wins when the agent picked something themselves.
  check('panel choice still needs the message to back it up',
    shape(detectAmendments({ open, next: { ...next, region: 'Quatre Bornes' }, text: 'Noted, Monday 21 September.', regions })),
    { deliveryDate: 'apply:2026-09-21', region: 'hold:the message does not state it' })
}

console.log('\nMarie-Ange - a 31 Aug pending Spatula Tongs is history, not the order a 9 Oct chat updates')
{
  const today = '2026-10-09'
  check('window is one week', AMEND_WINDOW_DAYS, 7)
  check('31 Aug row is not amendable on 9 Oct', isAmendable({ deliveryDate: '2026-08-31' }, today), false)
  check('exactly 7 days back still is (missed, being rescheduled)', isAmendable({ deliveryDate: '2026-10-02' }, today), true)
  check('8 days back is not', isAmendable({ deliveryDate: '2026-10-01' }, today), false)
  check('today is', isAmendable({ deliveryDate: '2026-10-09' }, today), true)
  check('ahead is', isAmendable({ deliveryDate: '2026-10-12T00:00:00+04:00' }, today), true)
  check('no date is not', isAmendable({ deliveryDate: null }, today), false)
  const rows = [
    { id: 'old', deliveryDate: '2026-08-31' },
    { id: 'missed', deliveryDate: '2026-10-07' },
    { id: 'ahead', deliveryDate: '2026-10-10' },
  ]
  check('amendableOrders keeps the live rows in order', amendableOrders(rows, today).map((r) => r.id), ['missed', 'ahead'])

  console.log('\nS@b (22 Oct) - working hours Forest Side, after hours Eau Coulee: the day place is the address')
  {
    const open = { deliveryDate: '2026-10-23', qty: 1, locality: 'Curepipe', products: '2 IN 1 Eyebrow Trimmer', notes: null }
    const next = { deliveryDate: '2026-10-23', qty: 1, region: 'Curepipe', productName: '2 IN 1 Eyebrow Trimmer', notes: 'Working hours - Forest Side | After working hours - Eau Coulee' }
    const regions = ['Curepipe', 'Forest Side', 'Eau Coulee', 'Floreal', 'Rose Hill']
    const customerText = 'Ok\nWorking hours - forest side \n\nAfter Working hours - eau coulée'
    const text = 'We updated your notes: deliver to Forest Side during working hours, and Eau Coulée after. The rider will call on the day to confirm.'
    check('Forest Side moves the order, Eau Coulee stays a note', shape(detectAmendments({ open, next, text, regions, customerText })), {
      region: 'apply:Forest Side',
      notes: 'apply:Working hours - Forest Side | After working hours - Eau Coulee',
    })
    check('two places without hours still move nothing',
      shape(detectAmendments({ open, next: { ...next, notes: null }, text: 'We can deliver to Forest Side or Eau Coulée, whichever suits you.', regions })), {})
  }

  console.log('\nshiftYmd - whole days, no UTC drift')
  check('a week back', shiftYmd('2026-10-09', -7), '2026-10-02')
  check('across a month end', shiftYmd('2026-03-03', -7), '2026-02-24')
  check('across a year end', shiftYmd('2026-01-03', -7), '2025-12-27')
  check('forward across a month end', shiftYmd('2026-01-30', 3), '2026-02-02')
  check('garbage is returned as is', shiftYmd('soon', -7), 'soon')
}

console.log(failures ? `\n${failures} FAILED\n` : '\nall pinned cases pass\n')
process.exit(failures ? 1 : 0)
