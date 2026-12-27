import { describe, expect, it } from 'vitest'
import { outsideActivity, verifiedOutsideReply, type OutsideEvent } from './outside-reply'
import { LEGACY_STAFF_FORM } from './staff-form'
import { formLicencePrompt } from './licence-answer'
import { interviewDocuments } from './invitations'
import type { Turn } from './store'

const ago=(s:number)=>new Date(Date.now()-s*1000)
const question='I am interested in a delivery rider job'
const details='Driving licence: Valid\nOwn vehicle: Yes\nAvailability: Full time'
const invite='Please attend a recruitment interview on Monday at La Marie.'
const receipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'

function sample(reply=invite,channel='whatsapp',form=true) {
  const events:OutsideEvent[]=[question,LEGACY_STAFF_FORM,form?details:question,reply].map((body,i)=>({
    id:'m'+i,app:'a',channel,created_at:ago((4-i)*30),direction:i%2?'out':'in',body,
    available:true,delivered:!!(i%2),externalProof:!!(i%2),nativeText:channel==='whatsapp',
    intact:true,failed:false,plainExchange:true,reviewable:true,original:!(i%2),registered:false,quote:null,
  }))
  const turns:Turn[]=[2,0].map(i=>({
    inbound_id:events[i].id,body:events[i].body!,received:events[i].created_at,restricted:false,resolved:false,
    reason:null,reply:null,status:null,claimed:null,sent_at:null,outbound_id:null,acknowledged:false,
    team:{id:events[i+1].id,at:events[i+1].created_at,form:i===0,delivered:true},
  }))
  if (!form) { events.splice(0,2); turns.pop() }
  const tail=events.length-1
  return {turns,events,answered:()=>verifiedOutsideReply(turns,events,tail),activity:()=>outsideActivity(turns,events,tail)}
}

const intake='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const statement='am interested i have license of car and bus,live at Plaine Magnien'
function splitOpening(body='Details plz') {
  const {turns,events}=sample(intake)
  events.splice(1,1)
  delete turns[1].team
  events[0].body=turns[1].body='Hello! Can I get more info on this?'
  Object.assign(events[0],{registered:true,original:false,plainExchange:false})
  events[1].body=turns[0].body=body
  return {turns,events,answered:()=>verifiedOutsideReply(turns,events,2)}
}

describe('immediate WhatsApp job-ad intake replies',()=>{
  it.each([statement,statement.replace('interested i','interested  i')])('recognises the delivered intake question for a licence statement %#',body=>{
    const {turns,events,answered}=splitOpening(body)
    const original=structuredClone({turns,events})
    expect(answered()).toBe(true)
    expect({turns,events}).toEqual(original)
  })
  it.each(['Details plz',statement])('keeps earlier questions, sales, incomplete evidence and newer activity open %#',body=>{
    for (const earlier of ['Do you pay for fuel?','Can I get more info on this? What are the hours?','Price?','Please cancel my order']) {
      const {turns,events,answered}=splitOpening(body)
      events[0].body=turns[1].body=earlier
      expect(answered()).toBe(false)
    }
    for (const i of [0,1,2]) {
      for (const patch of [{app:'other'},{channel:'messenger'},{available:false},{intact:false},{nativeText:false},
        {quote:'other'},{failed:true},{id:'wrong'},{body:'wrong'},{created_at:ago(20)},
        ...(i===0?[{registered:false},{reviewable:false}]:i===1?[{original:false},{plainExchange:false},{registered:true}]:
          [{externalProof:false},{delivered:false},{body:intake+' Your order is confirmed.'}])]) {
        const {events,answered}=splitOpening(body)
        Object.assign(events[i],patch)
        expect(answered(),i+' '+Object.keys(patch)[0]).toBe(false)
      }
    }
    const {events,turns,answered}=splitOpening(body)
    events.push({...events[1],id:'next',created_at:ago(1)})
    expect(answered()).toBe(false)
    events.pop()
    turns[1].status='unknown'
    expect(answered()).toBe(false)
    turns[1].status=null
    turns[1].team=turns[0].team
    expect(answered()).toBe(false)
    delete turns[1].team
    events.unshift({...events[0],id:'previous',created_at:ago(500)})
    expect(verifiedOutsideReply(turns,events,3)).toBe(false)
  })
  it.each(['Details plz','More details please?','Details plz for the car',statement+' how much',statement+'?',statement+' and I have an order',
    'What is the salary?', 'Details plz. Cancel', 'Phone details please', 'No thanks'])('rejects incomplete matches %#',body=>{
    expect(splitOpening(body).answered()).toBe(false)
  })
})

