import { expect, it } from 'vitest'
import { privateHistory, type PrivateEvent } from './private-history'
import type { Turn } from './store'
import { CHECKED, FOLLOWUP_HELD, CHANNEL_HELD, CHANNEL_REVIEW, PRIVATE_REVIEW, attachmentHold, maxWait } from './pending'
import { LEGACY_STAFF_FORM } from './staff-form'
import { formLicencePrompt } from './licence-answer'

const sender='23050000000'
const at=(seconds:number)=>new Date(Date.now()-seconds*1000)
function message(id:string,body:string,age:number,patch:Partial<PrivateEvent>={}):PrivateEvent {
  return {app:'example',channel:'whatsapp',unowned:true,id,direction:'in',body,created_at:at(age),
    delivered:false,failed:false,intact:true,nativeText:true,reviewable:true,original:true,registered:false,
    plainExchange:true,quote:null,quoteSender:null,verifiedMessengerQuote:false,verifiedMedia:false,externalProof:false,...patch}
}
function turn(e:PrivateEvent,patch:Partial<Turn>={}):Turn {
  return {inbound_id:e.id,body:e.body!,received:e.created_at,reason:null,status:null,reply:null,
    sent_at:null,outbound_id:null,claimed:null,acknowledged:false,restricted:false,resolved:false,...patch}
}
function tracked(e:PrivateEvent,response:PrivateEvent) {
  return turn(e,{status:'sent',reply:response.body,outbound_id:response.id,
    claimed:new Date(+response.created_at-1000),sent_at:new Date(+response.created_at+1000)})
}
const quote={quote:'prompt',quoteSender:sender,original:false,plainExchange:false}
const delivered={direction:'out',delivered:true,original:false}
function sample() {
  const request=message('request','I want to apply for a rider job',1200)
  const prompt=message('prompt','Thanks for the details. Do you have a valid driving licence?',1100,delivered)
  const last=message('answer','Yea',800)
  const answer=turn(last),question=tracked(request,prompt)
  const turns=[answer,question],events=[request,prompt,last]
  const proof=()=>privateHistory(turns,events,events.length-1,sender)
  const append=(body:string,age:number,patch:Partial<PrivateEvent>={})=>{
    const extra=message('extra-'+events.length,body,age,patch)
    events.push(extra)
    turns.unshift(turn(extra))
    return extra
  }
  return {request,prompt,last,answer,question,turns,events,proof,append}
}
it.each([null,CHECKED,CHANNEL_HELD,FOLLOWUP_HELD,PRIVATE_REVIEW])('rebuilds unchanged native proof, reason %s',reason=>{
  const {answer,events,turns,proof}=sample()
  answer.storedReason=answer.reason=reason
  const clone=structuredClone({events,turns})
  expect(proof()).toBe(true)
  expect({events,turns}).toEqual(clone)
})
it('verifies the entire group, never just the latest line',()=>{
  const {append,proof,events}=sample()
  for(let i=0;i<5;i++) append('Another message',700-i*90)
  expect(proof()).toBe(true)
  events[4].body='Other'
  expect(proof()).toBe(false)
  events[4].body='Another message'
  append('One more',30)
  expect(proof()).toBe(false)
})
it.each(['What you mean by successful customer delivery pls','Is it foodstuff or ordered parcel delivery.'])('preserves job FAQs for separate topic checks · %#',body=>{
  const {append,proof}=sample()
  append(body,790)
  expect(proof()).toBe(true)
})
it.each(['Stop','I want two','Please cancel my order','I need a refund','[Attachment]','Not interested','Do not contact me','[Recruitment and customer enquiry]','I want an agent'])('rejects risky text even in an earlier bubble · %#',body=>{
  const {append,proof,last,answer}=sample()
  answer.body=last.body=body
  append('Thank you',790)
  expect(proof()).toBe(false)
})
it.each([{app:'other'},{channel:'manual'},{direction:'out'},{id:'another'},{unowned:false},{failed:true},{intact:false},{nativeText:false},
  {original:false},{reviewable:false},{plainExchange:false},{quote:'wrong'},{quoteSender:'wrong'},{verifiedMedia:true},{registered:true},
  {body:'Changed'},{created_at:at(850)},{verifiedMessengerQuote:true}])('rejects invalid incoming evidence · %#',patch=>{
  const {proof,last}=sample()
  Object.assign(last,patch)
  expect(proof()).toBe(false)
})
it.each([{app:'other'},{channel:'messenger'},{direction:'in'},{id:'another'},{unowned:false},{failed:true},{intact:false},{nativeText:false},
  {plainExchange:false},{quote:'wrong'},{quoteSender:'wrong'},{verifiedMedia:true},{delivered:false},{body:'Changed'},{created_at:at(1111)}])('rejects uncertain or altered sends · %#',patch=>{
  const {proof,prompt}=sample()
  Object.assign(prompt,patch)
  expect(proof()).toBe(false)
})
it.each([{app:'other'},{channel:'messenger'},{direction:'out'},{id:'another'},{unowned:false},{failed:true},{intact:false},{nativeText:false},
  {plainExchange:false},{original:false},{quote:'wrong'},{verifiedMedia:true},{reviewable:false},{body:'Changed'},{created_at:at(1222)}])('rejects an unverified previous request · %#',patch=>{
  const {proof,request}=sample()
  Object.assign(request,patch)
  expect(proof()).toBe(false)
})
it.each([{status:'unknown'},{status:'failed'},{status:'sending'},{claimed:at(5)},{outbound_id:'prior'},{sent_at:at(5)},{resolved:true},
  {restricted:true},{unsafeHistory:true},{reviewProof:'failed'},{reason:CHANNEL_REVIEW},{reason:attachmentHold},{reason:'Hold for review'},
  {reply:'draft'},{storedReason:'Other'},{team:{id:'staff',form:false,delivered:true}},{channel:'wrong'},{applicant_id:'wrong'}])('rejects attempts, ownership changes and other holds · %#',patch=>{
  const {proof,answer}=sample()
  Object.assign(answer,patch)
  expect(proof()).toBe(false)
})
it('checks boundaries and ties on the same private thread',()=>{
  const {proof,events,turns,request,prompt}=sample()
  events.unshift(message('prior','First',1300))
  expect(proof()).toBe(true)
  events[0].created_at=request.created_at
  expect(proof()).toBe(false)
  events[0].app='other'
  expect(proof()).toBe(true)
  events.push(message('other','Later',10,delivered))
  expect(privateHistory(turns,events,3,sender)).toBe(false)
  events.pop()
  events.splice(3,0,{...prompt,id:'extra'})
  expect(proof()).toBe(false)
})
it('does not accept a stale or future answer',()=>{
  const {last,answer,proof}=sample()
  last.created_at=answer.received=at(-100)
  expect(proof()).toBe(false)
  last.created_at=answer.received=at(maxWait/1000+1)
  expect(proof()).toBe(false)
})
it('only exact WhatsApp quotes can release an attachment hold',()=>{
  const {proof,answer,last,turns,events,append}=sample()
  answer.reason=attachmentHold
  expect(proof()).toBe(false)
  Object.assign(last,quote)
  expect(proof()).toBe(true)
  append('Part time',760)
  expect(proof()).toBe(true)
  expect(privateHistory(turns,events,3,undefined)).toBe(false)
  last.quoteSender='23051111111'
  expect(proof()).toBe(false)
  last.quoteSender=sender
  last.quote='earlier'
  expect(proof()).toBe(false)
})
it('requires native Messenger proof for a quoted answer',()=>{
  const {proof,events,last}=sample()
  events.forEach(e=>Object.assign(e,{channel:'messenger',nativeText:false}))
  expect(proof()).toBe(true)
  Object.assign(last,quote,{quoteSender:null})
  expect(proof()).toBe(false)
  last.verifiedMessengerQuote=true
  expect(proof()).toBe(true)
  last.quote='other'
  expect(proof()).toBe(false)
})
it('distinguishes the opening registered ad from a new ad during the exchange',()=>{
  const {proof,request,append}=sample()
  const ad={registered:true,plainExchange:false,original:false}
  Object.assign(request,ad)
  expect(proof()).toBe(true)
  append('New request',700,ad)
  expect(proof()).toBe(false)
})

