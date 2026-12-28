import { afterEach, expect, it, vi } from 'vitest'
import type { HistoryRow } from './history'
import { replay } from './replay'
import { suggestions, allowedPhrase } from './suggestions'
import { approved, normalizeWording } from './wording'

vi.mock('server-only',()=>({}))
const connect=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:connect}))
vi.mock('./wording',async original=>({
  ...await original<typeof import('./wording')>(),
  approved:{sales:[],rider:[]},
}))
afterEach(()=>{
  approved.sales=[]
  approved.rider=[]
  expect(connect).not.toHaveBeenCalled()
})

const until=new Date('2026-12-28T06:00:00Z')
const sales=(key:string,text:string,held=true):HistoryRow=>({source:'sales',key,text,held})
const rider=(key:string,text:string,held=true):HistoryRow=>({source:'rider',key,text,held})
const check=(...rows:HistoryRow[])=>replay({
  sales:rows.filter(r=>r.source==='sales'),rider:rows.filter(r=>r.source==='rider'),
  salesLimited:true,riderLimited:false,
},until)
const buy=(...rows:HistoryRow[])=>check(...rows).candidates.find(c=>c.id==='buy-one-or-two')
const repeated=[sales('key-a','Can I buy one?'),sales('key-b','CAN I BUY ONE!')]

it('allows only unique reviewed phrases for their own area',()=>{
  const phrases=suggestions.flatMap(c=>c.phrases)
  expect(new Set(phrases).size).toBe(phrases.length)
  expect(new Set(suggestions.map(c=>c.id)).size).toBe(suggestions.length)
  for(const {area,phrases} of suggestions) for(const phrase of phrases){
    expect(normalizeWording(phrase)).toBe(phrase)
    expect(allowedPhrase(area,phrase)).toBe(true)
    expect(allowedPhrase(area==='sales'?'rider':'sales',phrase)).toBe(false)
    expect(allowedPhrase(area,phrase+' and a fan')).toBe(false)
  }
})

it('never treats built-in examples, repeated turns in one chat or different phrases as support',()=>{
  const empty=check()
  expect(empty.candidates.length).toBeGreaterThan(0)
  for (const c of empty.candidates) expect(c).toMatchObject({supported:false,threads:0,occurrences:0,changed:0})
  expect(buy(repeated[0],repeated[0])).toMatchObject({supported:false,threads:1,occurrences:2})
  expect(buy(repeated[0],sales('key-b','can i buy two'))).toMatchObject({supported:false,threads:2,occurrences:2})
})

it('proposes only repeated canonical wording and counts existing matches separately',()=>{
  const report=check(...repeated,sales('key-c','can i buy two'),sales('key-d','I want 2'))
  expect(report.candidates[0]).toMatchObject({id:'buy-one-or-two',supported:true,phrases:['can i buy one'],
    threads:2,occurrences:2,changed:2,oldMatches:1,newMatches:3,regressions:0})
  const first=report.candidates[0]
  expect(first.patch).toContain('+  sales: ["can i buy one"],')
  expect(first.patch).not.toContain('can i buy two')
  expect(first.scenarios).toBeGreaterThan(first.phrases.length)
  expect(approved.sales).toEqual([])
})

it('can detect a missed job across both queues and count the same chat only once',()=>{
  const question='I want to be a courier'
  const a=sales('same',question), b=rider('same',question)
  const candidate=(...rows:HistoryRow[])=>check(...rows).candidates.find(c=>c.id==='courier-work')
  expect(candidate(a,b)).toMatchObject({threads:1,supported:false})
  expect(candidate(a,b,rider('other',question))).toMatchObject({threads:2,occurrences:3,changed:3,supported:true})
})

it.each([
  ['three-items','I need three!'],
  ['three-items','Can I have 3?'],
  ['would-like-to-buy','I would like to buy two'],
  ['delivery-work','I want to join as a delivery partner'],
  ['local-courier','Mo anvi vinn coursier'],
  ['local-courier','Je voudrais e\u0302tre coursier'],
])('checks %s against both actual phrase handlers for %s',(id,example)=>{
  const report=check(sales('a',example),sales('b',example))
  expect(report.candidates.find(c=>c.id===id)).toMatchObject({supported:true,regressions:0,phrases:[normalizeWording(example)]})
})

