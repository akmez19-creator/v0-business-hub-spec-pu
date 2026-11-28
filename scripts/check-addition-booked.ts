/**
 * An addition the reply promises is a row the send creates (Manisha Ramkissen,
 * 13-14 Oct 2026). Run: pnpm exec tsx scripts/check-addition-booked.ts
 */
import { enforceConfirmationReply, isOrderConfirmationMessage, statesOrderAddition } from '../lib/inbox/assist-prompt'
import { decide, type GateInput } from '../lib/inbox-ai-agent/gate'
import { wantsAnotherItem } from '../lib/inbox/after-sales'
import type { AssistOrder, AssistResponse } from '../lib/inbox-ai-agent/client'

let failed = 0
const check = (label: string, ok: boolean, got?: unknown) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` -> ${JSON.stringify(got)}`}`)
  if (!ok) failed++
}

console.log('STATES AN ADDITION')
const MANISHA_1 = "Thank you, Manisha! The Silicone Cleaning Gloves are one-size-fits-all, so there's no need to choose a size. I will add 1 pair to your order. Your new total is Rs 950 for both items, and both will be delivered together to Pailles on Wednesday 14 October 2026. If you have any other requests, just let me know!"
const MANISHA_2 = "Sure, Manisha, I’ll add one more pair of Silicone Cleaning Gloves to your order. Your new total is Rs 1425 for 2 x Silicone Cleaning Gloves and 1 x Airfryer Paper. All will be delivered together tomorrow, Thursday 15 October 2026, to Pailles. If you need anything else, just let me know!"
const OWN_LINE = '1 x Silicone Cleaning Gloves - Rs 475 added to your order. New total Rs 950, delivered together on Wednesday 14 October 2026.'
const OFFER = 'Silicone Cleaning Gloves Rs 475. Free home delivery anywhere in Mauritius. Would you like to add a pair of these gloves to your order for delivery with your Airfryer Paper?'
const NOTE = 'Noted, I have added "call after 2pm" to your order notes. Your Rs 475 order stays on Tuesday.'
const ADDRESS = 'I have added your address to the order: Royal Road, Pailles. Rs 475 on delivery.'
const PRICELESS = 'Sure! 2 x Baking Mat added to your delivery on Tuesday.'
check('13 Oct: "I will add 1 pair to your order ... Rs 950"', statesOrderAddition(MANISHA_1))
check('14 Oct: "I’ll add one more pair ... to your order ... Rs 1425"', statesOrderAddition(MANISHA_2))
check('our own addition line', statesOrderAddition(OWN_LINE))
check('French: "ajouté à votre commande"', statesOrderAddition('1 x Gants - Rs 475 ajouté à votre commande. Nouveau total Rs 950.'))
check('a quantity line without a price still counts', statesOrderAddition(PRICELESS))
check('an OFFER to add is not an addition', !statesOrderAddition(OFFER))
check('a note added to the order is not an item', !statesOrderAddition(NOTE))
check('an address added to the order is not an item', !statesOrderAddition(ADDRESS))
check('a plain pitch is not an addition', !statesOrderAddition('Silicone Cleaning Gloves Rs 475, free delivery. Which locality please?'))
check('the team template is still a confirmation', isOrderConfirmationMessage('1 x Airfryer Paper - Rs 475\n\n🎉 Order Confirmation 🎉\nYour order has been confirmed!'))
check('an addition is an order-creating message', isOrderConfirmationMessage(MANISHA_1) && isOrderConfirmationMessage(OWN_LINE))
check('the offer is not', !isOrderConfirmationMessage(OFFER))

console.log('\nENFORCED REPLY ON AN ADDITION')
const open = [{ products: 'Airfryer Paper', amount: 475, deliveryDate: '2026-10-14' }]
const base = { productName: 'Silicone Cleaning Gloves', qty: 1, amount: 475, deliveryDate: '2026-10-14', openOrders: open, isAddition: true }
check('model states the addition and the total -> its own words stand', enforceConfirmationReply({ ...base, reply: MANISHA_1 }) === null)
const noTotal = "The gloves are one-size-fits-all. I will add 1 pair to your order."
const withLine = enforceConfirmationReply({ ...base, reply: noTotal })
check('model adds without the total -> its answer stays, our line follows', withLine === `${noTotal}\n\n${OWN_LINE}`, withLine)
const pitchOnly = enforceConfirmationReply({ ...base, reply: 'Yes we have the gloves at Rs 475.' })
check('model neither adds nor totals -> our line alone', pitchOnly === OWN_LINE, pitchOnly)

console.log('\nAGENT GATE')
const order: AssistOrder = { customerName: 'Manisha Ramkissen', contact1: '59010103', contact2: '', region: 'Pailles', productId: '6fda53cf', productName: 'Silicone Cleaning Gloves', qty: 1, amount: 475, deliveryDate: '2026-10-14', salesType: 'sale', notes: '', sourceDeliveryId: null }
const assist = (reply: string, over: Partial<AssistResponse> = {}): AssistResponse => ({ success: true, reply, readyToOrder: true, addition: true, missing: [], afterSales: false, unmatched: null, notice: null, intent: 'ready_to_order', order, ...over })
const input = (over: Partial<GateInput>): GateInput => ({
  channel: 'messenger', business: 'DBM', ordersEnabled: true, assist: assist(MANISHA_1),
  thread: { outsideWindow: false, canSend: true, adId: '120249007569940003' }, openOrders: 1,
  addOn: { id: 'cb01c8c5-f3fb-4601-a2b4-05326d064445', deliveryDate: '2026-10-14', sameProduct: false },
  previousOutbound: null, today: '2026-10-13', ...over,
})
const booked = decide(input({}))
check('addition with an open order to ride with -> sent WITH a row', booked.kind === 'send' && booked.order?.parentDeliveryId === 'cb01c8c5-f3fb-4601-a2b4-05326d064445', booked)
check('the row rides on the open order\'s day', booked.kind === 'send' && booked.order?.deliveryDate === '2026-10-14', booked)
check('product, qty, amount from the AI order', booked.kind === 'send' && booked.order?.products === 'Silicone Cleaning Gloves' && booked.order.qty === 1 && booked.order.amount === 475)
const second = decide(input({ assist: assist(MANISHA_2, { order: { ...order, qty: 2, amount: 950, deliveryDate: '2026-10-15' } }), addOn: { id: 'cb01c8c5-f3fb-4601-a2b4-05326d064445', deliveryDate: '2026-10-15', sameProduct: false }, today: '2026-10-14' }))
check('14 Oct turn: "add 1 more" -> 2 x gloves booked riding with the Airfryer Paper', second.kind === 'send' && second.order?.qty === 2 && second.order.parentDeliveryId !== null, second)
const notReady = decide(input({ assist: assist(MANISHA_1, { readyToOrder: false }) }))
check('addition the route did not ready -> held, not sent as a promise', notReady.kind === 'hold' && notReady.reason === 'confirmation_incomplete', notReady)
const nothingOpen = decide(input({ openOrders: 0, addOn: null }))
check('addition with nothing open to ride with -> held', nothingOpen.kind === 'hold' && nothingOpen.reason === 'confirmation_incomplete', nothingOpen)
const same = decide(input({ addOn: { id: 'x', deliveryDate: '2026-10-14', sameProduct: true } }))
check('"one more" of the product already open -> quantity change for the team', same.kind === 'hold' && same.reason === 'open_order_change', same)
const offer = decide(input({ assist: assist(OFFER, { readyToOrder: false, order: undefined as unknown as AssistOrder }) }))
check('the offer still goes out as a plain answer, no row', offer.kind === 'send' && offer.order === null, offer)
const fresh = decide(input({ assist: assist('1 x Silicone Cleaning Gloves - Rs 475\n\n🎉 Order Confirmation 🎉\nYour order has been confirmed!\n\n📦 Delivery Date:\n✔️ Delivery is scheduled on Wednesday 14 October 2026'), openOrders: 0, addOn: null }))
check('a fresh confirmation with nothing open -> sent with a plain row', fresh.kind === 'send' && fresh.order !== null && !fresh.order.parentDeliveryId, fresh)
const templateOpen = decide(input({ assist: assist('1 x Silicone Cleaning Gloves - Rs 475\n\n🎉 Order Confirmation 🎉\nYour order has been confirmed!\n\n📦 Delivery Date:\n✔️ Delivery is scheduled on Wednesday 14 October 2026') }))
check('a fresh confirmation while an order is open -> still held for the team', templateOpen.kind === 'hold' && templateOpen.reason === 'open_order_change', templateOpen)
const unasked = decide(input({ assist: assist("Thank you, Gervais! We'll add 2 Stone Bath Mats to your delivery for Camp Levieux. The new total is Rs 1998.", { addition: false }) }))
check('the model adds an item the customer never asked for (Gervais, image only) -> held, no row', unasked.kind === 'hold' && unasked.reason === 'open_order_change', unasked)

console.log('\nWHO ASKED FOR ANOTHER ITEM (this week\'s false lines)')
const asked = (t: string) => wantsAnotherItem(t)
check('Rajen: "Mercie encore une foie" is thanks, not another item', !asked("Je tien a Vous remercie profone dement pour votre service. Le change a ete faie aujourd'uie Mercie encore une foie ( Rajen)"))
check('"thanks again" is not another item', !asked('Thanks again for the quick delivery'))
check('Vickram: "Do you have the butyl patch tape also?" asks our range', !asked('Do you have the butyl patch tape also?'))
check('"Avez-vous aussi le tapis de bain ?" asks our range', !asked('Avez-vous aussi le tapis de bain ?'))
check('"Ou ena sa osi?" asks our range', !asked('Ou ena sa osi?'))
check('Vickram: "I need 6 aquaseal pro as well on top of the 6 caulking glue" IS a request (wrong product is the model\'s)', asked('I need 6 aquaseal pro as well on top of the 6 caulking glue I already ordered please.'))
check('Kamil: "I shall also need the 3D Mobile Screen Magnifier" is a request', asked('Sorry but I shall also need the 3D Mobile Screen Magnifier at Rs399, please.'))
check('Fi: "Can I get 5 brush cleaning set also" is a request', asked('Can I get  5 brush  cleaning  set also'))
check('Manisha: "Add this also 1 pair Size available?" is a request with a question beside it', asked('Add this also 1 pair Size available?'))
check('"Hi add 1 more Please" is a request', asked('Hi add 1 more Please'))
check('"encore un paquet svp" is a request', asked('encore un paquet svp'))

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed')
process.exit(failed ? 1 : 0)
