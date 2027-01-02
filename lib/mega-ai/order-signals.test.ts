import { expect, it } from 'vitest'
import type { ScanMessage, ScanOrder } from './order-contract'
import { orderSignals } from './order-signals'

const at=(i:number)=>new Date(Date.UTC(2026,11,27,12,i)).toISOString()
const incoming=(text:string,i=2):ScanMessage=>({at:at(i),direction:'in',text})
const outgoing=(text:string,i=3):ScanMessage=>({at:at(i),direction:'out',text})
const order:ScanOrder={
  id:'one',code:'X',day:'2026-12-28',createdAt:at(0),qty:1,product:'Portable Fan',label:'Portable Fan',
  confirmedAt:at(1),cancelledCall:false,issued:false,multi:false,link:'linked',incomplete:false,messages:[],edits:[],
}
const check=(messages:ScanMessage[],patch:Partial<ScanOrder>={})=>orderSignals({...order,...patch,messages}).map(x=>x.signal)
const b1={product:'Hair Towel',label:'Hair Towel - B1G1'}
const fixed={product:'Stool',label:'Stool - Set of 4'}

it.each([
  ['Please cancel this order','cancellation'], ['I won’t go ahead with my order','cancellation'],
  ['Mo nepli bizin mo komann','cancellation'], ['Annulez ma commande svp','cancellation'],
  ['Can you please make it 3?','quantity'], ['Only 1 please','quantity'], ['I want two','quantity'],
  ['3 pieces in total','quantity'], ['Increase the quantity to 3','quantity'], ['I need 3','quantity'],
  ['Can you add one more please?','quantity'], ['Bring another one','quantity'],
  ['Can I add one Portable Fan?','quantity'], ['Add another Portable Fan','quantity'],
  ['Add 1 manicure set to my order','extra'], ['Can you add the nail clipper?','extra'],
  ['Will need one floor cleaner too','extra'], ['Can you add these to my existing order?','extra'],
  ['Ajoutez un sac svp','extra'], ['Azout enn lot kit','extra'],
  ['I want the black one instead','product'], ['Wrong product','product'], ['Change the colour please','product'],
  ['Can I swap it for a bigger one?','product'], ['2 black and 1 grey','product'],
  ['Please deliver to Port Louis','address'], ['Change my address','address'],
  ['Location shared','address'], ['https://maps.app.goo.gl/example','address'], ['Location shared: https://maps.google.com/?q=-20,57','address'],
  ['https://www.google.com/maps/place/abc','address'], ['Livrez à Curepipe','address'],
  ['Postpone it please','date'], ['Please deliver on Tuesday instead','date'],
  ['Cancel delivery Monday and deliver Tuesday','date'], ['Please reschedule','date'], ['Make it 23 December','date'],
  ['My new number is 5000 0000','number'], ['Call 5000 0000 instead','number'],
  ['+230 5000 0000','number'],
])('checks a post-booking request without changing the order: %s',(text,signal)=>{
  expect(check([incoming(text)],{qty:text==='Only 1 please' ? 3 : 1})).toEqual([signal])
})

it.each([
  'Thanks again', 'Merci encore', 'Thanks, you too', 'Ok', 'Hi', 'When will you deliver tomorrow?',
  'Will it be delivered tomorrow?', 'Can I get more info?', 'Do you have a bath mat also?',
  'How much for one more?', '2 for Rs 775?', 'Can I have another photo?', 'Can you send me more details?',
  "Don't add one more", 'Do not cancel my order', "Don't change the address", 'Cancel my payment',
  'I want to know if it comes in black', 'Only 2 days left', 'Make it 3 pm',
  'I need 2 weeks', 'Only 50000000', 'I need 3-in-1 pen flashlight', 'Order AK-1022333',
  'Can you add my address in the notes?', 'No need to change the date', 'I need one', 'I live in Rose Belle',
  'Please add a delivery instruction', 'I need more information', 'I will give my location tomorrow',
])('ignores quotes, replies and unrelated numbers: %s', text=>{
  expect(check([incoming(text)])).toEqual([])
})

