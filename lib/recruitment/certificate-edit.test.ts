import { expect, it, vi } from 'vitest'
import { certificateEditReply, verifiedCertificateEdit } from './certificate-edit'
import { attachmentHold, PRIVATE_REVIEW } from './pending'
import { privateAnswer } from './private-answer'
import { LEGACY_STAFF_FORM } from './staff-form'
import type { Control, RecordRow, Turn } from './store'

vi.mock('server-only',()=>({}))
type Event=Parameters<typeof verifiedCertificateEdit>[1][number]
const corrected='Or need the morality only then?'
const now=Date.now()
const at=(age:number)=>new Date(now-age*1000)
const applicant:RecordRow={id:'example',name:'Example',business:'MBM',contact:'example',channel:'whatsapp',
  stage:'new',slot_id:null,details:'',owner_id:null,owner_name:null,updated_at:at(60)}
const control:Control={settings:{mode:'automatic',intake:'open',collect:true,faq:true,invite:true,
  location:'Example office',rate:75,adIds:[]},revision:1,installed_at:at(6000),mode_since:at(4000),last_scan:at(60)}
function event(id:string,age:number,body:string|null,patch:Partial<Event>={}):Event {
  return {app:'example',channel:'whatsapp',unowned:true,available:true,id,body,direction:'in',
    created_at:at(age),delivered:false,failed:false,intact:true,nativeText:true,reviewable:true,
    original:true,registered:false,plainExchange:true,quote:null,quoteSender:null,verifiedMessengerQuote:false,
    verifiedMedia:false,externalProof:false,originalType:'text',editTarget:null,editedBody:null,...patch}
}
function turn(e:Event,patch:Partial<Turn>={}):Turn {
  return {inbound_id:e.id,received:e.created_at,body:e.body??'[Attachment]',claimed:null,sent_at:null,
    reply:null,outbound_id:null,restricted:false,resolved:false,acknowledged:true,reason:null,status:null,...patch}
}
function sample() {
  const request=event('request',500,'I need time to get my morality certificate')
  const prompt=event('response',376,'I understand you need time to apply for your Certificate of Character. I haven’t booked you for Monday. You can check back here for another interview date when you’re ready.',
    {direction:'out',delivered:true,original:false})
  const receipt=event('receipt',316,'Okay thanks\nOnce i get the receipt of the morality application is it okay??')
  const original=event('original',306,'Or need the morality only thenV')
  const edit=event('edit',300,null,{originalType:'edit',nativeText:false,plainExchange:false,
    reviewable:false,original:false,editTarget:original.id,editedBody:corrected})
  const prior=turn(request,{status:'sent',reply:prompt.body,outbound_id:prompt.id,claimed:at(379),sent_at:at(374)})
  const turns=[turn(edit,{reason:attachmentHold}),turn(original),turn(receipt),prior]
  const events=[request,prompt,receipt,original,edit]
  return {turns,events,proof:()=>verifiedCertificateEdit(turns,events,4)}
}
it.each([attachmentHold,PRIVATE_REVIEW])('verifies the edit and answers only the document question during %s',reason=>{
  const {turns,proof}=sample()
  Object.assign(turns[0],{reason,storedReason:reason})
  expect(certificateEditReply(turns)).toBeNull()
  const correctedAnswer=proof()
  expect(correctedAnswer).toBe(corrected)
  Object.assign(turns[0],{privateProof:'text',correctedAnswer})
  const worker=reason===PRIVATE_REVIEW
  const draft=privateAnswer(applicant,turns,control,[],worker)
  expect(draft?.count).toBe(3)
  expect(privateAnswer({...applicant,owner_id:'owner'},turns,control,[],worker)).toBeNull()
  expect(privateAnswer(applicant,turns,{...control,settings:{...control.settings,faq:false}},[],worker)).toBeNull()
  turns[0].reason=null
  const answer=certificateEditReply(turns)
  expect(draft?.draft).toBe(answer)
  expect(answer).toContain('You can attend the interview and apply for your Certificate of Character (morality) afterwards.')
  expect(answer).toContain('don’t send documents')
  expect(answer).not.toMatch(/book|confirmed|Monday|reply yes/i)
  turns[1].body='Yes'
  expect(certificateEditReply(turns)).toBeNull()
})
it('refuses edited acceptance, mixed or unverified exchanges, staff, and intervening replies',()=>{
  const changes:[number,Partial<Event>][]=[
    [4,{editTarget:'receipt'}],[4,{editTarget:null}],[4,{editedBody:'Yes I will attend'}],
    [4,{channel:'messenger'}],[4,{available:false}],[4,{verifiedMedia:true}],[4,{app:'other'}],
    [4,{unowned:false}],[4,{id:'receipt'}],[4,{created_at:at(306)}],
    [3,{nativeText:false}],[3,{quote:'request'}],[2,{body:'Please stop'}],[1,{failed:true}],
    [1,{delivered:false}],[0,{id:'other'}],
  ]
  for (const [index,patch] of changes) {
    const {events,proof}=sample()
    Object.assign(events[index],patch)
    expect(proof()).toBeUndefined()
  }
  for (const patch of [{status:'sent'},{status:'unknown'},{reason:'hold'},{restricted:true},
    {unsafeHistory:true},{team:{id:'staff'}},{reviewProof:'failed'}]) {
    const {turns,proof}=sample()
    Object.assign(turns[0],patch)
    expect(proof()).toBeUndefined()
  }
  const {events,proof}=sample()
  events.push(event('new',100,'More information'))
  expect(proof()).toBeUndefined()
  const hidden=sample()
  hidden.events.splice(3,0,event('staff',310,'We have replied',{direction:'out'}))
  expect(verifiedCertificateEdit(hidden.turns,hidden.events,5)).toBeUndefined()
})
it('verifies a legacy questionnaire and intervening conversation for another weekday',()=>{
  const {events,turns}=sample()
  const opening=event('opening',1000,'I would like to apply for the rider job')
  const form=event('form',950,LEGACY_STAFF_FORM,{direction:'out',original:false,delivered:true,externalProof:true})
  const details=event('details',800,'Yes I have a car')
  const question=event('question',720,'Do you have a valid driving licence?',{direction:'out',original:false,delivered:true})
  events[1].body=turns[3].reply=events[1].body!.replace('Monday','Tuesday')
  events.unshift(opening,form,details,question)
  turns.push(turn(details,{status:'sent',reply:question.body,outbound_id:question.id,claimed:at(725),sent_at:at(719)}),
    turn(opening,{team:{id:form.id,at:form.created_at,form:true,delivered:true}}))
  const proof=()=>verifiedCertificateEdit(turns,events,events.length-1)
  expect(proof()).toBe(corrected)
  Object.assign(turns[0],{privateProof:'text',correctedAnswer:proof()})
  expect(privateAnswer(applicant,turns,control,[])?.draft).toContain('application receipt')
  form.body='Please hold for the team'
  expect(proof()).toBeUndefined()
  form.body=LEGACY_STAFF_FORM
  form.externalProof=false
  expect(proof()).toBeUndefined()
  form.externalProof=true
  form.delivered=false
  expect(proof()).toBeUndefined()
  form.delivered=true
  question.failed=true
  expect(proof()).toBeUndefined()
  question.failed=false
  events.splice(1,1)
  expect(proof()).toBeUndefined()
})
