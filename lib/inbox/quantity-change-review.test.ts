import { expect, it } from 'vitest'
import { claimedOrderQuantity, orderQuantityClaim } from './quantity-change-review'

it.each([
  ['Noted, we will change your order to 1 Multi-Function Camping Lamp. Delivery is still on Tuesday 22 December to Phoenix.', 1],
  ["Noted, 6 Hair Towels all in Nude Pink. We'll update your order accordingly.", 6],
  ['Noted, 6 Hair Towels all in Nude Pink. We’ll update your order.', 6],
  ["I've updated your order to 2 x Magnetic Window Cleaner.", 2],
  ['We’ll update your order for 2 pieces, delivery remains Monday 21 December.', 2],
  ["Noted, 6 Hair Towels all in Nude Pink. We'll update your order and notify the rider.", 6],
  ['We will update your order to 2 lamps at Rs 1,500.', 2],
  ['The quantity has been reduced from 3 to 1.', 1],
  ['Your order was changed to two lamps.', 2],
  ['Nous avons modifié la quantité à 2 unités.', 2],
  ['Nou pou sanz ou komann pou 3 lamp.', 3],
])('recognises a promise, without calculating a sale from it: %s', (text, count) => {
  expect(claimedOrderQuantity(text)).toBe(count)
})

it.each([
  'We will change it to 23 December.', "We'll change it to 2 pm.", 'We will change it to 12 Main Street.',
  'We will change it to 2 rolls.', 'We will change it to 3-in-1 model.', 'We will change it to 2 for Rs 750.',
  'Should we change it to 2 paid offers?', 'We will change it to two offers if you confirm.',
  'We can change it to 1 offer.', 'We will add 1 paid offer.', 'We will change it to 1 offer and 2 towels.',
  'We have not changed it to 1 offer.', '2 paid offers cost Rs 950.', 'We will change it to include 1 offer.',
  null, '', 'Your order is confirmed. 2 x Camping Lamp at Rs 1,500.',
  '1 x Ice Tray Mold - Set of 3. Delivery on 23 December.',
  'Our offer is Buy 1 Get 1 Free. Would you like to order?',
  'Two lamps are Rs 1,500. We can update your order to 2 if you want.',
  'Should we change your order to 2 lamps?', 'Your order was updated to 2?',
  'If we change your order to 2, it will cost Rs 1,500.',
  'We have not changed your order to 2 lamps.',
  'We will update your order to 23 December.', 'We will update your order to 23/12.',
  "We'll update your order to 3 pm.", "We'll update your order to 12 Queen Street.",
  'We will change your order to 3-in-1 Pen Flashlight.',
  'We will change your order to 2 lamps if you confirm.',
  'We will update your order to 1 x Humidifier and 2 x Bath Mat.',
  'Noted, 2 Black and 1 Grey. We will update your order.', 'Noted, 6 pm. We will update your order.',
  'We will add 2 x Bath Mats to your order.', "We’ll update your order to include 1 x Bath Mat.",
  'Noted, 1 x Bath Mat. I will update your order for delivery on Friday.',
  'Your order of 2 x Hair Towel stays for Wednesday. Nothing else changes.',
])('leaves quotes, questions, dates, packs and additions alone: %s', text => {
  expect(claimedOrderQuantity(text)).toBeNull()
})

it.each([
  ['No problem, we will change it to 1 offer at Rs 475, so you will get 2 rolls delivered to Example Town on Monday.', 1],
  ['We’ll change it to 2 paid offers, so you will get 4 pieces.', 2],
  ["I've updated it to one paid offer.", 1],
  ['We will reduce it from 2 to 1 offer.', 1],
  ['We have updated your order to two offers.', 2],
  ['Noted, 2 paid offers. We will update your order accordingly.', 2],
])('keeps explicit paid offers separate from free pieces in a promised change: %s', (text, count) => {
  expect(orderQuantityClaim(text)).toEqual({ count, paidOffers: true })
  expect(claimedOrderQuantity(text)).toBe(count)
})
it('keeps plain counts ambiguous even with a later reference to an offer', () => {
  expect(orderQuantityClaim('We will change your order to 2 pieces from the offer.')).toEqual({ count: 2, paidOffers: false })
  expect(orderQuantityClaim('We will change it to Monday and we will update your order to 3 lamps.')).toEqual({ count: 3, paidOffers: false })
})
