import { expect, it } from 'vitest'
import { contextualFollowUp } from './followup'
import { planRecruitmentReply } from './routing'
import type { Settings } from './contract'
import type { Turn } from './store'

const prompt = 'Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const now = Date.now()
function inbound(body: string, age=0): Turn {
  return { body, received:new Date(now-age), inbound_id:'in-'+age, status:null, restricted:false,
    acknowledged:false, resolved:false, reason:null, claimed:null, sent_at:null, outbound_id:null, reply:null }
}
const previous:Turn = { ...inbound('Interested for contractor',120_000), status:'sent', reply:prompt,
  claimed:new Date(now-119_000), sent_at:new Date(now-118_000), outbound_id:'team' }
const district = inbound('Grand port ?')

it.each([59_000, 61_000])('returns each original bubble in order across a %d ms gap', gap=>{
  const yes = inbound('Yes',gap)
  const exchange = contextualFollowUp([district,yes,previous])
  expect(exchange?.pending).toEqual([yes,district])
  expect(exchange?.previous).toBe(previous)
  expect(exchange?.homeDraft).toMatch(/live in Grand Port.*working there.*town or village/)
  expect(exchange?.homeDraft).not.toMatch(/vehicle|licence|confirmed|interview|order|rate|booked/i)
})

it('accepts the district on its own, together with Yes, or in a short sequence', ()=>{
  for (const body of ['Grand Port', 'Grand-Port ？', 'Yes, Grand Port?', 'Yes\nGrand port ?']) {
    expect(contextualFollowUp([inbound(body),previous])?.homeDraft, body).toContain('town or village')
  }
  const pending = [inbound('Yes',3000),inbound('Grand',2000),inbound('port',1000),inbound('?')]
  expect(contextualFollowUp([...pending].reverse().concat(previous))?.pending).toEqual(pending)
})

it('requires the exact verified question and rejects interrupted or ambiguous exchanges', ()=>{
  expect(contextualFollowUp([])).toBeNull()
  expect(contextualFollowUp([district])).toBeNull()
  for (const reply of [null, prompt+' Please confirm.', prompt.slice(0,-1), 'Would you like to book an interview?']) {
    expect(contextualFollowUp([district,{...previous,reply}])).toBeNull()
  }
  expect(contextualFollowUp([district,{...previous,outbound_id:null}])).toBeNull()
  const yes = inbound('Yes',5000)
  for (const change of [{reason:'staff'}, {restricted:true}, {resolved:true}, {acknowledged:true},
    {status:'failed'}, {status:'unknown'}, {status:'sending'}] as const) {
    expect(contextualFollowUp([{...district,...change},previous])).toBeNull()
    expect(contextualFollowUp([district,{...yes,...change},previous])).toBeNull()
    expect(contextualFollowUp([district,{...previous,...change}])).toBeNull()
  }
  for (const change of [{claimed:new Date()}, {reply:'Check with staff'}, {outbound_id:'other'}, {sent_at:new Date()},
    {status:'sent',outbound_id:'other',reply:'Did you order this?'}] as const) {
    expect(contextualFollowUp([district,{...yes,...change},previous])).toBeNull()
  }
  for (const body of ['Yes','Yes?','Yes? Grand port','No Grand Port','Old Grand Port','Grand Port delivery?',
    'Grand Port, how much per delivery?', 'Grand Port? I want to buy a fan', 'Grand Port? Cancel', 'Mahébourg']) {
    expect(contextualFollowUp([inbound(body),previous]),body).toBeNull()
  }
  expect(contextualFollowUp([district,inbound('Cancel my order',1000),previous])).toBeNull()
})

it('rejects stale, tied, invalid and reversed timestamps', ()=>{
  for (const age of [86_400_000,0,NaN,-1]) {
    expect(contextualFollowUp([district,{...previous,received:new Date(now-age)}])).toBeNull()
  }
  expect(contextualFollowUp([district,inbound('Yes',0),previous])).toBeNull()
  expect(contextualFollowUp([district,inbound('Yes',125_000),previous])).toBeNull()
})

it.each([
  ['en','Yes','town or village','own vehicle'],
  ['fr','Oui','ville ou quel village','propre véhicule'],
  ['mfe','Wi','ki landrwa','prop veyikil'],
] as const)('resumes ordinary intake on an exact village after the %s clarification', (language,yes,home,vehicle)=>{
  const settings:Settings = {mode:'automatic',intake:'open',collect:true,faq:true,invite:true,rate:75,location:'',adIds:[]}
  const base = {settings,stage:'new',name:'Example',details:''} as const
  const reply = planRecruitmentReply({...base,history:[],text:previous.body,reading:{language,intent:'interest',affirmative:false}}).draft
  const exchange = contextualFollowUp([district,inbound(yes,5000),{...previous,reply}])
  expect(exchange?.homeDraft).toContain(home)
  expect(contextualFollowUp([district,{...previous,reply:exchange?.homeDraft??null}])).toBeNull()
  const continuation = planRecruitmentReply({...base,
    reading:{language,intent:'details',affirmative:false},history:[previous.body,yes,district.body],
    lastReply:exchange!.homeDraft,text:'Mahébourg'})
  expect(continuation.automatic).toBe(true)
  expect(continuation.draft).toContain(vehicle)
  expect(continuation.draft).not.toContain(home)
})

it('clarifies other recognised area questions and leaves a direct village answer on normal intake',()=>{
  for(const text of ['Plaines Wilhems ?', 'Savanne', 'Port Louis ?', 'Yes, Curepipe?', 'Mahébourg ?'])
    expect(contextualFollowUp([inbound(text),previous])?.homeDraft,text).toContain('town or village')
  for(const text of ['Curepipe', 'Old Grand Port', 'Unknown street?', 'Port Louis delivery?', 'Yes? Curepipe'])
    expect(contextualFollowUp([inbound(text),previous]),text).toBeNull()
})

it('preserves date questions and separated nudges without turning unrelated messages into dates',()=>{
  const offer={...previous,acknowledged:true,received:new Date(now-8000_000)}
  for(const text of ['Any other date ?', 'Are there any other interview dates?', 'Can I come on another day?',
    'Une autre date ?', 'Y a-t-il un autre jour ?', 'Ena enn lot dat ?', 'Zot ena lot zour?']){
    const question=inbound(text,420_000), nudge=inbound('？')
    expect(contextualFollowUp([question,offer])?.alternateDate,text).toBe(true)
    expect(contextualFollowUp([nudge,question,offer]),text).toMatchObject({pending:[question,nudge],previous:offer,alternateDate:true})
  }
  for(const text of ['?', 'YES', 'What time?', 'Cancel', 'Any other delivery date?', 'Any other day? Cancel my order',
    'Any other date? YES', 'No thanks', 'Why?'])
    expect(contextualFollowUp([inbound(text),offer]),text).toBeNull()
  const question=inbound('Any other date?',420_000)
  for(const t of [inbound('Yes',400_000),inbound('Cancel my order',400_000),{...inbound('?',400_000),resolved:true}])
    expect(contextualFollowUp([inbound('?'),t,question,offer])).toBeNull()
})
