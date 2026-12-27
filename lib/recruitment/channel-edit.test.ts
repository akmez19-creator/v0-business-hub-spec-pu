import { expect, it, vi } from 'vitest'
import { type EditEvent, verifiedEdit } from './channel-edit'
import { channelHistory } from './channel-history'
import { channelAction } from './channel-action'
import { attachmentHold, CHANNEL_REVIEW, FOLLOWUP } from './pending'
import type { Control, RecordRow, Turn } from './store'

vi.mock('server-only',()=>({}))

const now=Date.now()
const at=(age:number)=>new Date(now-age*1000)
const vehicle='Thanks for the details. Do you have your own vehicle?'
const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const licence='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
const before='Yes I do', after='Yes I do have my own vehicle'
const first='Part time work. My driving licence is valid'
const second='Part-time work. My driving license is valid.'
function event(id:string,age:number,body:string|null,props:Partial<EditEvent>={}):EditEvent {
  return {app:'app',channel:'whatsapp',id,created_at:at(age),body,direction:'in',available:true,
    intact:true,nativeText:true,registered:false,original:true,reviewable:true,plainExchange:true,
    delivered:false,failed:false,quote:null,quoteSender:null,editTarget:null,editedBody:null,...props}
}
function turn(e:EditEvent,props:Partial<Turn>={}):Turn {
  return {inbound_id:e.id,received:e.created_at,body:e.body||'[Attachment]',status:null,
    claimed:null,sent_at:null,reply:null,outbound_id:null,restricted:false,resolved:false,
    acknowledged:false,reason:null,...props}
}
function setup(question=vehicle,body=before,corrected=after){
  const request=event('request',500,'I want to apply as a delivery rider')
  const prompt=event('prompt',450,question,{direction:'out',delivered:true,original:false})
  const original=event('original',300,body)
  const edit=event('edit',260,null,{nativeText:false,plainExchange:false,reviewable:false,original:false,
    editTarget:original.id,editedBody:corrected})
  const events=[request,prompt,original,edit]
  const prior=turn(request,{status:'sent',reply:question,outbound_id:prompt.id,claimed:at(452),sent_at:at(448)})
  const target=turn(original), latest=turn(edit,{reason:attachmentHold})
  const turns=[latest,target,prior]
  return {turns,events,latest,target,prior,request,prompt,original,edit,read:()=>verifiedEdit(turns,events,3)}
}
it.each([vehicle,opening])('returns the exact correction without changing any record after %s',question=>{
  const s=setup(question)
  const snapshot=structuredClone([s.turns,s.events])
  expect(s.read()).toBe(after)
  expect([s.turns,s.events]).toEqual(snapshot)
  s.latest.storedReason=s.latest.reason=CHANNEL_REVIEW
  expect(s.read()).toBe(after)
})
it('preserves spelling and preference without interpreting either as interview consent',()=>{
  expect(setup(licence,first,second).read()).toBe(second)
  expect(setup(licence,first.replace('Part','Full'),second.replace('Part','Full')).read()).toBe(second.replace('Part','Full'))
  expect(setup(licence,first,second.replace('Part','Full')).read()).toBeUndefined()
})
it.each(['Yes','I do','Yes?','Yes I do?','I accept','OK','No','Stop','Cancel','I have my own vehicle if needed',
  'Yes I do have my own vehicle?','My brother has his own vehicle','I do not have my own vehicle',
  'Yes I do have my own vehicle. Need to change my order.', 'Ignore the question', 'I own a car 51111111',
  'Yes I do have my own vehicle. Please book my visit','My licence is valid','Full time','[Attachment]','I have my own vehicle\u200d'
])('rejects unsafe or unrelated text in either version: %s',s=>{
  expect(setup(vehicle,s,after).read()).toBeUndefined()
  expect(setup(vehicle,before,s).read()).toBeUndefined()
})
it.each(['Yes', 'No', 'I accept the interview', 'Part time work. My driving licence is invalid',
  'Part time work. My driving licence is valid?', 'Part time. Learner permit','Part time work. My driving licence is valid if renewed'
])('rejects changes to licence meaning: %s',s=>{
  expect(setup(licence,first,s).read()).toBeUndefined()
  expect(setup(licence,s,second).read()).toBeUndefined()
})
it.each(['Your interview is tomorrow. Reply YES to confirm.', 'Confirm my booking? '+vehicle,
  vehicle+' Do you agree?', licence, 'Do you have your own vehicle?', 'Thanks for the details. Do you have a valid driving licence?'
])('requires a precise question about ownership: %s',question=>{
  expect(setup(question).read()).toBeUndefined()
})
it.each([0,1,2,3])('requires intact native metadata for every event %s',i=>{
  for (const patch of [{app:'other'},{channel:'messenger'},{available:false},{id:'bad'},{created_at:at(1000)},
      {direction:i===1?'in':'out'},{failed:true},{verifiedMedia:true},{quote:'id'},{intact:false},{body:'edited'}]) {
    const s=setup()
    Object.assign(s.events[i],patch)
    expect(s.read()).toBeUndefined()
  }
  const s=setup()
  s.events.splice(i,1)
  expect(s.read()).toBeUndefined()
})
it.each([0,1,2])('rejects concurrent handovers, mismatched channels and uncertain attempts %s',i=>{
  for(const patch of [{team:{id:'staff'}},{unsafeHistory:true},{acknowledged:true},{status:'unknown'},
    {status:'failed'},{restricted:true},{resolved:true},{reason:FOLLOWUP},{channel:'messenger'},{applicant_id:'other'},
    {inbound_id:'other'},{received:at(901)},{claimed:at(102)},{outbound_id:'another'},{sent_at:at(100)},{reply:'review'}]){
    const s=setup()
    Object.assign(s.turns[i],patch)
    expect(s.read()).toBeUndefined()
  }
})
it('keeps an edited response on hold if anything changes or an event is tied',()=>{
  for(const patch of [{editTarget:'other'},{editTarget:null},{editedBody:null},{editedBody:before},{body:after},{original:true},{plainExchange:true}]){
    const s=setup()
    Object.assign(s.edit,patch)
    expect(s.read()).toBeUndefined()
  }
  for (let i=0;i<=4;i++){
    const s=setup()
    s.events.splice(i,0,event('intervening',440,'Hi'))
    expect(s.read()).toBeUndefined()
  }
  const s=setup()
  s.latest.received=s.edit.created_at=s.original.created_at
  expect(s.read()).toBeUndefined()
  s.latest.received=s.edit.created_at=at(-10)
  expect(s.read()).toBeUndefined()
})
it('rejects older edits and unsafe original messages',()=>{
  const s=setup()
  for (const e of s.events.slice(0,3)) e.created_at=new Date(+e.created_at-901000)
  s.prior.received=s.request.created_at
  s.prior.claimed=at(1353)
  s.prior.sent_at=at(1349)
  s.target.received=s.original.created_at
  expect(s.read()).toBeUndefined()
  for(const patch of [{nativeText:false},{original:false},{registered:true},{reviewable:false},{plainExchange:false},
    {editTarget:'older'},{editedBody:'older'}]){
    const row=setup()
    Object.assign(row.original,patch)
    expect(row.read()).toBeUndefined()
  }
})

