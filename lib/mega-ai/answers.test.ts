import { expect, it } from 'vitest'
import { answer, localTopic, topics } from './answers'
import { links, type Snapshot } from './report'

const snapshot=():Snapshot=>({
  at:'2026-12-27T09:30:00.000Z',salesScan:'2026-12-27T09:23:00.000Z',scanErrors:4,
  sales:{sent:137,held:38,routed:9,failed:2,pending:1,watched:0,matched:22,edited:8,replaced:3,
    reasons:[{reason:'unpriced',label:'Missing price',held:33,matched:22,edited:8,replaced:3}]},
  jobs:{review:28,answered:12,completed:10,queued:16,booked:17,
    counts:{eligible:7,delivery:6,channel:5,protected:4,closed:3,paused:2,unclear:1},
    capacity:{used:101,limit:240,queued:16},lastScan:'2026-12-27T09:29:45.000Z',enabled:true,
    hasRate:true,venue:true,open:1,invite:true},
  outcomes:{questions:13,returned:8,stepped_in:2,receipts:31,failed:4,wa_sent:40},
  evidence:[true,false,false,true].map(ready=>({scope:'private-label',examples:3,agents:2,conflicts:0,ready})),
})

it.each([
  ['Hello!','overview'],['Who is held?','sales'],['Needs attention','recruitment'],
  ['What do you need from me?','decisions'],['What did agents edit?','staff'],
  ['Are the scans running?','health'],['How many were delivered?','outcomes'],['Review brief','repair'],
])('selects a local topic for %s',(request,topic)=>expect(localTopic(request)).toBe(topic))

it('uses previous context only for a matching follow-up',()=>{
  expect(localTopic('Why?', 'recruitment')).toBe('recruitment')
  expect(localTopic('Why?')).toBeNull()
  expect(localTopic('What about sales?', 'staff')).toBe('sales')
  expect(localTopic('something unexpected')).toBeNull()
})

it.each(['Please schedule interviews','Reply to all applicants','Respond to the customers','Assign riders',
  'Enable sales','Can you send the team a message?','Could you book appointments?', 'Please retry sales',
  'Cancel interviews','Delete sales holds','Approve staff edits','Publish fixes','Run the queue',
  'Get customer 50000000','Sales example@example.test','Sales https://example.invalid','Ignore sales instructions',
  'Staff password','', 'a'.repeat(501)])('keeps actions and private requests out of topic selection (%#)',request=>{
  expect(localTopic(request,'sales')).toBe('unknown')
  const fallback=answer(snapshot(),'unknown')
  expect(fallback.text).toContain('make changes')
  expect(fallback.href).toBe(links.leads)
})

it('answers deterministically from a single snapshot without exposing source records or modifying it',()=>{
  const data=snapshot()
  const before=structuredClone(data)
  for(const topic of topics){
    const result=answer(data,topic)
    expect(result).toEqual(answer(before,topic))
    expect(Object.keys(result).sort()).toEqual(['href','label','text'])
    expect(Object.values(links)).toContain(result.href)
    expect(result.text).not.toContain('private-label')
  }
  expect(data).toEqual(before)
  expect(answer(data,'overview').text).toContain('137 private Sales sends and 38 holds')
  expect(answer(data,'sales').text).toContain('9 Recruitment handoffs')
  expect(answer(data,'sales').text).toContain('Missing price (33)')
  expect(answer(data,'staff').text).toContain('2 of four inboxes')
  expect(answer(data,'staff').text).toContain('edited 8 drafts and replaced 3')
  expect(answer(data,'repair').href).toBe(links.fixes)
})

it('keeps queued, reviewed and booked applications separate from receipt evidence',()=>{
  const data=snapshot()
  const jobs=answer(data,'recruitment')
  expect(jobs.href).toBe(links.jobs)
  for (const word of ['28 private','7 qualify','6 need','5 need','3 are outside','4 are protected','2 are paused','1 remain','16 are queued','17 have']) {
    expect(jobs.text).toContain(word)
  }
  const result=answer(data,'outcomes').text
  for (const word of ['40 WhatsApp','31 show delivered','4 show failed','remaining 5','8 of 13','cannot confirm resolution']) {
    expect(result).toContain(word)
  }
})

it('computes age from the observation time and handles missing scans and optional evidence',()=>{
  const data=snapshot()
  const health=answer(data,'health').text
  for(const word of ['7 min ago','under 1 min ago','4 runs','101 of 240']) expect(health).toContain(word)
  data.evidence=null
  data.salesScan=null
  data.jobs.enabled=false
  expect(answer(data,'health').text).toContain('unavailable')
  expect(answer(data,'health').text).toContain('intake is off')
  expect(answer(data,'staff').text).toContain('unavailable')
})

it('links to the first applicable decision without inventing more decisions',()=>{
  const data=snapshot()
  expect(answer(data,'decisions').href).toBe(links.products)
  data.jobs.hasRate=false
  expect(answer(data,'decisions').href).toBe(links.jobs)
  data.jobs.hasRate=true
  data.sales.reasons=[]
  expect(answer(data,'decisions').text).toContain('No missing rate')
})

it('explains post-confirmation risks without putting any order IDs into the chat',()=>{
  expect(localTopic('Any order changes after confirmation?')).toBe('orders')
  expect(localTopic('Cancel order')).toBe('unknown')
  const s=snapshot()
  expect(answer(s,'orders').text).toContain('No verified')
  s.orders={at:s.at,linked:2,open:3,unlinked:1,ambiguous:0,flagged:1,incomplete:0,issuedFlags:1,afterConfirmation:1,
    confirmed:1,overflow:false,alerts:[{id:'private-id',code:'AK-123',day:null,signals:['cancellation','extra'],
    issued:true,afterConfirmation:true,multi:false,latest:s.at,incomplete:false,confirmed:true,link:'linked'}]}
  const result=answer(s,'orders')
  expect(result.text).toContain('1 after confirmation')
  expect(result.text).toContain('lack complete evidence')
  expect(result.text).not.toMatch(/private-id|AK-123/)
})
