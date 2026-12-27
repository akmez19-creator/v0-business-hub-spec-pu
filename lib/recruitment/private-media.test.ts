import { expect, it, vi } from 'vitest'
import { privateMedia, type PrivateMediaEvent as Event } from './private-media'
import { attachmentHold, PRIVATE_REVIEW, PRIVATE_HELD } from './pending'
import { LEGACY_STAFF_FORM } from './staff-form'
import type { Turn } from './store'

vi.mock('server-only',()=>({}))
const at=(seconds:number)=>new Date(Date.now()-seconds*1000)
const greeting='Hello! Can I get more info on this?'
const question='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
function event(id:string,body:string|null,age:number,patch:Partial<Event>={}):Event {
  return {app:'app',channel:'whatsapp',unowned:true,available:true,id,direction:'in',body,created_at:at(age),
    delivered:false,failed:false,intact:true,nativeText:true,reviewable:true,original:true,registered:false,
    plainExchange:true,quote:null,quoteSender:null,verifiedMessengerQuote:false,verifiedMedia:false,
    externalProof:false,verifiedDocument:false,originalType:'text',editTarget:null,editedBody:null,...patch}
}
function turn(e:Event,patch:Partial<Turn>={}):Turn {
  return {body:e.body??'[Attachment]',inbound_id:e.id,received:e.created_at,status:null,claimed:null,
    sent_at:null,reply:null,outbound_id:null,reason:null,restricted:false,resolved:false,acknowledged:false,...patch}
}
function sample(type='document',form=false,answer?:string) {
  const request=event('request',greeting,480,{registered:true,original:false,plainExchange:false})
  const prompt=event('prompt',form?LEGACY_STAFF_FORM:question,430,{direction:'out',original:false,delivered:true,externalProof:true})
  const file=event('file',type==='document'?'Sample CV.pdf':null,250,{nativeText:false,original:false,plainExchange:false,
    reviewable:false,verifiedDocument:type==='document',verifiedMedia:type!=='document',originalType:type})
  const original=turn(request,form?{team:{id:prompt.id,at:prompt.created_at,form:true,delivered:true}}:
    {status:'sent',reply:prompt.body,claimed:at(435),sent_at:at(425),outbound_id:prompt.id})
  const latest=turn(file,{reason:attachmentHold,storedReason:attachmentHold})
  const events=[request,prompt,file],turns=[latest,original]
  if (answer) {
    const response=event('response',answer,266)
    events.splice(2,0,response)
    turns.splice(1,0,turn(response))
  }
  const proof=()=>privateMedia(turns,events,events.length-1)
  return {events,turns,request,prompt,file,original,latest,proof}
}
it.each(['document','image','audio'])('verifies one original %s after an exact tracked intake or team form',type=>{
  for (const staff of [false,true]) for (const reply of [undefined,'Part time to start']) {
    const example=sample(type,staff,reply)
    for (const stage of [attachmentHold,PRIVATE_REVIEW]) {
      example.latest.reason=example.latest.storedReason=stage
      const before=structuredClone([example.events,example.turns])
      expect(example.proof()).toBe(true)
      expect([example.events,example.turns]).toEqual(before)
    }
  }
})
it('allows direct applications and a verified question with a town and vehicle',()=>{
  const {proof,request,original,prompt}=sample('image',false,'Part time to start')
  original.body=request.body='I want to apply as a delivery rider'
  Object.assign(request,{registered:false,original:true,plainExchange:true})
  original.reply=prompt.body='Thanks, I’ve noted Chemin Grenier and the Yaris. Do you have a valid driving licence, and are you looking for full-time or part-time work?'
  expect(proof()).toBe(true)
  original.body=request.body='Hello'
  expect(proof()).toBe(false)
})
it.each(['NIC.pdf','National ID.pdf','id_card.pdf','Passport.pdf','Bank Statement.pdf','Order.pdf','NationalIdentity.pdf',
  'IDCard.pdf','NIC12.pdf','MyNIC.pdf','IDScan.pdf','Permis.pdf','Passeport.pdf','ma carte.pdf','PassPort.pdf',
  'My driving licence.pdf','BRN.pdf','certificate of morality.pdf','Medical.pdf','Stop.pdf','CV 51000000.pdf',
  'CV.exe.pdf','CV.pdf.txt','CV.pdf?','file.pdf\n','my.pdf.pdf','../CV.pdf','CV\u200b.pdf','[Attachment]','CV.jpg',''])('blocks sensitive or unverified names · %#',name=>{
  const {proof,file,latest}=sample()
  latest.body=file.body=name
  expect(proof()).toBe(false)
})
it.each([
  {available:false},{unowned:false},{failed:true},{intact:false},{originalType:'external'},{channel:'messenger'},
  {verifiedDocument:false},{verifiedMedia:true},{body:'changed.pdf'},{quote:'prompt'},{quoteSender:'other'},
  {nativeText:true},{plainExchange:true},{delivered:true},{externalProof:true},{editTarget:'request'},
  {editedBody:'hello'},{app:'wrong'},{registered:true},{id:'other'},{direction:'out'},{created_at:at(480)},
])('refuses uncertain media, custom text or an altered source · %#',patch=>{
  const {proof,file}=sample()
  Object.assign(file,patch)
  expect(proof()).toBe(false)
})
it.each(['Stop','Yes','Thanks','I want two','Can I have a call?','Full time?','I have a full time job now',
  'Part time to start, then I will decide','Interview','My order','Part time together with SMS code','I have my own car'])
