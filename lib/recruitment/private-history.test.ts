import { expect, it } from 'vitest'
import { privateHistory, type PrivateEvent } from './private-history'
import type { Turn } from './store'
import { CHECKED, FOLLOWUP_HELD, CHANNEL_HELD, CHANNEL_REVIEW, PRIVATE_REVIEW, attachmentHold, maxWait } from './pending'
import { LEGACY_STAFF_FORM } from './staff-form'
import { formLicencePrompt } from './licence-answer'
import { invitation, interviewConfirmation } from './invitations'
import { withWorkRegionPrompt, workRegionResponse } from './work-regions'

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

function bookedAfterForm(followups=0,marker=false) {
  const s=formSample()
  const {turns,events,append}=s
  const slot={id:'later',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',
    paused:true,capacity:1,booked:1,autoInvite:true}
  const receipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
  const sent=(body:string,age:number)=>{
    const out=message('out-'+events.length,body,age,delivered)
    turns[0]=tracked(events[events.length-1],out)
    events.push(out)
    return out
  }
  let age=770
  for (let n=0;n<followups;n++) {
    sent('Do you have your own vehicle?',age)
    append('Yes',age-20)
    age-=40
  }
  const offer='Thanks.\n\n'+invitation(slot,'Office','en')
  if (marker) {
    const ack=sent(receipt,age)
    const follow=message('offer',offer,age-10,delivered)
    const virtual=message('followup:'+ack.id,'',age-1,{created_at:turns[0].sent_at!})
    turns.unshift(tracked(virtual,follow))
    events.push(follow)
  } else sent(offer,age)
  append('YES',age-20)
  sent(withWorkRegionPrompt(interviewConfirmation(slot,'Office','en'),'en'),age-40)
  append('North',age-60)
  return s
}
it.each([0,1,2,3,4])('rechecks the full original questionnaire across intervening replies · %#',n=>{
  const {proof,turns,last,request}=bookedAfterForm(n)
  expect(workRegionResponse(turns)?.regions).toEqual(['North'])
  expect(proof()).toBe(true)
  Object.assign(request,{registered:true,plainExchange:false,original:false})
  Object.assign(last,quote)
  expect(proof()).toBe(true)
  last.quoteSender='23059999999'
  expect(proof()).toBe(false)
})
it('verifies a Messenger staff questionnaire and quoted response before the appointment',()=>{
  const {proof,events,last}=bookedAfterForm(1)
  events.forEach(e=>Object.assign(e,{channel:'messenger',nativeText:false}))
  Object.assign(last,quote,{quoteSender:null,verifiedMessengerQuote:true})
  expect(proof()).toBe(true)
  last.verifiedMessengerQuote=false
  expect(proof()).toBe(false)
})
it.each([
  [0,{id:'changed'}],[0,{body:'Different source'}],[0,{nativeText:false}],
  [1,{externalProof:false}],[1,{body:'Other staff message'}],[1,{delivered:false}],
  [2,{intact:false}],[2,{body:'Changed'}],[2,{registered:true}],[2,{reviewable:false}],
  [3,{failed:true}],[3,{id:'other'}],[3,{body:'New question'}],[3,{delivered:false}],
  [4,{direction:'out'}],[4,{verifiedMedia:true}],[4,{app:'other'}],[4,{unowned:false}],
  [5,{created_at:at(600)}],[6,{body:'Actually no'}],
] as const)('rejects changed or untrusted rows anywhere between form and answer · %#',(index,patch)=>{
  const {proof,events}=bookedAfterForm(1)
  Object.assign(events[index],patch)
  expect(proof()).toBe(false)
})
it('rejects missing, tied or extra rows during the prior application',()=>{
  const {events,proof}=bookedAfterForm(2)
  const [removed]=events.splice(4,1)
  expect(proof()).toBe(false)
  events.splice(4,0,removed)
  events.splice(5,0,message('staff','Please follow up',740,delivered))
  expect(proof()).toBe(false)
  events.splice(5,1)
  events[4].created_at=events[3].created_at
  expect(proof()).toBe(false)
})
it('rejects a second questionnaire earlier in the same application',()=>{
  const {turns,events,proof}=bookedAfterForm()
  const origin=message('prior','Rider job',1600)
  const previous=message('earlier-form',LEGACY_STAFF_FORM,1570,{...delivered,externalProof:true})
  events.unshift(origin,previous)
  turns.push(turn(origin,{team:{form:true,delivered:true,id:previous.id,at:previous.created_at}}))
  expect(proof()).toBe(false)
})
it('checks prior staff responses split over multiple real messages',()=>{
  const {proof,events,turns}=bookedAfterForm(1)
  const detail=message('detail','Own car: yes',825)
  events.splice(2,0,detail)
  turns.splice(turns.length-1,0,turn(detail))
  expect(proof()).toBe(true)
  detail.body='Changed'
  expect(proof()).toBe(false)
})
it('only permits exact synthetic receipt timestamps behind a signed confirmation',()=>{
  const {proof,events,turns}=bookedAfterForm(0,true)
  expect(proof()).toBe(true)
  const marker=turns[2],original=turns[3]
  marker.received=new Date(+original.sent_at!+1)
  expect(proof()).toBe(false)
  marker.received=original.sent_at!
  marker.inbound_id='followup:unrelated'
  expect(proof()).toBe(false)
  marker.inbound_id='followup:'+original.outbound_id
  expect(proof()).toBe(true)
  events[3].delivered=false
  expect(proof()).toBe(false)
  events[3].delivered=true
  events[4].body='Different offer'
  expect(proof()).toBe(false)
})
it('proves a legacy receipt behind the confirmation even without a questionnaire',()=>{
  const {proof,turns,events}=bookedAfterForm(0,true)
  turns.pop()
  events.splice(0,2)
  expect(proof()).toBe(true)
  events.shift()
  expect(proof()).toBe(false)
})
it('can verify a delayed standalone pay definition without combining other late replies',()=>{
  const {proof,turns,prompt,question,answer,last,request,append}=sample()
  request.created_at=question.received=at(6000)
  question.claimed=at(5890)
  prompt.created_at=at(5850)
  question.sent_at=at(5830)
  prompt.body=question.reply='The own vehicle rate is Rs 75 per successful customer delivery.'
  answer.body=last.body='Yes'
  last.created_at=answer.received=at(5600)
  const next=append('What do you mean by a successful customer delivery?',800)
  expect(proof()).toBe(true)
  for(const body of ['Yes','I can come','Where is my delivery?','What do you mean by a successful customer delivery? Stop']) {
    next.body=turns[0].body=body
    expect(proof()).toBe(false)
  }
})