function trackedOpening(body=statement.replace('interested i','interested  i')) {
  const example=splitOpening(body)
  const {turns,events}=example
  const at=events[2].created_at.getTime()
  events[0].created_at=turns[1].received=new Date(at-57009)
  events[1].created_at=turns[0].received=new Date(at-2009)
  Object.assign(turns[1],{status:'sent',claimed:ago(31),sent_at:ago(29),outbound_id:events[2].id,reply:intake})
  return example
}
describe('registered WhatsApp greeting with a statement just before the tracked send',()=>{
  it('matches the AI send to its actual message ID without changing the transcript or application',()=>{
    const {turns,events,answered}=trackedOpening()
    const before=structuredClone({turns,events})
    expect(answered()).toBe(true)
    expect({turns,events}).toEqual(before)
  })
  it('preserves webhook matching when the licence statement starts on another line',()=>{
    const body=statement.replace('interested i','interested\n\ni')
    const {turns,answered}=trackedOpening(body)
    expect(answered()).toBe(true)
    turns[0].body=statement
    expect(answered()).toBe(false)
    expect(trackedOpening(body+'\nHow much?').answered()).toBe(false)
  })
  it.each(['Details plz','More details please?',statement+'?',statement+' How much?',statement+' Stop',
    statement+' I need my order',statement+' or Curepipe','Yes','Please send my application'])(
    'keeps unresolved questions and ambiguous requests visible · %#',body=>{
      expect(trackedOpening(body).answered()).toBe(false)
    })
  it('requires an intact, signed original exchange, no missing messages and the exact successful claim',()=>{
    for(const patch of [{outbound_id:'other'},{reply:'Details'},{status:'unknown'},{status:'failed'},{sent_at:null},
      {claimed:null},{claimed:ago(28)},{sent_at:ago(31)},{sent_at:ago(-10)},{claimed:ago(90)},{storedReason:'Hold'},
      {acknowledged:true},{unsafeHistory:true},{resolved:true},{restricted:true},{reason:'Hold'}]) {
      const {turns,answered}=trackedOpening()
      Object.assign(turns[1],patch)
      expect(answered(),Object.keys(patch)[0]).toBe(false)
    }
    for(const i of [0,1,2]) {
      for(const patch of [{app:'other'},{channel:'messenger'},{id:'other'},{nativeText:false},{intact:false},
        {body:'other'},{quote:'another'},{failed:true},{created_at:ago(12)},
        ...(i===0?[{registered:false}]:i===1?[{registered:true},{original:false},{plainExchange:false}]:
          [{externalProof:false},{delivered:false}])]) {
        const {events,answered}=trackedOpening()
        Object.assign(events[i],patch)
        expect(answered(),i+' '+Object.keys(patch)[0]).toBe(false)
      }
    }
    const {events,turns,answered}=trackedOpening()
    events[1].created_at=turns[0].received=ago(38)
    expect(answered()).toBe(false)
    events[1].created_at=turns[0].received=ago(32)
    events[0].created_at=turns[1].received=ago(120)
    expect(answered()).toBe(false)
    events[0].created_at=turns[1].received=ago(50)
    events.push({...events[1],id:'later',created_at:ago(2)})
    expect(answered()).toBe(false)
    events.pop()
    events.unshift({...events[0],id:'before',created_at:ago(70)})
    expect(verifiedOutsideReply(turns,events,3)).toBe(false)
  })
})

