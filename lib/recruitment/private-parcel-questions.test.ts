import { expect, it } from 'vitest'
import { PRIVATE_REVIEW } from './pending'
import { privateAnswer } from './private-answer'
import { privateHistory, type PrivateEvent } from './private-history'
import { payAnswer } from './questions'
import type { Control, RecordRow, Turn } from './store'

// Synthetic channel events only. Check the native exchange before allowing
// the draft, both at the first review and on the sender's second pass.
const ago=(s:number)=>new Date(Date.now()-s*1000)
const applicant:RecordRow={id:'example',business:'MBM',name:'Example',contact:'example',channel:'whatsapp',
  stage:'new',slot_id:null,details:'',owner_id:null,owner_name:null,updated_at:ago(60)}
const control:Control={revision:1,installed_at:ago(9000),mode_since:ago(5000),last_scan:ago(10),
  settings:{mode:'automatic',intake:'open',collect:true,faq:true,invite:false,location:'Test office',rate:75,adIds:[]}}
const rateQuestion='What you mean by successful customer delivery pls'
const rateReply='A successful delivery means the customer has received the parcel. '+payAnswer(75,'own','en')
const pickup='Where to take parcels'
const pickupReply='At the interview, we’ll confirm where riders collect parcels. You can apply for full-time or part-time work. If you prefer part-time, which days and times would suit you? We can’t guarantee specific shifts.'

function exchange(source=rateQuestion,prompt=rateReply,bodies=[pickup]) {
  const events:PrivateEvent[]=[],turns:Turn[]=[]
  function add(body:string,age:number,out=false) {
    const id='sample-'+events.length, created_at=ago(age)
    events.push({app:applicant.id,id,body,created_at,direction:out?'out':'in',channel:'whatsapp',
      delivered:out,failed:false,intact:true,nativeText:true,reviewable:true,original:!out,registered:false,
      unowned:true,plainExchange:true,quote:null,quoteSender:null,verifiedMessengerQuote:false,
      verifiedMedia:false,externalProof:false})
    if (out) Object.assign(turns[0],{status:'sent',reply:body,outbound_id:id,claimed:ago(age+1),sent_at:ago(age-1)})
    else turns.unshift({inbound_id:id,body,received:created_at,reason:null,status:null,reply:null,claimed:null,
      sent_at:null,outbound_id:null,acknowledged:false,restricted:false,resolved:false})
  }
  add('I am interested in the rider job',1600)
  add('Thanks for applying for rider recruitment. Do you have your own vehicle?',1400,true)
  if (bodies.length===2) {
    add('Delivery of what stuff, please.',1350)
    add('Quatre Bornes. Holder of Private car driving license.',1300)
  } else add('Yes',1300)
  add(source,1100)
  add(prompt,1000,true)
  bodies.forEach((body,i)=>add(body,300-i*81))
  function check(c=control,a=applicant,worker=false) {
    if (!privateHistory(turns,events,events.length-1,undefined)) return null
    return privateAnswer(a,[{...turns[0],privateProof:'text'},...turns.slice(1)],c,[],worker)
  }
  return {turns,events,check}
}

it('answers a pickup question after the exact rate explanation without guessing an address',()=>{
  const {turns,check}=exchange()
  const before=structuredClone(turns)
  expect(check()).toMatchObject({draft:pickupReply,count:1})
  expect(turns).toEqual(before)
  expect(check(control,applicant,true)).toBeNull()
  turns[0].reason=turns[0].storedReason=PRIVATE_REVIEW
  expect(check(control,applicant,true)).toMatchObject({draft:pickupReply,count:1})
  expect(check()).toBeNull()
})

it('handles the two messages 81 seconds apart after a verified rider rate prompt',()=>{
  const prompt=payAnswer(75,null,'en')+'\n\nDo you have your own vehicle?'
  const {check,events}=exchange('Part time. What is the cost per delivery.',prompt,
    ['Yes my private car.','Is it foodstuff or ordered parcel delivery.'])
  expect(check()).toMatchObject({draft:'Riders deliver parcels to customers. I can’t confirm the contents of individual parcels.',count:2})
  events.at(-1)!.nativeText=false
  expect(check()).toBeNull()
})

it('protects the original enquiry, other customer history and held delivery attempts',()=>{
  for (const text of ['Where is my parcel?',pickup+' and my order?',pickup+' Please call me',pickup+' YES',
    pickup+' Stop',pickup+' 50000000','Where to take 2 parcels','Where to take parcels for my customer?']) {
    expect(exchange(rateQuestion,rateReply,[text]).check()).toBeNull()
  }
  for (const first of ['My customer is waiting',rateQuestion+' I have an order',rateQuestion+' and my parcel?'])
    expect(exchange(first).check()).toBeNull()
  for (const reply of ['Where is your parcel?',rateReply+' Interview tomorrow.',rateReply+' More text.'])
    expect(exchange(rateQuestion,reply).check()).toBeNull()
  const {check,turns,events}=exchange()
  expect(privateAnswer(applicant,turns,control,[])).toBeNull()
  expect(check(control,{...applicant,owner_name:'Staff'})).toBeNull()
  for (const patch of [{faq:false},{collect:false},{mode:'paused' as const},{rate:0},{rate:99}])
    expect(check({...control,settings:{...control.settings,...patch}})).toBeNull()
  events.at(-2)!.failed=true
  expect(check()).toBeNull()
  events.at(-2)!.failed=false
  turns[2].body='I have a customer issue'
  expect(check()).toBeNull()
  turns[2].body='Yes'
  turns[0].status='unknown'
  expect(check()).toBeNull()
})