it('checks one additional delivered prompt when recovering interview context',()=>{
  const {turns,events}=sample()
  expect(privateHistory(turns,events,2,sender,2)).toBe(false)
  const job=message('job','Rider application',1500)
  const offer=message('offer','Test interview invitation',1420,delivered)
  turns.push(tracked(job,offer))
  events.unshift(job,offer)
  expect(privateHistory(turns,events,4,sender,2)).toBe(true)
  offer.delivered=false
  expect(privateHistory(turns,events,4,sender,2)).toBe(false)
  expect(privateHistory(turns,events,4,sender)).toBe(true)
})
it('requires all original messages when a plain double question mark was flagged as an attachment',()=>{
  const hello=message('start','Hello! Can I get more info on this?',1700)
  const intro=message('intro','Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?',1620,delivered)
  const town=message('home','living in terre rouge',1450)
  const car=message('car','yes i do have a car',1440)
  const question=message('job','and i want to have information how does this work',1430)
  const repeat=message('repeat','Thanks for the details. Do you have your own vehicle? Which town or village do you live in?',1410,delivered)
  const last=message('new','??',1390,{originalType:'text'})
  const turns=[turn(last,{reason:attachmentHold,storedReason:attachmentHold}),tracked(question,repeat),turn(car),turn(town),tracked(hello,intro)]
  const history=[hello,intro,town,car,question,repeat,last]
  const proof=()=>privateHistory(turns,history,6,sender)
  expect(proof()).toBe(true)
  for (const patch of [{nativeText:false},{originalType:'image'},{verifiedMedia:true},{original:false},{quote:'repeat'},{registered:true},{body:'?'}]) {
    expect(privateHistory(turns,[...history.slice(0,6),{...last,...patch}],6,sender)).toBe(false)
  }
  town.body='untracked message'
  expect(proof()).toBe(false)
})
