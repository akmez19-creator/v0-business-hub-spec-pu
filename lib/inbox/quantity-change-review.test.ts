import { expect, it } from 'vitest'
import { claimedOrderQuantity } from './quantity-change-review'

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
