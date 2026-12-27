import { expect, it, vi } from 'vitest'
import type { Slot } from './contract'
import { acceptedWindow, invitation, offeredInterview } from './invitations'
import { CHECKED, PRIVATE_REVIEW } from './pending'
import { privateAnswer } from './private-answer'
import { privateHistory, type PrivateEvent } from './private-history'
import type { Control, RecordRow, Turn } from './store'

vi.mock('server-only',()=>({}))
const ago=(seconds:number)=>new Date(Date.now()-1000*seconds)
const a:RecordRow={id:'sample',contact:'test',channel:'whatsapp',business:'MBM',stage:'new',slot_id:null,
  name:'Test',owner_id:null,owner_name:null,details:'',updated_at:ago(1)}
const c:Control={revision:1,installed_at:ago(9000),mode_since:ago(8000),last_scan:ago(60),
  settings:{mode:'automatic',intake:'open',collect:true,faq:true,invite:false,rate:75,location:'Test office',adIds:[]}}
const monday:Slot={id:'a',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',capacity:1,booked:1,autoInvite:true,paused:true}
const tuesday={...monday,id:'b',paused:false,start:'2099-12-29T06:00:00Z',end:'2099-12-29T08:00:00Z'}
const later={...tuesday,id:'c',start:'2099-12-29T10:00:00Z',end:'2099-12-29T12:00:00Z'}
const offer='Thanks for applying.\n\n'+invitation(tuesday,c.settings.location,'en')
const diary=[monday,tuesday]
function line(seconds:number,body:string,reply?:string):Turn {
  return {inbound_id:'test-'+seconds,body,received:ago(seconds),reason:null,status:reply?'sent':null,
    sent_at:reply?ago(seconds-4):null,claimed:reply?ago(seconds-2):null,outbound_id:reply?'out-'+seconds:null,
    reply:reply??null,restricted:false,resolved:false,acknowledged:false}
}
function delay() {
  const turns=[line(100,'Is Monday morning possible please?'),line(4400,'As I am not available in the time frame provided'),
    line(4600,'A bit later please'),line(4900,'Part time',offer)]
  turns[0].reason=turns[0].storedReason=CHECKED
  const events:PrivateEvent[]=turns.slice().reverse().flatMap(t=>{
    const incoming={app:'sample',channel:'whatsapp',unowned:true,id:t.inbound_id,direction:'in',body:t.body,
      created_at:t.received,delivered:false,failed:false,intact:true,nativeText:true,reviewable:true,original:true,
      registered:false,plainExchange:true,quote:null,quoteSender:null,verifiedMessengerQuote:false,verifiedMedia:false,externalProof:false}
    return t.reply?[incoming,{...incoming,id:t.outbound_id!,body:t.reply,direction:'out',delivered:true,original:false,
      created_at:new Date(+t.sent_at!-1000)}]:[incoming]
  })
  const proof=()=>privateHistory(turns,events,events.length-1,undefined)
  return {turns,events,proof}
}
it('answers all three verified messages after a delayed question without reopening Monday',()=>{
  const {turns,events,proof}=delay()
  expect(proof()).toBe(true)
  turns[0].privateProof='text'
  const draft=privateAnswer(a,turns,c,diary)?.draft
  expect(draft).toMatch(/don’t have an open interview for Monday morning/)
  expect(draft).not.toMatch(/Reply YES|Tuesday/)
  turns[0].reason=turns[0].storedReason=PRIVATE_REVIEW
  expect(proof()).toBe(true)
  expect(privateAnswer(a,turns,c,diary,true)?.draft).toBe(draft)
  const alternative=privateAnswer(a,turns,c,[...diary,later],true)!.draft
  expect(offeredInterview(alternative,[later],c.settings.location)?.slot.id).toBe(later.id)
  expect(acceptedWindow(turns[0].body,offer,diary,c.settings.location)).toBeNull()
  const open=[{...monday,paused:false},tuesday,later]
  expect(offeredInterview(privateAnswer(a,turns,c,open,true)!.draft,open,c.settings.location)?.slot.id).toBe(monday.id)
  events[2].intact=false
  expect(proof()).toBe(false)
})
it.each(['Yes','Stop','Is Monday morning possible please? Also a refund','What are the working hours?', 'Can I confirm?'])('keeps the normal history limit for %s',body=>{
  const {turns,events,proof}=delay()
  turns[0].body=events.at(-1)!.body=body
  expect(proof()).toBe(false)
})
it('rejects unverified or changed invitations, ownership and stale bursts',()=>{
  const {turns,events,proof}=delay()
  expect(privateAnswer(a,turns,c,diary)).toBeNull()
  turns[0].privateProof='text'
  expect(privateAnswer({...a,owner_id:'human'},turns,c,diary)).toBeNull()
  expect(privateAnswer(a,turns,{...c,settings:{...c.settings,location:'Elsewhere'}},diary)).toBeNull()
  expect(privateAnswer(a,turns,c,[])).toBeNull()
  turns[3].received=events[0].created_at=ago(7700)
  turns[3].claimed=ago(7620)
  turns[3].sent_at=ago(7610)
  events[1].created_at=ago(7611)
  turns[2].received=events[2].created_at=ago(7500)
  expect(proof()).toBe(false)
})

const weekend='Thanks for letting us know you’re free after 6 pm and on weekends. I can’t promise evening shifts. For part-time deliveries, which days suit you, Saturday, Sunday or both? Would you prefer 8 am to noon or the afternoon?'
function preferences(body='Saturday Sunday both morning 8am') {
  const history=[line(100,body),line(2700,'Ok so part time after 18 pm \nAnd weekend free',weekend),
    line(2800,'What are your hours?','I don’t have confirmed working hours for full-time or part-time riders yet. Which days and times would suit you?'),
    line(3000,'I have my own car. I live in Rose Belle. I have a valid driving licence.','Thanks for the details. Are you looking for full-time or part-time work?')]
  history[0].privateProof='text'
  history[0].reviewProof='registered'
  history[0].reason=history[0].storedReason=CHECKED
  return history
}
it('separates a complete weekend preference from consent and verified work details',()=>{
  const turns=preferences()
  const draft=privateAnswer(a,turns,c,diary)?.draft
  expect(draft).toContain('can’t guarantee specific shifts')
  expect(offeredInterview(draft!,diary,c.settings.location)?.slot.id).toBe(tuesday.id)
  expect(acceptedWindow(turns[0].body,draft!,diary,c.settings.location)).toBeNull()
  expect(privateAnswer(a,turns,c,[monday])?.draft).toContain('continue your rider application')
  turns[0].reviewProof=undefined
  expect(privateAnswer(a,turns,c,diary)?.draft).toContain('continue your rider application')
  turns[0].reviewProof='direct'
  turns.pop()
  expect(privateAnswer(a,turns,c,diary)?.draft).toContain('continue your rider application')
})
it.each(['Saturday Sunday both morning 8am?', 'Both mornings 8pm', 'Yes', 'Saturday Sunday both morning 8am and pay?'])('never treats %s as the requested preference',body=>{
  expect(privateAnswer(a,preferences(body),c,diary)?.draft??'').not.toMatch(/Reply YES|preferred days/)
})

const wednesday={...tuesday,id:'w',start:'2099-12-30T06:00:00Z',end:'2099-12-30T08:00:00Z'}
function dayReply(body:string) {
  const h=[line(120,body),line(430,'Part time',offer)]
  h[0].privateProof='text'
  h[0].reason=h[0].storedReason=CHECKED
  return h
}
it.each(['No wenesday','No, Wednesday','No Wednesday?'])('asks for clarification without extending or confirming the invitation · %s',body=>{
  const h=dayReply(body)
  const closed=privateAnswer(a,h,c,diary)!.draft
  expect(closed).toContain('prefer Wednesday, or that you can’t attend then?')
  expect(closed).toContain('don’t have an open interview for Wednesday')
  expect(closed).not.toMatch(/Reply YES|confirmed|invited|10:00/)
  expect(acceptedWindow(body,offer,diary,c.settings.location)).toBeNull()
  h[0].reason=h[0].storedReason=PRIVATE_REVIEW
  const open=[...diary,wednesday]
  const current=privateAnswer(a,h,c,open,true)!.draft
  expect(current).toMatch(/Wednesday.*30 December 2099.*10:00–12:00.*Nothing has been booked/)
  expect(acceptedWindow('YES',current,open,c.settings.location)).toBeNull()
  expect(privateAnswer(a,h,c,[...diary,{...wednesday,paused:true}],true)?.draft).toBe(closed)
  expect(privateAnswer(a,h,c,[],true)).toBeNull()
})
it('uses the live day and period only for an explicit alternative request',()=>{
  const h=dayReply('Could I come on Tuesday afternoon?')
  expect(privateAnswer(a,h,c,diary)?.draft).toContain('don’t have an open interview for Tuesday afternoon')
  const slots=[...diary,later]
  const draft=privateAnswer(a,h,c,slots)!.draft
  expect(offeredInterview(draft,slots,c.settings.location)?.slot.id).toBe(later.id)
  expect(acceptedWindow(h[0].body,offer,slots,c.settings.location)).toBeNull()
  expect(acceptedWindow('YES',draft,slots,c.settings.location)?.slot.id).toBe(later.id)
  expect(privateAnswer(a,dayReply('Can I come on Wenesday?'),c,diary)?.draft).toContain('don’t have an open interview for Wednesday')
})
it('keeps short day replies behind the original invitation and latest channel checks',()=>{
  const h=dayReply('No wenesday')
  expect(privateAnswer({...a,owner_id:'staff'},h,c,diary)).toBeNull()
  expect(privateAnswer({...a,stage:'scheduled',slot_id:tuesday.id},h,c,diary)).toBeNull()
  expect(privateAnswer(a,h,{...c,settings:{...c.settings,faq:false}},diary)).toBeNull()
  expect(privateAnswer(a,h,{...c,settings:{...c.settings,location:'Different office'}},diary)).toBeNull()
  h[0].privateProof=undefined
  expect(privateAnswer(a,h,c,diary)).toBeNull()
  h[0].privateProof='text'
  h[1].status='unknown'
  expect(privateAnswer(a,h,c,diary)).toBeNull()
  const split=delay()
  split.turns[0].body=split.events.at(-1)!.body='No wenesday'
  expect(split.proof()).toBe(false)
})
it.each(['No Wednesday and refund', 'No Wednesday, stop','No Wednesday or Friday','No Wednesday after 4 pm','No Wednesday, I confirm','No Wednesday\nYes'])('does not interpret a mixed or conditional day reply · %#',body=>{
  expect(privateAnswer(a,dayReply(body),c,diary)).toBeNull()
})
