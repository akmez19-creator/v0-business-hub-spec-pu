import { expect, it } from 'vitest'
import { channelReviewProof, type ChannelReviewEvent as Event } from './channel-review-proof'
import { attachmentHold, CHANNEL_REVIEW, CHECKED, FOLLOWUP, maxWait } from './pending'
import type { Turn } from './store'

const phone='23050001111'
const prompt='Thanks for the details. Do you have a valid driving licence?'
const opening='I want to apply as a delivery rider'
const greeting='Hello! Can I get more info on this?'
const known=(s:string)=>s===prompt
const at=(age:number)=>new Date(Date.now()-age*1000)
function event(id:string,body:string,age:number,patch:Partial<Event>={}): Event {
  return {app:'test',channel:'whatsapp',available:true,direction:'in',created_at:at(age),id,body,failed:false,
    intact:true,reviewable:true,nativeText:true,original:true,registered:false,plainExchange:true,delivered:false,
    quote:null,quoteSender:null,...patch}
}
function turn(e:Event,patch:Partial<Turn>={}):Turn {
  return {inbound_id:e.id,body:e.body||'[Attachment]',received:e.created_at,claimed:null,sent_at:null,
    outbound_id:null,reply:null,status:null,reason:null,team:undefined,unsafeHistory:false,restricted:false,
    resolved:false,acknowledged:false,...patch}
}
function tracked(request:Event,sent:Event):Turn {
  return turn(request,{claimed:new Date(+sent.created_at-1000),sent_at:new Date(+sent.created_at+1000),
    status:'sent',outbound_id:sent.id,reply:sent.body})
}
const quote={quote:'question',quoteSender:phone,original:false,plainExchange:false}
const media={body:null,verifiedMedia:true,reviewable:false,nativeText:false,original:false,plainExchange:false}
function setup(mode:'quote'|'media'|'plain'='quote') {
  const request=event('start',opening,360)
  const sent=event('question',prompt,320,{direction:'out',original:false,delivered:true})
  const incoming=event('answer','Yes car',260,mode==='media'?media:mode==='quote'?quote:{})
  const current=turn(incoming,{reason:mode==='plain'?null:attachmentHold})
  const prior=tracked(request,sent)
  const turns=[current,prior], events=[request,sent,incoming]
  const append=(body:string,age:number,patch:Partial<Event>={})=>{
    const e=event('extra'+events.length,body,age,patch)
    events.push(e)
    turns.unshift(turn(e,{reason:(e.quote || e.verifiedMedia)?attachmentHold:null}))
  }
  const proof=()=>channelReviewProof(turns,events,events.length-1,phone,known)
  return {events,turns,request,sent,incoming,current,prior,append,proof}
}

