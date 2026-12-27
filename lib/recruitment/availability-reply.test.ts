import { expect, it, vi } from 'vitest'
import { availabilityReply } from './availability-reply'
import { intakeConfirmation, intakeFacts } from './intake'
import { licenceAndWork } from './licence-answer'
import { PRIVATE_REVIEW } from './pending'
import { privateAnswer } from './private-answer'
import type { Control, RecordRow, Turn } from './store'

vi.mock('server-only',()=>({}))

const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const hours='Thanks for asking about the delivery job. Shift times haven’t been confirmed. What hours would work for you, and which town or village do you live in?'
const greeting='Hello! Can I get more info on this?'
function turn(body:string,seconds:number,reply?:string):Turn {
  const ago=(n:number)=>new Date(Date.now()-n*1000)
  return {body,received:ago(seconds),inbound_id:'sample'+seconds,claimed:reply?ago(seconds-1):null,
    reason:null,resolved:false,restricted:false,status:reply?'sent':null,reply:reply??null,
    outbound_id:reply?'out'+seconds:null,sent_at:reply?ago(seconds-2):null,acknowledged:false}
}
function home(body:string) {
  return [{...turn(body,90),privateProof:'text' as const},turn(greeting,180,opening)]
}

it.each(['Yes , l  am living in Rose hill .','Yes, I am living in Rose Hill'])('continues from one exact home answer and retains the facts · %s',body=>{
  expect(availabilityReply(home(body),1)).toBe(licenceAndWork)
  const facts=intakeFacts([{role:'team',text:opening},{role:'applicant',text:body}])
  expect(facts).toEqual({vehicle:'own',home:'Rose Hill',licence:null,availability:null})
})
it.each(['Yes I am living in Rose Hill or Curepipe','Yes I am living in Rose Hill and Ebene',
  'Yes I am living in Rose Hill?','Yes l am living in North','Yes I am living in Rose Hill, where is my parcel?',
  'Yes I am living in Rose Hill but have no vehicle','Yes I was living in Rose Hill','Yes I am working in Rose Hill'])('does not use a partial answer · %s',body=>{
  expect(intakeConfirmation(opening,body)).toBeNull()
  expect(availabilityReply(home(body),1)).toBeNull()
})
it('requires the original opening question and text proof',()=>{
  const turns=home('Yes I am living in Rose Hill')
  expect(intakeConfirmation('When is the interview? '+opening,turns[0].body)).toBeNull()
  expect(availabilityReply([{...turns[0],privateProof:undefined},turns[1]],1)).toBeNull()
  expect(availabilityReply([{...turns[0],acknowledged:true},turns[1]],1)).toBeNull()
  expect(availabilityReply([...turns,turn('No vehicle',200)],1)).toBeNull()
})

function splitHours():Turn[] {
  return [{...turn('Everyday',120),privateProof:'text' as const},
    turn('Am available from 5.30 pm to 12.00 am',130),turn('I live in port louis',155),
    turn('What are your shifts?',400,hours),turn(greeting,401)]
}

it('uses all three availability messages without assuming a shift or a booking',()=>{
  const turns=splitHours()
  const draft=availabilityReply(turns,3)
  expect(draft).toMatch(/can’t promise evening shifts\. Do you have your own vehicle\?$/)
  expect(draft).not.toMatch(/town|interview|book|confirm/i)
  for(const [i,body] of [[0,'Everyday except Sunday'],[1,'Am available from 5.30 pm to 12.00 am. Book me'],
      [2,'I live in Port Louis or Vacoas'],[3,'Do you also deliver my parcel?']] as const)
    expect(availabilityReply(turns.map((t,n)=>i===n?{...t,body}:t),3)).toBeNull()
  expect(availabilityReply(turns,2)).toBeNull()
  expect(availabilityReply([...turns,turn('I already have a vehicle',450)],3)).toBeNull()
})

it('uses the same verified split answer at preview and private send time',()=>{
  const now=new Date(), since=new Date(Date.now()-600000)
  const a:RecordRow={id:'example',name:'Applicant',business:'MBM',contact:'example',channel:'whatsapp',
    stage:'new',slot_id:null,details:'',owner_id:null,owner_name:null,updated_at:now}
  const c:Control={revision:1,installed_at:since,mode_since:since,last_scan:now,settings:{
    mode:'automatic',intake:'open',collect:true,faq:true,invite:false,location:'Office',rate:75,adIds:[]}}
  const turns=splitHours()
  const preview=privateAnswer(a,turns,c,[])
  expect(preview?.count).toBe(3)
  expect(preview?.draft).toMatch(/can’t promise evening shifts\. Do you have your own vehicle\?$/)
  turns[0].reason=turns[0].storedReason=PRIVATE_REVIEW
  expect(privateAnswer(a,turns,c,[],true)?.draft).toBe(preview?.draft)
  expect(privateAnswer({...a,owner_id:'staff'},turns,c,[],true)).toBeNull()
  turns[0].privateProof=undefined
  expect(privateAnswer(a,turns,c,[],true)).toBeNull()
})