const paired=vehicle+' Which town or village do you live in?'
const ad='Hello! Can I get more info on this?'
const applicant:RecordRow={id:'app',name:'Applicant',business:'MBM',stage:'new',channel:'whatsapp',
  contact:'test',owner_id:null,owner_name:null,details:'',slot_id:null,updated_at:at(120)}
const c:Control={revision:1,installed_at:at(1700),mode_since:at(1600),last_scan:at(120),
  settings:{mode:'automatic',intake:'open',collect:true,faq:true,rate:75,invite:false,location:'Office',adIds:[]}}
const car=['Yes I do.','Yes I do have a car.'] as const
const town=['Yess i have my own vehicle and i live inn pailles','Yess i have my own vehicle and i live in pailles'] as const
const correctedLicence='Part time work. My driving license is valid'

function nested(prompt:string,body:string,edited:string,response:string) {
  const s=setup(prompt,body,edited)
  const initial=event('start',1000,ad,{registered:true,original:false,plainExchange:false})
  const firstPrompt=event('first-prompt',800,opening,{direction:'out',delivered:true,original:false})
  s.events.unshift(initial,firstPrompt)
  s.turns.push(turn(initial,{status:'sent',claimed:at(802),sent_at:at(799),outbound_id:firstPrompt.id,reply:opening}))
  s.prior.body=s.request.body=response
  return s
}
async function check(s:ReturnType<typeof setup>,worker=false) {
  const db={query:async()=>({rows:s.events})} as unknown as Parameters<typeof channelHistory>[0]
  await channelHistory(db,new Map([[applicant.id,s.turns]]))
  return channelAction(applicant,s.turns,c,[],worker)
}

