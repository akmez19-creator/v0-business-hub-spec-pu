import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { channelHistory, type ReplyEvidence } from './channel-history'
import { interviewConfirmation } from './invitations'
import { attachmentHold } from './pending'
import type { Turn } from './store'
import { termsAcknowledgement } from './terms'
import { withWorkRegionPrompt } from './work-regions'

const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const {phoneNumberId}=AUTOPILOT_BUSINESSES.made_by_moris
const app='11111111-1111-4111-a111-111111111111', contact='23050000000'
const slot={id:'22222222-2222-4222-8222-222222222222',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',capacity:1,booked:1,paused:true}
const venue='Office', confirmed=interviewConfirmation(slot,venue,'en')
const now=Math.floor(Date.now()/1000)
const at=(age:number)=>new Date((now-age)*1000)
beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,body text,created_at timestamptz,raw jsonb);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,type text,status text,ad_id text,media_id text,error text);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  await pg.query("update recruitment.control set settings=settings||$1::jsonb",[{location:venue,interviewWindows:{[slot.id]:{end:slot.end}}}])
  await pg.query("insert into recruitment.slots(id,starts,capacity,paused) values($1,$2,1,true)",[slot.id,slot.start])
},30000)
afterAll(()=>pg.close())
beforeEach(async()=>{
  await pg.exec('truncate recruitment.turns,recruitment.applicants,whatsapp_messages')
})
async function seed(body='Yes',reply=confirmed,scheduled=true) {
  await pg.query("insert into recruitment.applicants(id,business,channel,contact,name,stage,slot_id) values($1,'MBM','whatsapp',$2,'Example',$3,$4)",
    [app,contact,scheduled?'scheduled':'new',scheduled?slot.id:null])
  for (const [id,text,age] of [['request',body,300],['answer',reply,200],['response',null,100]] as const) {
    const out=id==='answer', reaction=id==='response'
    const type=reaction?'reaction':'text'
    const raw={type,id,...(out?{to:contact}:{from:contact}),timestamp:String(now-age),
      ...(reaction?{reaction:{message_id:'answer',emoji:'👍'}}:{text:{body:text}}),
      _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,$8,$9,null,null,null)",
      [phoneNumberId,contact,id,out?'out':'in',text,at(age),raw,type,out?'delivered':null])
    if (!out) await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason) values ('whatsapp',$1,$2,$3,$4,$5)",
      [id,app,at(age),text??'[Attachment]',reaction?attachmentHold:null])
  }
  await pg.query("update recruitment.turns set status='sent',outbound_id='answer',reply=$1,claimed=$2,sent_at=$3 where inbound_id='request'",[reply,at(205),at(199)])
}
async function result() {
  const turns=(await pg.query('select *,false as acknowledged from recruitment.turns order by received desc')).rows as Turn[]
  const evidence=new Map<string,ReplyEvidence>()
  const histories=new Map([[app,turns]])
  await channelHistory(db,histories,evidence)
  expect(turns[0]).toMatchObject({body:'[Attachment]',reason:attachmentHold,reply:null,resolved:false,status:null})
  expect(turns[0].recentExchange).toBeUndefined()
  return evidence.get(app)
}
it('only displays a direct reaction to an existing exact confirmation as finished',async()=>{
  await seed()
  expect(await result()).toBe('finished')
  await pg.exec("update recruitment.applicants set slot_id=null, stage='new'")
  expect(await result()).toBeUndefined()
})
it('accepts an exact completed terms answer without a prompt',async()=>{
  const q='Who pays for fuel?'
  await seed(q,termsAcknowledgement(q)!,false)
  expect(await result()).toBe('finished')
})
it.each([withWorkRegionPrompt(confirmed),'Can you attend? Reply YES to confirm.',confirmed+' Any questions?'])
('does not close a prompt %s',async reply=>{
  await seed('Yes',reply)
  expect(await result()).toBeUndefined()
})
it.each([
  "update whatsapp_messages set raw=jsonb_set(raw,'{reaction,message_id}','\"other\"') where id='response'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{reaction,emoji}','\"\"') where id='response'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='response'",
  "update whatsapp_messages set body='What time?' where id='response'",
  "update whatsapp_messages set status='failed' where id='answer'",
  "update whatsapp_messages set phone_number_id='other' where id='answer'",
  "update recruitment.applicants set owner_name='Agent'",
  "update recruitment.turns set restricted=true where inbound_id='request'",
  "update recruitment.turns set status='unknown' where inbound_id='request'",
  "update recruitment.turns set reason='Check' where inbound_id='request'",
  "update whatsapp_messages set created_at=(select created_at from whatsapp_messages where id='response') where id='answer'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'extra','in','When?',created_at-interval '10 seconds','{}','text',null,null,null,null from whatsapp_messages where id='response'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'extra','in','When?',created_at+interval '10 seconds','{}','text',null,null,null,null from whatsapp_messages where id='response'",
])('leaves uncertain reactions visible %s',async sql=>{
  await seed()
  await pg.exec(sql)
  expect(await result()).toBeUndefined()
})