('refuses unrelated text and unconfirmed answers before the file · %#',answer=>{
  expect(sample('image',false,answer).proof()).toBe(false)
})
it.each([{externalProof:false},{delivered:false},{plainExchange:false},{failed:true},{id:'other'},{body:'Other question'},
  {nativeText:false},{direction:'in'},{app:'foreign'},{created_at:at(240)}])('requires the original, delivered team form · %#',patch=>{
  const {proof,prompt}=sample('audio',true)
  Object.assign(prompt,patch)
  expect(proof()).toBe(false)
})
it.each(['How are you?','Your interview is confirmed.','You’re invited to a rider interview. Can you attend?',
  'I’d like to book an appointment. Do you have your own vehicle?','Thanks for sending your rider application details. What is your price?',
  'Thanks for the details. Do you have your own vehicle? Can you accept an order?'])('requires a complete known intake question · %#',text=>{
  const {proof,prompt,original}=sample('image')
  original.reply=prompt.body=text
  expect(proof()).toBe(false)
})
it.each([{restricted:true},{unsafeHistory:true},{resolved:true},{acknowledged:true},{reason:PRIVATE_HELD},{outbound_id:'other'},
  {status:'unknown'},{reason:null},{claimed:at(260)},{sent_at:at(230)},{reply:'draft'},{reviewProof:'failed'},
  {team:{form:false,id:'other'}},{applicant_id:'another'},{channel:'messenger'}])('preserves delivery or ownership restrictions · %#',patch=>{
  const {proof,latest}=sample()
  Object.assign(latest,patch)
  expect(proof()).toBe(false)
})
it('refuses earlier unresolved, additional or newer activity and ambiguous chronology',()=>{
  const {proof,turns,events,file,latest,original,prompt}=sample('image',false,'Part time to start')
  const extra=event('earlier','Stop',800)
  events.unshift(extra)
  expect(proof()).toBe(false)
  turns.push(turn(extra,{reason:attachmentHold}))
  expect(proof()).toBe(false)
  turns.pop()
  events.shift()
  expect(proof()).toBe(true)
  events.push(event('staff','Manual response',230,{direction:'out'}))
  expect(privateMedia(turns,events,events.length-2)).toBe(false)
  events.pop()
  original.sent_at=at(260)
  expect(proof()).toBe(false)
  original.sent_at=at(425)
  latest.received=file.created_at=prompt.created_at
  expect(proof()).toBe(false)
})
it('refuses an earlier unanswered turn even when its hold reason is missing',()=>{
  const {proof,turns,events,request,original}=sample('image')
  original.body=request.body='Part time to start'
  Object.assign(request,{registered:false,original:true,plainExchange:true})
  const earlier=event('earlier',greeting,550,{registered:true,original:false,plainExchange:false})
  turns.push(turn(earlier))
  events.unshift(earlier)
  expect(proof()).toBe(false)
})
