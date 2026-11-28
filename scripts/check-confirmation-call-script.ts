import assert from 'node:assert/strict'
import { confirmationLocationError, isBroadCallLocality } from '../lib/confirmation-location'
import { CALL_LANGUAGES, callDay, callWindow, confirmationScript, callScriptHighlights, scriptEmphasis } from '../lib/confirmation-call-script'

const order = {
  customer: 'Test Client', phone: '57000000', product: 'Electric Grinder', qty: 1, amount: 875,
  page: 'Made By Moris', day: '2026-11-16', locality: 'Wooton', window: '9am - 12pm',
  hasPin: false, hotline: '5940 6784', salesType: 'sale', offer: { qty: 2, extra: 800, total: 1675 },
}

for (const { value: language } of CALL_LANGUAGES) {
  const script = confirmationScript(order, 'Test Agent', language)
  const highlights = callScriptHighlights(order, 'Test Agent', language)
  for (const text of [script.intro, script.receipt, script.delivery, script.pin, script.offer, script.hotline, script.objectionQuestion]) {
    const parts = scriptEmphasis(text, highlights)
    assert.equal(parts.map((part) => part.text).join(''), text)
    assert.ok(parts.some((part) => part.strong), `${language}: no emphasis in ${text}`)
    assert.ok(parts.some((part) => !part.strong), `${language}: entire paragraph bold`)
  }
  const emphasizedIntro = scriptEmphasis(script.intro, highlights).filter((part) => part.strong).map((part) => part.text)
  for (const value of [order.customer, order.page, order.phone, `1 × ${order.product}`, 'Rs 875']) assert.ok(emphasizedIntro.includes(value))
  assert.equal(script.titles.length, 4)
  for (const text of [script.refusalTitle, script.clarifyRefusal, script.offerDeclined, script.orderDeclined, script.refusalNote]) assert.ok(text.length > 10, `${language}: missing refusal guidance`)
  assert.notEqual(script.offerDeclined, script.orderDeclined)
  assert.ok(script.objectionQuestion.endsWith('?'))
  assert.equal(script.objections.length, 4)
  assert.equal(new Set(script.objections.map((objection) => objection.label)).size, 4)
  for (const objection of script.objections) assert.ok(objection.reply.length > 30)
  assert.ok(script.recoveryClose.endsWith('?'))
  assert.ok(script.refusalNote.includes('dispatch'))
  assert.ok(!/finn anile|est annulée|is cancelled/.test(script.orderDeclined), `${language}: cancellation promised before save`)
  for (const fact of ['Test Agent', order.page, order.customer, order.phone, order.product, '875']) assert.ok(script.intro.includes(fact), `${language}: missing ${fact}`)
  assert.ok(script.delivery.includes(order.locality))
  assert.ok(script.delivery.includes(callDay(order.day, language)))
  assert.ok(script.delivery.includes(callWindow(order.window, language)))
  assert.ok(script.hotline.includes(order.hotline))
  assert.ok(script.receipt.length > 10)
  assert.ok(!/today only|aujourd’hui seulement|zordi selman/i.test(script.offer))
  const missing = confirmationScript({ ...order, window: null, hotline: null, offer: null }, 'Agent', language)
  assert.ok(!/9am|9h|12pm|12h/.test(missing.delivery), `${language}: invented time`)
  assert.ok(!missing.hotline.includes('null'))
  const exchange = confirmationScript({ ...order, salesType: 'exchange' }, 'Agent', language)
  assert.ok(exchange.typeWarning)
  assert.ok(!exchange.offer.includes('800'), `${language}: sale upsell shown for exchange`)
  assert.notEqual(script.pin, confirmationScript({ ...order, hasPin: true }, 'Agent', language).pin)
}
assert.deepEqual(scriptEmphasis('A+B (Set of 3)', ['A+B (Set of 3)']), [{ text: 'A+B (Set of 3)', strong: true }])
assert.deepEqual(scriptEmphasis('Anne calls Ann', ['Ann']), [{ text: 'Anne calls ', strong: false }, { text: 'Ann', strong: true }])
assert.deepEqual(scriptEmphasis('No highlights', []), [{ text: 'No highlights', strong: false }])
const creole = confirmationScript(order, 'Test Agent', 'mfe')
assert.ok(creole.intro.includes('Mersi pou ou komann!'))
assert.ok(creole.intro.includes('verifye de-trwa detay'))
assert.ok(creole.receipt.includes('nom ek sirnom'))
assert.ok(creole.offer.includes('nou gard ou komann kouma li ete'))
assert.ok(creole.hotline.includes('Nou la pou ed ou'))
assert.ok(!/eski ou interese|ou anvi aste/i.test(creole.intro))
assert.equal(callDay('2026-11-16', 'mfe'), 'Lindi 16 novam')
assert.equal(callDay('2026-11-16', 'fr'), 'lundi 16 novembre')
assert.equal(callWindow('12pm - 3pm', 'fr'), '12h et 15h')
assert.equal(callWindow('12am - 3am', 'mfe'), '0h ek 3h')
assert.equal(callWindow('12:30pm - 3:30pm', 'mfe'), '12h30 ek 15h30')
const preciseLocation = { locality: 'Forest Side', detail: '12 Station Road', checked: true, routingConfirmed: false }
assert.equal(confirmationLocationError(preciseLocation), null)
for (const town of ['Curepipe', 'Port Louis']) {
  assert.equal(isBroadCallLocality(town), true)
  assert.ok(confirmationLocationError({ ...preciseLocation, locality: town }))
  assert.equal(confirmationLocationError({ ...preciseLocation, locality: town, routingConfirmed: true }), null)
  assert.ok(confirmationLocationError({ ...preciseLocation, locality: town, detail: town, routingConfirmed: true }))
}
assert.equal(isBroadCallLocality('Petit Raffray'), false)
assert.equal(confirmationLocationError({ ...preciseLocation, locality: 'Petit Raffray', detail: 'Opposite the village hall' }), null)
assert.equal(confirmationLocationError({ ...preciseLocation, detail: 'Lot 5' }), null)
assert.equal(confirmationLocationError({ ...preciseLocation, detail: 'Blue gate, Morcellement Example' }), null)
assert.equal(confirmationLocationError({ ...preciseLocation, locality: 'St Croix', detail: 'Route des Pamplemousses' }), null)
assert.ok(confirmationLocationError({ ...preciseLocation, locality: '', detail: 'Riverside' }))
assert.ok(confirmationLocationError(undefined))
assert.ok(confirmationLocationError({ ...preciseLocation, checked: false }))
for (const detail of ['', 'Will send pin', '??', 'x'.repeat(201)]) assert.ok(confirmationLocationError({ ...preciseLocation, detail }))
console.log('Confirmation scripts, highlighting and exact locality validation passed.')