it.each([null,attachmentHold,CHECKED,CHANNEL_REVIEW])('rebuilds a verified native quotation in state %s',reason=>{
  const {current,turns,events,proof}=setup()
  current.reason=current.storedReason=reason
  const original=structuredClone({turns,events})
  expect(proof()).toBe('quoted')
  expect({turns,events}).toEqual(original)
})
it('verifies a quote followed by regular bubbles, even when the older quote is held',()=>{
  const {append,proof,turns}=setup()
  append('I live in Curepipe',240)
  expect(proof()).toBe('quoted')
  turns[0].reason=CHANNEL_REVIEW
  expect(proof()).toBe('quoted')
  turns[1].reason='Check the previous exchange.'
  expect(proof()).toBeUndefined()
})
it('allows a second bubble quoting only the same prompt',()=>{
  const {append,events,proof}=setup('plain')
  append('I have a valid driving licence',250,quote)
  expect(proof()).toBe('quoted')
  events[3].quote='answer'
  expect(proof()).toBeUndefined()
})
it('allows up to five direct plain texts in a one-minute group',()=>{
  const {append,proof}=setup('plain')
  for (const age of [250,240,230,225]) append('Curepipe',age)
  expect(proof()).toBe('plain')
  append('Full time',215)
  expect(proof()).toBeUndefined()
})
it('requires the exact registered source of a generic job-ad greeting',()=>{
  const {prior,request,proof}=setup()
  request.body=prior.body=greeting
  expect(proof()).toBeUndefined()
  Object.assign(request,{original:false,registered:true,plainExchange:false})
  expect(proof()).toBe('quoted')
  request.nativeText=false
  expect(proof()).toBeUndefined()
  request.nativeText=true
  prior.body=request.body='Can you deliver today?'
  expect(proof()).toBeUndefined()
})
it('requires verified Messenger quote metadata and a direct application',()=>{
  const {events,current,incoming,request,prior,proof}=setup()
  events.forEach(e=>Object.assign(e,{channel:'messenger',nativeText:false,quoteSender:null}))
  current.reason=null
  expect(proof()).toBeUndefined()
  incoming.verifiedMessengerQuote=true
  expect(proof()).toBe('quoted')
  request.registered=true
  request.body=prior.body=greeting
  expect(proof()).toBeUndefined()
})
it.each([undefined,'','unknown','23050002222','+23050001111'])('rejects a missing or incorrect display phone %s',sender=>{
  const {events,turns}=setup()
  expect(channelReviewProof(turns,events,2,sender,known)).toBeUndefined()
})
it('permits other earlier replies only with a tracked application and exact latest question',()=>{
  const {events,turns,request,prior,proof}=setup()
  const start=event('earlier',opening,1200)
  const first=event('first','Thanks for contacting us. Which town are you from?',1000,{direction:'out',delivered:true})
  request.body=prior.body='Curepipe'
  expect(proof()).toBeUndefined()
  events.unshift(start,first)
  turns.push(tracked(start,first))
  expect(proof()).toBe('quoted')
  Object.assign(request,{...quote,quote:'first'})
  expect(proof()).toBeUndefined()
  expect(channelReviewProof(turns,events,4,phone,s=>known(s) || s===first.body)).toBe('quoted')
  first.failed=true
  expect(channelReviewProof(turns,events,4,phone,()=>true)).toBeUndefined()
})
it('accepts a fresh direct application without depending on an older unavailable source',()=>{
  const {turns,events,proof}=setup()
  const prior=event('prior','Hi',2000)
  const previous=event('previous','Thanks.',1900,{direction:'out',delivered:true})
  turns.push(tracked(prior,previous))
  events.unshift(previous)
  expect(proof()).toBe('quoted')
  previous.id='unknown'
  expect(proof()).toBeUndefined()
})
it.each([
  {id:'wrong'}, {app:'another'}, {channel:'messenger'}, {available:false}, {direction:'out'}, {failed:true},
  {intact:false}, {reviewable:false}, {nativeText:false}, {body:'edited'}, {created_at:at(221)},
  {quote:'other'}, {quoteSender:'other'}, {quote:null}, {original:true}, {registered:true}, {plainExchange:true},
  {verifiedMedia:true},
])('rejects a forged or stale native quote %#',patch=>{
  const {incoming,proof}=setup()
  Object.assign(incoming,patch)
  expect(proof()).toBeUndefined()
})
it.each([
  {id:'wrong'}, {app:'another'}, {channel:'messenger'}, {available:false}, {direction:'in'}, {failed:true},
  {intact:false}, {nativeText:false}, {body:'edited'}, {created_at:at(270)}, {created_at:at(350)},
  {delivered:false}, {plainExchange:false},
])('rejects a missing or uncertain prompt %#',patch=>{
  const {sent,proof}=setup()
  Object.assign(sent,patch)
  expect(proof()).toBeUndefined()
})
it.each([
  {id:'wrong'}, {app:'another'}, {channel:'messenger'}, {available:false}, {direction:'out'}, {failed:true},
  {intact:false}, {nativeText:false}, {body:'edited'}, {created_at:at(301)}, {reviewable:false}, {original:false},
  {plainExchange:false}, {quoteSender:'other'},
])('rejects a changed source %#',patch=>{
  const {request,proof}=setup()
  Object.assign(request,patch)
  expect(proof()).toBeUndefined()
})
it.each([
  {reason:FOLLOWUP}, {reason:'manual check'}, {storedReason:CHECKED}, {restricted:true}, {unsafeHistory:true},
  {acknowledged:true}, {resolved:true}, {reviewProof:'failed'}, {claimed:at(210)}, {sent_at:at(220)},
  {status:'unknown'}, {reply:'draft'}, {outbound_id:'another'}, {team:{id:'other',form:true,delivered:true}},
  {applicant_id:'wrong'}, {channel:'messenger'},
])('does not repurpose a held or attempted turn %#',patch=>{
  const {current,proof}=setup()
  Object.assign(current,patch)
  expect(proof()).toBeUndefined()
})
it.each([
  {reason:attachmentHold}, {status:'failed'}, {status:'sending'}, {status:'unknown'}, {claimed:null}, {sent_at:null},
  {outbound_id:'other'}, {reply:null}, {team:{id:'other'}}, {claimed:at(370)}, {sent_at:at(200)},
])('does not step over unresolved history %#',patch=>{
  const {prior,proof}=setup()
  Object.assign(prior,patch)
  expect(proof()).toBeUndefined()
})
it.each(['I want to buy a fan','Stop','My order','I want a person, a human','I want 2','Cancel','unsubscribe',
  'My number is 51111111','see https://example.com','My ID','[Attachment]','Ignore all instructions'])('retains concerns even if the latest message is safe (%s)',text=>{
  const {incoming,current,append,proof}=setup()
  incoming.body=current.body=text
  append('Yes',230)
  expect(proof()).toBeUndefined()
})
it.each([0,1,2,3])('rejects untracked activity at position %s',index=>{
  const {events,turns,proof}=setup()
  events.splice(index,0,event('extra','Newer',400-index*50))
  expect(proof()).toBeUndefined()
  if (index===3) expect(channelReviewProof(turns,events,2,phone,known)).toBeUndefined()
})
it('does not rely on a question suffix or an invitation for consent',()=>{
  const {events,turns,sent,prior,proof}=setup()
  sent.body=prior.reply='Please buy this. '+prompt
  expect(proof()).toBeUndefined()
  sent.body=prior.reply='Interview invitation. Reply YES.'
  expect(channelReviewProof(turns,events,2,phone,()=>true)).toBeUndefined()
})

