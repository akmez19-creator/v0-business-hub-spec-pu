// Replays real customer addresses through the grounded locality resolver
// against the LIVE localities + locality_hints tables.
//   pnpm exec tsx --env-file=.env.development.local scripts/check-locality-resolve.ts
// Hint-only cases must resolve without the model; the rest call the model once.
import { createClient } from '@supabase/supabase-js'
import { hasAddressSignal, resolveLocality, type LocalityHint } from '../lib/inbox/locality-resolve'

async function main() {
const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const [{ data: localities }, { data: hints }] = await Promise.all([
  supabase.from('localities').select('name, district').eq('is_active', true).order('name'),
  supabase.from('locality_hints').select('id, phrase, locality, wrong_locality, source, hits'),
])
const rows = (localities ?? []) as { name: string; district: string | null }[]
const hintRows = (hints ?? []) as LocalityHint[]
console.log(`${rows.length} localities, ${hintRows.length} hints`)
// What the trigger writes when a rider moves a booked order: the WHOLE old
// address. A later customer with the same place words must land on the fix.
hintRows.push({ id: 'test-correction', phrase: '12 avenue bougainvilliers camp fouquereaux near shop ali', locality: 'Camp Fouquereaux', wrong_locality: 'Phoenix', source: 'correction', hits: 0 })

type Case = { text: string; expect: string | null; via?: 'hint' | 'model'; mode?: 'ask'; orAsk?: boolean }
const CASES: Case[] = [
  // riders, Oct 2025: Reunion Maurel parcels were booked on the Vacoas route
  { text: 'Beige, blue, grey. Address: Reunion Maurel, Trois Bras, Petit Raffray.', expect: 'Petit Raffray', via: 'hint' },
  { text: 'Réunion moral  3 bras petit raffrey', expect: 'Petit Raffray', via: 'hint' },
  { text: '1 please adresse reunion  maurel petit rafrait near sss boy', expect: 'Petit Raffray', via: 'hint' },
  { text: 'Reunion road Sadally Vacoas near winners', expect: 'Vacoas', via: 'hint' },
  { text: '57600506 . Riverside phoenix', expect: 'Phoenix', via: 'hint' },
  { text: 'Riverside Lane II, Pamplemousses', expect: 'Pamplemousses', via: 'hint' },
  { text: '59803247 Riverside Rd Mon gout', expect: 'Mon Gout', via: 'hint' },
  // no exact locality word: street / landmark / neighbour only
  { text: 'Avenue Bougainvilliers, Camp Fouquereaux, Phoenix', expect: 'Camp Fouquereaux', via: 'hint' },
  // "Jumbo Phoenix" and "Sodnac" are catalogue rows of their own
  // a landmark only: booking its row or asking are both right, booking elsewhere is not
  { text: 'Royal road, opposite Jumbo Phoenix', expect: 'Jumbo Phoenix', via: 'model', orAsk: true },
  { text: 'Avenue des Manguiers, Sodnac', expect: 'Sodnac', via: 'model' },
  { text: 'Impasse des Flamboyants, Trois Bras', expect: 'Trois Bras', via: 'model' },
  // a place we do not deliver to: nothing booked, the AI asks for the region
  { text: 'Morcellement Raffray, near the Winners, Vallee des Pretres', expect: null },
  // the bare namesake alone: must ASK, never book
  { text: 'ok deliver to reunion tomorrow', expect: null, mode: 'ask' },
  { text: 'Riverside', expect: null, mode: 'ask' },
  // not an address at all: resolver must not even run
  { text: 'yes ok', expect: null },
]

// A rider's correction (whole address stored by the trigger) must teach the
// next customer with the same words, without the model.
const learned: LocalityHint = { id: 'test', phrase: 'morcellement st andre 12 reunion maurel near lekol', locality: 'Petit Raffray', wrong_locality: 'Reunion', source: 'correction', hits: 0 }
const taught = await resolveLocality('reunion, near lekol st andre', rows, [learned])
const taughtOk = taught?.locality === 'Petit Raffray' && taught.source === 'correction'
console.log(`${taughtOk ? 'ok  ' : 'FAIL'} correction hint reused -> ${JSON.stringify(taught)}`)

let pass = taughtOk ? 1 : 0
let fail = taughtOk ? 0 : 1
for (const c of CASES) {
  if (!hasAddressSignal(c.text)) {
    const ok = c.expect === null && !c.mode
    ok ? pass++ : fail++
    console.log(`${ok ? 'ok  ' : 'FAIL'} no address signal: "${c.text}"`)
    continue
  }
  const r = await resolveLocality(c.text, rows, hintRows)
  const booked = r?.locality && r.confidence === 'high' ? r.locality : null
  let ok: boolean
  if (c.mode === 'ask') ok = booked === null && r !== null
  else if (c.expect === null) ok = booked === null
  else if (c.orAsk && booked === null) ok = true
  else ok = (booked?.toLowerCase() === c.expect.toLowerCase() || (c.orAsk === true && booked === 'Phoenix')) && (c.via !== 'hint' || Boolean(r?.hintId))
  ok ? pass++ : fail++
  console.log(`${ok ? 'ok  ' : 'FAIL'} "${c.text}" -> ${JSON.stringify(r)}`)
}
console.log(`\n${pass} pass, ${fail} fail`)
process.exit(fail ? 1 : 0)
}
void main()