it('distinguishes the original booking from later requests and the call confirmation',()=>{
  const messages=[incoming('Please cancel',-1),incoming('Make it 3',0),incoming('Make it 3',1),outgoing('Ok',4),incoming('Thanks',5)]
  expect(orderSignals({...order,messages,confirmedAt:at(3),issued:true})).toEqual([{signal:'quantity',at:at(1)}])
})
it('keeps a cancellation even after an unrelated acknowledgement, edit or a later request',()=>{
  const messages=[incoming('Cancel this',2),outgoing('Thank you',3),incoming('Contact 50000000',4)]
  expect(check(messages,{edits:[{field:'qty',at:at(5)}]})).toEqual(['cancellation','number'])
  expect(check(messages,{edits:[{field:'contact_1',at:at(5)}]})).toEqual(['cancellation'])
})
it.each(['unlinked','ambiguous'] as const)('never infers a thread for a %s order, but keeps the call outcome',link=>{
  const input={...order,link,messages:[incoming('Make it 3')]}
  expect(orderSignals(input)).toEqual([])
  expect(orderSignals({...input,cancelledCall:true})).toEqual([{signal:'cancellation',at:at(0)}])
})
it('checks seller promises separately from offers and completed changes',()=>{
  expect(check([outgoing('Your order has been cancelled.')])).toEqual(['cancellation'])
  expect(check([outgoing('We have not cancelled your order.')])).toEqual([])
  expect(check([outgoing('We will change your order to 2 lamps.')])).toEqual(['quantity'])
  expect(check([outgoing('We will change your order to 2 lamps.')],{qty:2})).toEqual([])
  expect(check([outgoing('We will add 1 lamp to your order.')])).toEqual(['extra'])
  expect(check([outgoing('Would you like to add a lamp to your order?')])).toEqual([])
  expect(check([outgoing('Would you like to add a lamp to your order?',2),incoming('Yes please',3)])).toEqual(['extra'])
})
it('checks explicit totals against the saved number of paid offers and physical contents',()=>{
  expect(check([incoming('2 total')],b1)).toEqual([])
  expect(check([incoming('2 packs')],b1)).toEqual(['quantity'])
  expect(check([incoming('I need two')],b1)).toEqual(['pack'])
  expect(check([incoming('Need 6 pieces')],{...b1,qty:2})).toEqual(['quantity'])
  expect(check([incoming('Need 6 pieces')],{...b1,qty:3})).toEqual([])
  expect(check([incoming('I need 4 pcs')],fixed)).toEqual([])
  expect(check([incoming('I need 4 sets')],fixed)).toEqual(['quantity'])
  expect(check([incoming('I need 4 pcs')],{...fixed,label:'Stool - Set of 4 & 3'})).toEqual(['pack'])
  expect(check([incoming('Make it 2')],{...fixed,label:'Other - Set of 4'})).toEqual(['pack'])
  expect(check([incoming('Make it 2')],{multi:true,qty:2})).toEqual(['quantity'])
  const towels=outgoing("Noted, 6 Hair Towels all in Nude Pink. We'll update your order.")
  expect(check([towels],{...b1,qty:2})).toEqual(['quantity'])
  expect(check([towels],{...b1,qty:3})).toEqual([])
})
it('keeps an unsatisfied target after unrelated or insufficient edits, respects a later customer correction',()=>{
  const messages=[incoming('Make it 3',2),outgoing('Noted',3)]
  expect(check(messages,{edits:[{field:'qty',at:at(4)}],qty:2})).toEqual(['quantity'])
  expect(check(messages,{edits:[{field:'amount',at:at(4)}]})).toEqual(['quantity'])
  expect(check([...messages,incoming('Actually only 1 please',4)])).toEqual([])
  expect(check([...messages,incoming('Actually only 1 please',4)],{incomplete:true})).toEqual(['quantity'])
  expect(check([incoming('Add one more')],{edits:[{field:'qty',at:at(3)}]})).toEqual([])
  expect(check([incoming('Add one more')],{edits:[{field:'qty',at:at(2)}]})).toEqual(['quantity'])
})
it('only a matching later edit can suppress a request for a new date or address',()=>{
  const ask=incoming('Please deliver to Quatre Bornes on Tuesday instead')
  expect(check([ask])).toEqual(['date','address'])
  expect(check([ask],{edits:[{field:'locality',at:at(3)}]})).toEqual(['date'])
  expect(check([ask],{edits:[{field:'rescheduled_to',at:at(3)}]})).toEqual(['address'])
})
it('treats answers to a quantity or variant question in context',()=>{
  expect(check([outgoing('Which colour please?',2),incoming('Blue',3)])).toEqual(['product'])
  expect(check([outgoing('How many pieces do you need?',2),incoming('3',3)])).toEqual(['quantity'])
  expect(check([incoming('3')])).toEqual([])
})

it('picks up independent changes in the same request and does not reuse stale context',()=>{
  expect(check([incoming('Make it 3 and deliver tomorrow')])).toEqual(['date','quantity'])
  expect(check([incoming('Make it 3 and send it to 12 Queen Street')])).toEqual(['address','quantity'])
  expect(check([incoming('Change my order to Portable Fan')])).toEqual(['product'])
  expect(check([incoming('My address: 12 Queen Street')])).toEqual(['address'])
  expect(check([incoming('Please deliver to me')])).toEqual([])
  expect(check([incoming('2 packs in total')],{...b1,qty:2})).toEqual([])
  expect(check([incoming('Make it 3',2),incoming("I don't want 1",3)])).toContain('quantity')
  expect(check([outgoing('Would you like to add a lamp to your order?',2),incoming('No thanks',3),incoming('Yes please',4)])).toEqual([])
})

it('compares an explicit paid-offer promise with the paid quantity, never the included pieces', () => {
  const one = outgoing('No problem, we will change it to 1 offer at Rs 475, so you will get 2 rolls delivered to Example Town on Monday.')
  const two = outgoing('We’ll update it to 2 paid offers, so you get 4 pieces.')
  expect(check([one], { ...b1, qty: 2 })).toEqual(['quantity'])
  expect(check([one], { ...b1, qty: 1 })).toEqual([])
  expect(check([two], { ...b1, qty: 1 })).toEqual(['quantity'])
  expect(check([two], { ...b1, qty: 2 })).toEqual([])
  expect(check([two], { ...b1, qty: 2, multi: true })).toEqual(['pack'])
  expect(check([outgoing('We will change your order to 2 pieces.')], { ...b1, qty: 1 })).toEqual([])
})