it('discovers new, independently recurring combinations without learning raw customer text',()=>{
  const text='Hello may I purchase two please?'
  expect(suggestions.flatMap(s=>s.phrases)).not.toContain(normalizeWording(text))
  const rows=[sales('a',text),sales('b',text),sales('c',text+' at my home'),sales('d',text+' at my home')]
  const found=check(...rows).candidates.find(c=>c.id==='quantity-request')
  expect(found).toMatchObject({phrases:['hello may i purchase two please'],threads:2,supported:true})
  expect(found?.patch).not.toContain('at my home')
  expect(check(rows[0],rows[0]).candidates.every(c=>!c.supported)).toBe(true)
  expect(check(...rows,sales('sent',text,false)).candidates.every(c=>!c.supported)).toBe(true)
})

it('excludes already approved and already routed applications from proposals',()=>{
  approved.sales=['can i buy one']
  const text='I would like to join your delivery team'
  const creole='mo le travay kom livreur'
  const report=check(...repeated,rider('c',text),rider('d',text),rider('e',creole),rider('f',creole))
  expect(report.candidates.every(c=>!c.supported)).toBe(true)
  const phrases=report.candidates.flatMap(c=>c.phrases)
  expect(phrases).not.toContain('can i buy one')
  expect(phrases).not.toContain(text.toLowerCase())
  expect(phrases).not.toContain(creole)
})

it('vetoes changes to previously answered turns and sales matches on recruitment turns',()=>{
  for (const control of [sales('ctrl','Can I buy one?',false),rider('ctrl','Can I buy one?')]) {
    expect(buy(...repeated,control)).toMatchObject({threads:2,occurrences:2,changed:3,regressions:1,supported:false})
  }
  expect(buy(rider('a','Can I buy one?'),rider('b','Can I buy one?'))).toMatchObject({occurrences:0,threads:0,supported:false})
})

it('keeps unsupported, mixed, private and negative text out of evidence and exported data',()=>{
  const examples=['No can I buy one','Can I buy one fan?','I want to be a courier and buy a fan',
    'Can I buy one?\nSTOP','Can I buy one 55555555','Can I buy one 🛒','Can I buy one? https://example.test',
    'Please cancel my order','[Attachment]','Yes I can attend on Tuesday']
  const report=check(...examples.flatMap(text=>[sales('private-a',text),sales('private-b',text)]))
  expect(report.candidates.every(c=>!c.supported && !c.occurrences && !c.changed)).toBe(true)
  const summary=JSON.stringify(report)
  for(const secret of [...examples,'private-a','private-b']) expect(summary).not.toContain(secret)
})

it('preserves clipping flags and counts, with stable results across input order',()=>{
  const rows=[...repeated,rider('thread-x','I want to be a courier')]
  const report=check(...rows)
  expect(report).toMatchObject({sales:2,rider:1,salesLimited:true,riderLimited:false,until:until.toISOString()})
  expect(check(...rows.reverse())).toEqual(report)
  expect(check(...repeated).version).not.toBe(report.version)
  expect(check(...repeated).candidates[0].patchId).toBe(report.candidates[0].patchId)
  expect(JSON.stringify(report)).not.toMatch(/key-a|key-b|thread-x|CAN I BUY ONE/)
})

it('excludes active phrases from new reviews while leaving unapproved phrases eligible',()=>{
  const sample={sales:[...repeated,sales('c','Can I buy two?'),sales('d','Can I buy two?')],rider:[],salesLimited:false,riderLimited:false}
  const live=replay(sample,until,[{phrase:'can i buy one'}])
  expect(live.candidates.flatMap(c=>c.phrases)).not.toContain('can i buy one')
  expect(live.candidates.filter(c=>c.supported).flatMap(c=>c.phrases)).toContain('can i buy two')
  expect(live.version).not.toBe(replay(sample,until).version)
})