describe('outside recruitment replies',()=>{
  it.each(['whatsapp','messenger'])('recognises a delivered %s invitation without changing the chat or booking',channel=>{
    const {turns,events,answered,activity}=sample(invite,channel)
    const original=structuredClone({turns,events})
    expect(answered()).toBe(true)
    expect(activity()).toBe('interview')
    expect({turns,events}).toEqual(original)
    expect(sample(invite,channel,false).answered()).toBe(true)
  })
  it.each([
    'You are kindly requested to attend a recruitment interview at our office.\nDate: Monday, 28 December 2026\nTime: 10 am to noon',
    'You’re invited to a rider interview on Monday 28 December 2026, 10:00–12:00. Come any time in that window.\nMade By Moris Office, La Marie\nhttps://maps.app.goo.gl/example\n'+interviewDocuments.en+'\nCan you attend? Reply YES to confirm.',
    'Kindly attend the interview on Tuesday at 10 am.\nThank you!',
    formLicencePrompt,
  ])('accepts a full invitation or specific intake question %#',body=>{
    expect(sample(body).answered()).toBe(true)
  })
  it('requires a registered job source for a generic greeting',()=>{
    const {turns,events,answered}=sample(invite,'whatsapp',false)
    events[0].body=turns[0].body='Hello! Can I get more info on this?'
    expect(answered()).toBe(false)
    Object.assign(events[0],{registered:true,original:false,plainExchange:false})
    expect(answered()).toBe(true)
  })
  it.each(['Thanks!',receipt,'Your interview is on Monday.','Please attend a recruitment interview.',
    'Please attend a recruitment interview on Monday.',invite+'\nYour order has shipped.',invite+'\n'+receipt,
    invite+'\nSorry, the invitation is no longer valid.',invite+'?', 'We will call about an interview on Monday at La Marie.'])
  ('leaves acknowledgments and uncertain responses for verification %#',body=>{
    expect(sample(body).answered()).toBe(false)
  })
  it.each(['I want a refund', 'Please cancel', 'Can I have a different date?', 'Stop','Price?',
    details+'\nMy order is wrong',details+'\nI have a complaint', details+'\nHow much do I earn?', 'Thanks!', 'Yes'])
  ('leaves questions, mixed enquiries and ambiguous applications alone %#',body=>{
    const {turns,events,answered}=sample()
    events[2].body=turns[0].body=body
    expect(answered()).toBe(false)
  })
  it('does not skip a previous mixed enquiry or repeated message ID',()=>{
    const {turns,events,answered}=sample()
    events[0].body=turns[1].body='I want to apply as a rider. Please cancel my order.'
    expect(answered()).toBe(false)
    events[0].body=turns[1].body=question
    events[3].id=turns[0].team!.id=events[1].id
    expect(answered()).toBe(false)
  })
  it('only exposes an anonymous category for diagnostics',()=>{
    expect(sample(receipt).activity()).toBe('receipt')
    expect(sample(formLicencePrompt).activity()).toBe('intake')
    expect(sample('Unrelated text').activity()).toBe('other')
    const {events,turns,activity}=sample()
    events[3].externalProof=false
    expect(activity()).toBe('unverified')
    delete turns[0].team
    expect(activity()).toBeUndefined()
  })
  it('requires a valid actor, intact request, delivery and exact preceding staff form',()=>{
    for (const i of [0,1,2,3]) {
      for (const patch of [{channel:'messenger'},{app:'b'},{available:false},{id:'wrong'},{failed:true},{body:'changed'},
        {intact:false},{quote:'unverified'},{nativeText:false},{plainExchange:false},{created_at:ago(333)},
        ...(!(i%2)?[{reviewable:false},{original:false}]:[{externalProof:false},{delivered:false}])]) {
        const {events,answered}=sample()
        Object.assign(events[i],patch)
        expect(answered(),i+' '+Object.keys(patch)[0]).toBe(false)
      }
    }
  })
  it('requires an unambiguous history with no later activity or earlier holds',()=>{
    for (const i of [0,1]) {
      for (const patch of [{restricted:true},{reason:'Hold'},{resolved:true},{unsafeHistory:true},{status:'sending'},
        {claimed:ago(30)},{reviewProof:'failed'},{team:undefined},{applicant_id:'b'},{channel:'messenger'}]) {
        const {turns,answered}=sample()
        Object.assign(turns[i],patch)
        expect(answered(),i+' '+Object.keys(patch)[0]).toBe(false)
      }
      const {turns,answered}=sample()
      turns[i].team!.delivered=false
      expect(answered()).toBe(false)
    }
    const {turns,events,answered}=sample()
    events.push({...events[3],id:'new',created_at:ago(10)})
    expect(answered()).toBe(false)
    events.pop()
    events[3].created_at=turns[0].team!.at=events[2].created_at
    expect(answered()).toBe(false)
    events[3].created_at=turns[0].team!.at=ago(-60)
    expect(answered()).toBe(false)
  })
})