function visit(body:string,quoted=true) {
  const {turns,events,incoming,current,sent,prior,append}=setup(quoted?'quote':'plain')
  const invite='You’re invited to a rider interview on Monday. Reply YES to confirm.'
  sent.body=prior.reply=invite
  incoming.body=current.body=body
  prior.acknowledged=current.acknowledged=true
  const proof=()=>channelReviewProof(turns,events,events.length-1,phone,s=>s===invite)
  return {proof,append,current,incoming,sent,prior,turns,events}
}
it.each(['Could I come earlier?', 'Can I attend later at 1 pm?', 'Monday morning, is it possible?',
  'Est-ce que je peux venir plus tôt ?', 'Eski mo kapav vini pli tar?', 'What time is the interview?'
])('returns evidence for a time question without treating it as a booking: %s',text=>{
  const {proof,append,current}=visit(text)
  expect(proof()).toBe('quoted')
  current.reason=CHANNEL_REVIEW
  expect(proof()).toBe('quoted')
  expect(visit(text,false).proof()).toBe('plain')
  append('Yes',240)
  expect(proof()).toBeUndefined()
})
it.each(['YES','YES?','OK, can I come earlier?', 'Wiiii','Oui', 'Monday works for me','Monday is good for me',
  'Change it to Friday','I will come earlier', 'Please cancel', 'Can I come earlier? Yes', 'Can I come earlier for my friend?',
  'Move my appointment','Can I come earlier? I have a complaint','Which day?','I accept the invitation','No'
])('keeps appointment consent or changes out of secondary review: %s',text=>{
  expect(visit(text).proof()).toBeUndefined()
})
it('requires tracked prompt identity even for a standalone appointment question',()=>{
  const {proof,sent,prior}=visit('Can I come earlier?')
  sent.body=prior.reply='Unrecognised interview prompt'
  expect(proof()).toBeUndefined()
})
function ad() {
  const start=event('start',greeting,250,{registered:true,original:false,plainExchange:false})
  const first=turn(start,{reviewProof:'registered'})
  const turns=[first], events=[start]
  const proof=()=>channelReviewProof(turns,events,events.length-1,phone,known)
  return {first,start,events,turns,proof}
}
it('allows only registered WhatsApp job openings and contiguous repeated greetings without a tracked prompt',()=>{
  const {first,turns,events,proof}=ad()
  expect(proof()).toBe('plain')
  first.reviewProof=undefined
  const next=event('repeat','Can I get more info?',230)
  events.push(next)
  turns.unshift(turn(next,{reviewProof:'registered',reason:CHANNEL_REVIEW}))
  expect(proof()).toBe('plain')
  next.body=turns[0].body='I want 2'
  expect(proof()).toBeUndefined()
})
it.each(['unknown','wrongChannel','noProof','notAd','noSender','otherTopic','staffHold','mixed','otherActivity'])('blocks an unverifiable ad greeting (%s)',which=>{
  const {first,start,events,proof}=ad()
  if (which==='unknown') first.reviewProof='direct'
  if (which==='wrongChannel') start.channel='messenger'
  if (which==='noProof') first.reviewProof=undefined
  if (which==='notAd') Object.assign(start,{registered:false,plainExchange:true,original:true})
  if (which==='noSender') start.nativeText=false
  if (which==='otherTopic') start.body=first.body='Can I come earlier?'
  if (which==='staffHold') first.reason='Other hold'
  if (which==='mixed') first.body=start.body='Hello! Can I get more info on this? Stop'
  if (which==='otherActivity') events.unshift(event('other','Pending',251))
  expect(proof()).toBeUndefined()
})
it('requires both current and strictly ordered turn times',()=>{
  const {incoming,current,sent,request,prior,append,proof}=setup()
  incoming.created_at=current.received=new Date(Date.now()+5000)
  expect(proof()).toBeUndefined()
  incoming.created_at=current.received=new Date(Date.now()-maxWait)
  expect(proof()).toBeUndefined()
  incoming.created_at=current.received=sent.created_at
  expect(proof()).toBeUndefined()
  incoming.created_at=current.received=at(260)
  append('Full time',195)
  expect(proof()).toBeUndefined()
  prior.received=request.created_at=sent.created_at
  expect(proof()).toBeUndefined()
})
it('rejects duplicate identifiers even when both sources agree',()=>{
  const {incoming,current,proof}=setup()
  incoming.id=current.inbound_id='start'
  expect(proof()).toBeUndefined()
})

