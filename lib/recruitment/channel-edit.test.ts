import { expect, it } from 'vitest'
import { type EditEvent, verifiedEdit } from './channel-edit'
import { attachmentHold, CHANNEL_REVIEW, FOLLOWUP } from './pending'
import type { Turn } from './store'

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