function formSample() {
  const s=sample()
  s.prompt.body=LEGACY_STAFF_FORM
  s.prompt.externalProof=true
  const team={id:s.prompt.id,form:true,delivered:true,at:s.prompt.created_at}
  s.turns[1]=turn(s.request,{team})
  s.last.body=s.answer.body='Own car: Yes\nDriving licence: Car\nAvailability: Part-time'
  return {...s,team}
}
it('verifies a direct response to the exact original staff questionnaire',()=>{
  const {proof,prompt,team,last}=formSample()
  expect(proof()).toBe(true)
  Object.assign(last,quote)
  expect(proof()).toBe(true)
  prompt.externalProof=false
  expect(proof()).toBe(false)
  prompt.externalProof=true
  team.form=false
  expect(proof()).toBe(false)
  team.form=true
  prompt.body+=' Can I sell you something?'
  expect(proof()).toBe(false)
})
it('checks a native quotation of the licence question after a staff form',()=>{
  const {proof,prompt,events,last,turns,append}=formSample()
  const q=message('licence',formLicencePrompt,740,delivered)
  events.push(q)
  turns[0]=tracked(last,q)
  append('Yess ofc',640,{...quote,quote:q.id})
  turns[0].reason=attachmentHold
  expect(proof()).toBe(true)
  turns[0].reason=PRIVATE_REVIEW
  expect(proof()).toBe(true)
  Object.assign(last,quote)
  expect(proof()).toBe(true)
  prompt.body='Some other form'
  expect(proof()).toBe(false)
})
it('validates the complete legacy receipt and tracked follow-up together',()=>{
  const {proof,prompt,question,events,turns,answer}=sample()
  prompt.body=question.reply='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
  const follow=message('follow','Thanks for the details. Do you have a valid driving licence?',1000,delivered)
  events.splice(2,0,follow)
  turns.splice(1,0,tracked(message('followup:prompt','',1099,{created_at:question.sent_at!}),follow))
  answer.acknowledged=true
  expect(proof()).toBe(true)
  turns[1].inbound_id='followup:other'
  expect(proof()).toBe(false)
})
it('independently rechecks the quoted licence prompt after an acknowledgement and legacy receipt',()=>{
  const {proof,prompt,events,turns,last,append}=formSample()
  const ack=message('ack','Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.',740,delivered)
  const thanks=message('thanks','Okay thanks',695)
  const q=message('q','Thanks for your part-time application. I’ve noted that you have your own car. Do you currently have a valid driving licence?',650,delivered)
  events.push(ack,thanks,q)
  turns[0]=tracked(last,ack)
  turns.unshift(tracked(thanks,q))
  const answer=append('Yes i do hold a valid one',600,{...quote,quote:q.id})
  turns[0].storedReason=attachmentHold
  expect(proof()).toBe(false)
  turns[0].verifiedLicenceQuote=true
  expect(proof()).toBe(true)
  answer.quoteSender='23051111111'
  expect(proof()).toBe(false)
  answer.quoteSender=sender
  turns[0].storedReason=turns[0].reason=PRIVATE_REVIEW
  delete turns[0].verifiedLicenceQuote
  expect(proof()).toBe(true)
  ack.delivered=false
  expect(proof()).toBe(false)
  ack.delivered=true
  prompt.body='Changed'
  expect(proof()).toBe(false)
})
it('rechecks each superseded private text with the complete pending group before and after queueing',()=>{
  const {answer,append,proof,last,turns}=sample()
  answer.reason=answer.storedReason=PRIVATE_REVIEW
  append('I have a licence',695)
  turns[0].reason=turns[0].storedReason=PRIVATE_REVIEW
  append('Part time',655)
  expect(proof()).toBe(true)
  turns[0].reason=turns[0].storedReason=PRIVATE_REVIEW
  expect(proof()).toBe(true)
  expect(answer.reason).toBe(PRIVATE_REVIEW)
  last.body='Edited'
  expect(proof()).toBe(false)
  last.body=answer.body
  last.verifiedMedia=true
  expect(proof()).toBe(false)
})
it.each([{claimed:at(750)},{status:'sending'},{sent_at:at(750)},{outbound_id:'pending'},
  {reply:'draft'},{reply:''},{storedReason:null},{resolved:true},{restricted:true},{reason:CHANNEL_REVIEW}])(
  'does not reuse a private marker after a claim, draft or state change · %#',patch=>{
    const {answer,append,proof}=sample()
    answer.reason=answer.storedReason=PRIVATE_REVIEW
    append('Part time',695)
    Object.assign(answer,patch)
    expect(proof()).toBe(false)
  })
it('keeps the private marker ineligible outside the pending group',()=>{
  const {events,turns,proof}=sample()
  const older=message('older','Hello',1300)
  events.unshift(older)
  turns.push(turn(older,{reason:PRIVATE_REVIEW,storedReason:PRIVATE_REVIEW}))
  expect(proof()).toBe(false)
})
it('rejects gaps, old messages and hidden stop requests while rechecking a private group',()=>{
  const {events,append,proof,last,answer}=sample()
  answer.reason=answer.storedReason=PRIVATE_REVIEW
  append('Part time',695)
  events.splice(3,0,message('staff','We will review',720,delivered))
  expect(proof()).toBe(false)
  events.splice(3,1)
  answer.body=last.body='Stop'
  expect(proof()).toBe(false)
  answer.body=last.body='Yes'
  append('Thank you',5)
  last.created_at=answer.received=at(980)
  expect(proof()).toBe(false)
})
