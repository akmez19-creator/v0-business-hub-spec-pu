import { describe,it,expect } from 'vitest'
import { overlappingEnquiry, overlapAnswer, confirmOverlap, answeredOverlap } from './overlapping-enquiry'
import { PRIVATE_REVIEW,maxWait } from './pending'
import type { Turn,RecordRow,Control } from './store'
import type { OutsideEvent } from './outside-reply'

function setup(age=50000) {
  const time=(ms:number)=>new Date(Date.now()-age+ms)
  const intro='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
  const g={inbound_id:'opening',received:time(0),body:'Hello! Can I get more info on this?',reply:intro,status:'sent',claimed:time(1000),sent_at:time(3078),outbound_id:'intro'}
  const q={inbound_id:'details',received:time(2000),body:'Details plz',reason:null,team:{id:'intro',delivered:true,at:time(3008),form:false}}
  const turns=[q,g] as Turn[]
  const events=[...([g,q].map(t=>({id:t.inbound_id,direction:'in',body:t.body,created_at:t.received}))),
    {id:'intro',direction:'out',body:intro,created_at:q.team.at}].map((e,i)=>({...e,app:'test',channel:'whatsapp',
      intact:true,available:true,nativeText:true,reviewable:true,registered:i===0,adId:i===0?'ad':null,
      original:i===1,plainExchange:i>0,delivered:i===2,deliveryReceipt:i===2,externalProof:i===2})) as OutsideEvent[]
  const a={stage:'new',channel:'whatsapp',contact:'contact'} as RecordRow
  const c={settings:{mode:'automatic',collect:true,faq:true,intake:'open'},mode_since:time(-1)} as Control
  return {events,turns,a,c,time}
}

describe('A question crossing an ad introduction',()=>{
  it('answers only the new question without an invitation or booking, rechecking every original row',async()=>{
    const {events,turns,a,c,time}=setup()
    const t=turns[0]
    t.overlap=overlappingEnquiry(turns,events,2)
    expect(t.overlap).toBe(true)
    const action=overlapAnswer(a,turns,c,false)!
    expect(action.count).toBe(1)
    expect(action.draft).toContain('Riders deliver parcels')
    expect(overlapAnswer({...a,owner_id:'owner'},turns,c,false)).toBeNull()
    expect(overlapAnswer({...a,stage:'scheduled'},turns,c,false)).toBeNull()
    expect(overlapAnswer(a,turns,c,true)).toBeNull()
    t.reason=PRIVATE_REVIEW
    expect(overlapAnswer(a,turns,c,true)).toEqual(action)
    const rows=events.map((m,i)=>({...m,status:i===2?'delivered':null})).reverse()
    const db={query:async()=>({rows})} as unknown as Parameters<typeof confirmOverlap>[0]
    expect(await confirmOverlap(db,'owner','contact',turns)).toBe(true)
    rows.push(rows[2])
    expect(await confirmOverlap(db,'owner','contact',turns)).toBe(false)
    Object.assign(t,{status:'sent',reply:action.draft,claimed:time(6000),sent_at:time(6500),outbound_id:'answer'})
    events.push({...events[2],id:'answer',body:action.draft,created_at:time(6200)})
    expect(answeredOverlap(turns,events,2)).toBe(true)
    expect(overlappingEnquiry(turns,events,2)).toBe(false)
    const continued={...t,received:time(9000),body:'Part time',inbound_id:'later'}
    expect(answeredOverlap([continued,...turns],events,2)).toBe(true)
    events[3].failed=true
    expect(answeredOverlap(turns,events,2)).toBe(false)
  })
  it('rejects unsupported, stale, ambiguous and already answered enquiries',()=>{
    for (const patch of [{deliveryReceipt:false},{failed:true},{externalProof:false},{intact:false},{id:'another'}]) {
      const {events,turns}=setup()
      Object.assign(events[2],patch)
      expect(overlappingEnquiry(turns,events,2)).toBe(false)
    }
    for (const patch of [{resolved:true},{status:'sending'},{acknowledged:true},{restricted:true},{unsafeHistory:true},{body:'Details plz for my order'}]) {
      const {events,turns}=setup()
      Object.assign(turns[0],patch)
      events[1].body=turns[0].body
      expect(overlappingEnquiry(turns,events,2)).toBe(false)
    }
    const {events,turns}=setup(maxWait+5000)
    expect(overlappingEnquiry(turns,events,2)).toBe(false)
  })
})