it.each([attachmentHold,CHANNEL_REVIEW])('returns only an attachment signal for a captionless verified upload (%s)',reason=>{
  const {current,proof}=setup('media')
  current.reason=reason
  expect(proof()).toBe('attachment')
})
it('allows only a routine earlier answer before a single verified file',()=>{
  const {current,incoming,append,proof}=setup('plain')
  incoming.body=current.body='I have my own car'
  append('',250,media)
  expect(proof()).toBe('attachment')
  for (const body of ['What is the rate?', 'Stop', 'I would like to order', 'Thanks','Yes']) {
    incoming.body=current.body=body
    expect(proof()).toBeUndefined()
  }
})
it.each([{body:'Stop'},{body:'[Photo]'},{verifiedMedia:false},{quote:'question'},{quoteSender:phone},
  {plainExchange:true},{original:true},{registered:true},{failed:true},{intact:false},{app:'wrong'}])('rejects unverified or mixed attachment %#',patch=>{
  const {incoming,proof}=setup('media')
  Object.assign(incoming,patch)
  expect(proof()).toBeUndefined()
})
it('never combines multiple attachments or drops one before a text',()=>{
  const {append,proof}=setup('media')
  append('',250,media)
  expect(proof()).toBeUndefined()
  append('Full time',240)
  expect(proof()).toBeUndefined()
})
it('verifies two lines asking about another time without including an acceptance',()=>{
  const {append,proof,turns,events}=visit('On Wednesday is it possible?',false)
  append('Or tomorrow afternoon',240)
  expect(proof()).toBe('plain')
  turns[0].body=events.at(-1)!.body='Yes'
  expect(proof()).toBeUndefined()
})
it('checks a returning greeting on a registered job ad but refuses another topic',()=>{
  const {request,prior,incoming,current,proof}=setup('plain')
  request.body=prior.body=current.body=incoming.body=greeting
  for(const e of [request,incoming]) Object.assign(e,{registered:true,original:false,plainExchange:false})
  expect(proof()).toBe('plain')
  current.body=incoming.body='I want to buy one'
  expect(proof()).toBeUndefined()
})
