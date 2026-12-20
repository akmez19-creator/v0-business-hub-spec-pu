/** Pure specialist and hint checks. No database, provider or real customer data. */
import assert from 'node:assert/strict'
import {
  addressForResolver, applyLocalityHints, hasAddressSignal, namedInText, resolveLocality, validateLocalityAnswer,
  type LocalityHint,
} from '../lib/inbox/locality-resolve'

const rows = [
  'Beau Bassin', 'Bassin', 'Grand Bassin', 'Saint Martin Beau Bassin', 'Quatre Bornes',
  'Bois Cheri South', 'Bois Cheri Moka', 'Moka', 'Pointe Aux Sables', 'Pointe Aux Piments',
  'Reunion', 'Vacoas', 'Petit Raffray', 'Riverside', 'Phoenix', 'Curepipe', 'GRNW',
].map(name => ({ name }))

const assess = (text: string, locality: string) => validateLocalityAnswer(text, rows, {
  locality, confidence: 'high', why: 'Do not copy this untrusted response into a prompt.', alternatives: [],
})
for (const [text, locality] of [
  ['Chateaux neuf bbassin', 'Beau Bassin'], ['B.Bassin', 'Beau Bassin'], ['bbasssin', 'Beau Bassin'],
  ['Bassin Quatre Bornes', 'Bassin'], ['Grand Bassin', 'Grand Bassin'],
  ['Bois Chéri du Sud', 'Bois Cheri South'], ['Bois Chéri\nMoka', 'Bois Cheri Moka'],
  ['Pointe aux piment', 'Pointe Aux Piments'], ['36 route Paille G.R.West', 'GRNW'],
  ['Cpe', 'Curepipe'], ['Reunion Vacoas', 'Reunion'],
]) {
  const result = assess(text, locality)
  assert.equal(result.locality, locality, text)
  assert.equal(result.confidence, 'high', text)
  assert.doesNotMatch(result.why, /untrusted response/)
}
for (const [text, locality] of [
  ['Bassin', 'Beau Bassin'], ['Bbassin', 'Bassin'], ['B. Bassin', 'Bassin'], ['BBasssin', 'Bassin'],
  ['Grand Bassin', 'Beau Bassin'], ['Beau Bassin', 'Grand Bassin'], ['Bassin Road Quatre Bornes', 'Bassin'],
  ['Route de Beau Bassin', 'Beau Bassin'], ['Bassin', 'Saint Martin Beau Bassin'],
  ['Do not deliver to Bassin', 'Bassin'], ['Pas à Beau Bassin', 'Beau Bassin'],
  ['Bois Chéri', 'Bois Cheri Moka'], ['Bois Chéri', 'Bois Cheri South'], ['Bois Chéri Sud', 'Bois Cheri Moka'],
  ['Moka', 'Bois Cheri Moka'], ['Bois Chéri Road', 'Bois Cheri South'], ['Pointe aux piment', 'Pointe Aux Sables'],
  ['36 route Paille G.R.West', 'Quatre Bornes'], ['Riverside', 'Riverside'], ['Reunion', 'Reunion'],
]) {
  assert.equal(namedInText(text, locality), false, text + ' vs ' + locality)
  assert.notEqual(assess(text, locality).confidence, 'high', text)
}
assert.equal(hasAddressSignal('Bois Chéri'), true)
assert.equal(hasAddressSignal('How can I order 1 please?'), false)
assert.deepEqual(assess('Bois Chéri', 'Bois Cheri Moka').alternatives, ['Bois Cheri Moka', 'Bois Cheri South'])
assert.equal(assess('Riverside', 'Phoenix').locality, null)
assert.equal(assess('Reunion', 'Vacoas').locality, null)

const correction: LocalityHint = { source: 'correction', phrase: 'Orchid Garden near the post office', locality: 'Phoenix', wrong_locality: 'Vacoas' }
const hints = (text: string, ...items: LocalityHint[]) => applyLocalityHints(text, items, rows)
assert.equal(hints('Orchid Garden', correction)?.locality, 'Phoenix')
assert.equal(hints('Orchid Garden', correction, { ...correction, locality: 'Vacoas' }), null)
assert.equal(hints('Orchid Garden', { ...correction, locality: 'Inactive Phoenix' }), null)
for (const detail of ['deliver to my office', 'at work', 'back home', 'kot mo travay', 'au bureau', 'today only', 'rerouted', 'region changed from Vacoas to Phoenix', 'rescheduled']) {
  assert.equal(hints('Orchid Garden', { ...correction, phrase: 'Orchid Garden ' + detail }), null, detail)
  assert.equal(hints('Orchid Garden ' + detail, correction), null, detail)
}
assert.equal(hints('Orchid Garden BBassin', { ...correction, locality: 'Bassin' }), null)
assert.equal(hints('Bois Chéri', { source: 'manual', phrase: 'bois cheri', locality: 'Bois Cheri Moka' }), null)
assert.equal(hints('Reunion Maurel', { source: 'manual', phrase: 'reunion maurel', locality: 'Petit Raffray' })?.locality, 'Petit Raffray')

const clean = addressForResolver('old message ' + 'x'.repeat(1200) + '\n+230 5000 1234 or 212-3456 https://example.com/route www.example.test/a maps.app.goo.gl/example\nDeliver to Chateaux neuf bbassin')
assert.ok(clean.length <= 1000)
assert.doesNotMatch(clean, /old message|230|5000|1234|3456|https|www\.|example|goo\.gl/)
assert.ok(clean.endsWith('Deliver to Chateaux neuf bbassin'))
async function checkSource() {
  const text = 'Orchid Garden'
  assert.equal(hasAddressSignal(text), false) // no provider call on fallback
  const saved = { ...correction, id: 'hint', delivery_id: 'drop' }
  let reads = 0
  const checkCorrection = async (hint: LocalityHint) => { reads++; return hint.delivery_id === 'drop' }
  assert.equal((await resolveLocality(text, rows, [saved], { checkCorrection })).locality, 'Phoenix')
  assert.equal((await resolveLocality(text, rows, [saved], { checkCorrection: async () => false })).locality, null)
  assert.equal((await resolveLocality(text, rows, [saved], { checkCorrection: async () => { throw Error('offline') } })).locality, null)
  assert.equal((await resolveLocality(text, rows, [{ ...saved, delivery_id: null }], { checkCorrection })).locality, null)
  assert.equal((await resolveLocality(text, rows, [{ ...saved, source: 'manual', phrase: text }], { checkCorrection })).locality, 'Phoenix')
  assert.equal(reads, 1)
  console.log('Offline locality resolver, correction, ambiguity and privacy checks passed.')
}
checkSource().catch(error => { console.error(error); process.exitCode = 1 })