async function split() {
  await seed('YES.')
  const ask='Do tell if you need someone to work with- any vacancy'
  const intro='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
  for (const [id,text,age] of [['vacancy',ask,700],['job','Am looking for a job.',680],['reply',intro,665]] as const) {
    const out=id==='reply'
    const raw={type:'text',id,...(out?{to:contact}:{from:contact}),timestamp:String(now-age),text:{body:text},
      _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,'text',$8,null,null,null)",
      [phoneNumberId,contact,id,out?'out':'in',text,at(age),raw,out?'read':null])
    if (!out) await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body) values ('whatsapp',$1,$2,$3,$4)",
      [id,app,at(age),text])
  }
  await pg.query("update recruitment.turns set status='sent',outbound_id='reply',reply=$1,claimed=$2,sent_at=$3 where inbound_id='job'",[intro,at(667),at(664)])
}
it('uses the complete conversation when a vacancy opening was split before a confirmed interview',async()=>{
  await split()
  expect(await result()).toBe('finished')
})
it.each([
  "update whatsapp_messages set status='failed' where id='reply'",
  "update whatsapp_messages set body='How much do you pay?' where id='vacancy'",
  "update recruitment.turns set reason='Check' where inbound_id='vacancy'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{reaction,message_id}','\"reply\"') where id='response'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'extra','in','When?',created_at-interval '10 seconds','{}','text',null,null,null,null from whatsapp_messages where id='job'",
])('keeps a changed split opening or reaction visible · %#',async sql=>{
  await split()
  await pg.exec(sql)
  expect(await result()).toBeUndefined()
})

type Pair=[string,string?,string?]
async function textExchange(pairs:Pair[]) {
  await pg.query("insert into recruitment.applicants(id,business,channel,contact,name,stage) values($1,'MBM','whatsapp',$2,'Example','new')",[app,contact])
  let age=4200
  for (const [i,[body,reply,reason]] of pairs.entries()) {
    const id='text-'+i
    const raw={type:'text',id,from:contact,timestamp:String(now-age),text:{body},
      _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,'in',$4,$5,$6,'text',null,null,null,null)",
      [phoneNumberId,contact,id,body,at(age),raw])
    await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason) values ('whatsapp',$1,$2,$3,$4,$5)",
      [id,app,at(age),body,reason??null])
    if (reply) {
      const out='out-'+i
      await pg.query("insert into whatsapp_messages values($1,$2,$3,'out',$4,$5,$6,'text','read',null,null,null)",
        [phoneNumberId,contact,out,reply,at(age-10),{localSend:true,_inbox:{contentSource:'send'}}])
      await pg.query("update recruitment.turns set status='sent',outbound_id=$1,reply=$2,claimed=$3,sent_at=$4 where inbound_id=$5",
        [out,reply,at(age-9),at(age-11),id])
    }
    age-=30
  }
  const evidence=new Map<string,ReplyEvidence>()
  const turns=(await pg.query('select *,false as acknowledged from recruitment.turns order by received desc')).rows as Turn[]
  await channelHistory(db,new Map([[app,turns]]),evidence)
  expect(turns[0]).toMatchObject({resolved:false,status:null,outbound_id:null,claimed:null})
  return evidence.get(app)
}
const schedule:Pair[]=[
  ['I can deliver on weekends','Thanks for explaining your schedule.'],
  ['Ok thanks'],['My availability changes during the holiday',
    'Thanks for clarifying when you’re available. I understand your hours will change after the holidays. I can’t guarantee specific shifts yet.'],
  ['Yes . Thanks anyway']
]
const availability:Pair[]=[
  ['Hello! Can I get more info on this?','Would you prefer full-time or part-time work?'],
  ['I prefer part-time but can work full days some weeks',
    'Thanks for explaining. I’ve noted that you prefer part-time work and can sometimes do full days. Our recruitment team will need to confirm which shifts are available.',
    'Reply sent. Check the requested terms or details with the applicant in the original conversation.'],
  ['Thank you']
]
const monday:Pair[]=[
  ['Full time','Thank you.\n\nYou’re invited to a rider interview on Tuesday.'],
  ['A bit later please'],['As I am not available in the time frame provided'],
  ['Is Monday morning possible please?','I don’t have an open interview for Monday morning at the moment. Nothing has been booked. You can check here again for new times.'],
  ['Yes please'],['Thanks a lot',undefined,'AI checked this message and could not verify a safe reply.']
]
it.each([schedule,availability,monday].map(x=>({x})))('recognises an exact answer and closing without changing any turn · %#',async({x})=>{
  expect(await textExchange(x)).toBe('finished')
})
it.each([
  [...schedule.slice(0,-1),['Yes, thanks anyway. What about pay?']],
  [...schedule,['Can I apply for a different day?']],
  [...availability,['How many shifts?']],
  [...monday.slice(0,-1),['YES']],
  [...monday.slice(0,3),['Is Friday morning possible please?',monday[3][1]],...monday.slice(4)],
  [['I want to cancel my order'],...schedule],
  [['Can I get help?'],...schedule],
  [['Tell me about the pay'],...schedule],
  [['Stop'],...schedule],
  [['Hi',undefined,'Earlier review'],...schedule],
  [['I would like a rider job'],...schedule.slice(1,2),['I am on holiday','Any preferred times?'],...schedule.slice(-1)]
].map(x=>({x:x as Pair[]})))('does not hide an earlier question or ambiguous answer · %#',async({x})=>{
  expect(await textExchange(x)).toBeUndefined()
})
it.each([
  "update whatsapp_messages set status='failed' where id='out-0'",
  "update whatsapp_messages set status='sent' where id='out-2'",
  "update whatsapp_messages set body='Where?' where id='text-1'",
  "update recruitment.turns set status='unknown' where inbound_id='text-0'",
  "update recruitment.applicants set owner_name='Staff'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='text-1'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'extra','in','When?',created_at-interval '5 seconds','{}','text',null,null,null,null from whatsapp_messages where id='text-3'",
])('does not count incomplete original exchanges as finished · %#',async sql=>{
  await textExchange(schedule)
  await pg.exec(sql)
  const evidence=new Map<string,ReplyEvidence>()
  const turns=(await pg.query('select *,false as acknowledged from recruitment.turns order by received desc')).rows as Turn[]
  await channelHistory(db,new Map([[app,turns]]),evidence)
  expect(evidence.get(app)).toBeUndefined()
})