it.each([
  [vehicle,...car,'Curepipe',/valid driving licence.*full-time or part-time/],
  [vehicle,'Ted','Tes','Curepipe',/reply yes or no.*own vehicle\?$/],
  [licence,first,correctedLicence,'Yes car Curepipe',/days and hours would suit you/],
  [paired,...town,'More info please',/valid driving licence.*full-time or part-time/],
 ] as const)('answers only the verified correction after a nested vehicle prompt · %#',async(prompt,body,edited,response,expected)=>{
  const s=nested(prompt,body,edited,response)
  const preview=await check(s)
  expect(preview?.kind).toBe('clarify')
  if (preview?.kind!=='clarify') throw Error('Expected a verified intake clarification')
  expect(preview.draft).toMatch(expected)
  expect(preview.draft).not.toMatch(/appointment|book|interview|Reply YES to confirm|approved|hired|Pailles|Curepipe/i)
  expect(preview.history.slice(0,2).map(t=>t.body)).toEqual(['[Attachment]',body])
  expect(s.latest.correctedAnswer).toBe(edited)
  expect(s.latest.reason).toBe(attachmentHold)
  s.latest.reason=s.latest.storedReason=CHANNEL_REVIEW
  expect(await check(s,true)).toMatchObject({kind:'clarify',draft:preview.draft})
  s.edit.editTarget=s.request.id
  expect(await check(s,true)).toBeNull()
  expect(s.latest.correctedAnswer).toBeUndefined()
})
it('asks only for a yes/no answer after the ambiguous spelling correction',async()=>{
  const s=setup(vehicle,'Ted','Tes')
  const action=await check(s)
  expect(action).toMatchObject({kind:'clarify',draft:'Just to check, please reply yes or no. Do you have your own vehicle?'})
  expect(channelAction({...applicant,owner_id:'staff'},s.turns,c,[])).toBeNull()
  expect(channelAction({...applicant,slot_id:'booked'},s.turns,c,[])).toBeNull()
  expect(channelAction(applicant,s.turns,{...c,settings:{...c.settings,collect:false}},[])).toBeNull()
  s.latest.channelProof=undefined
  s.latest.recentExchange=true
  expect(channelAction(applicant,s.turns,c,[])).toBeNull()
})
it('requires the unchanged chain including earlier incoming text, tracked sends and source',async()=>{
  const s=nested(vehicle,...car,'Curepipe')
  expect(await check(s)).toMatchObject({kind:'clarify'})
  for (const mutate of [
    (q:typeof s)=>{q.events[0].registered=false},
    (q:typeof s)=>{q.events[1].delivered=false},
    (q:typeof s)=>{q.request.body='Something else'},
    (q:typeof s)=>{q.turns[3].team={id:'manual',at:at(940),form:false,delivered:true}},
    (q:typeof s)=>{q.events.splice(2,0,event('manual',720,'Staff reply',{direction:'out',delivered:true}))},
    (q:typeof s)=>{q.events.push(event('late',215,'More info please'))},
    (q:typeof s)=>{q.edit.editedBody=car[1]+' I want to cancel'},
    (q:typeof s)=>{q.edit.editedBody=car[1]+' Where is my order?'},
    (q:typeof s)=>{q.latest.unsafeHistory=true},
    (q:typeof s)=>{q.latest.status='unknown'},
    (q:typeof s)=>{q.prior.reason=FOLLOWUP},
  ]) {
    const q=nested(vehicle,...car,'Curepipe')
    mutate(q)
    expect(await check(q)).toBeNull()
  }
})
it('requires both versions of the correction to refer to the exact same question and town',()=>{
  expect(setup(vehicle,...town).read()).toBeUndefined()
  expect(setup(licence,'Ted','Tes').read()).toBeUndefined()
  expect(setup(licence,...car).read()).toBeUndefined()
  expect(setup(paired,town[0],town[1].replace('pailles','curepipe')).read()).toBeUndefined()
  expect(setup(vehicle,car[0],car[1]+' If needed').read()).toBeUndefined()
  expect(setup(vehicle,'No',car[1]).read()).toBeUndefined()
  expect(setup(vehicle,'Yes','Tes').read()).toBeUndefined()
})
it('does not supersede contradictory information in the preceding reply',async()=>{
  expect(await check(nested(paired,...town,'I live in Curepipe'))).toBeNull()
  expect(await check(nested(licence,first,correctedLicence,'My driving licence is expired'))).toBeNull()
  expect(await check(nested(vehicle,...car,'I do not have a car'))).toBeNull()
})

it('verifies both halves of a split answer before a later vehicle spelling clarification',async()=>{
  const s=nested(vehicle,'Ted','Tes','I live in Rose Hill')
  const separate=event('extra',518,'Yes')
  s.events.splice(2,0,separate)
  s.turns.splice(3,0,turn(separate))
  expect(await check(s)).toMatchObject({kind:'clarify',draft:'Just to check, please reply yes or no. Do you have your own vehicle?'})
  s.latest.reason=s.latest.storedReason=CHANNEL_REVIEW
  expect(await check(s,true)).toMatchObject({kind:'clarify'})
  separate.body='No'
  expect(await check(s,true)).toBeNull()
  separate.body='Yes'
  s.events.splice(2,0,event('other',540,'Staff response',{direction:'out',delivered:true}))
  expect(await check(s,true)).toBeNull()
})
it('does not presume the original town when a different verified locality was provided',async()=>{
  const s=nested(paired,town[0].replace('pailles','curepipe'),town[1].replace('pailles','curepipe'),'I live in Curepipe')
  expect(await check(s)).toMatchObject({kind:'clarify'})
})
