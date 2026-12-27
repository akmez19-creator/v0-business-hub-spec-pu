import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { attachmentHold } from './pending'
import { channelHistory, type ReplyEvidence } from './channel-history'
import type { Turn } from './store'

const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const {phoneNumberId}=AUTOPILOT_BUSINESSES.made_by_moris
const app='11111111-1111-4111-a111-111111111111', contact='23050000000'
const greeting='Hello! Can I get more info on this?'
const intro='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'

beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,body text,created_at timestamptz,raw jsonb);
    create table whatsapp_conversations(phone_number_id text,wa_id text,display_phone text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,type text,status text,ad_id text,media_id text,error text,ad_headline text);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
},30000)
let now:number
beforeEach(async()=>{
  now=Math.floor(Date.now()/1000)
  await pg.exec(`truncate recruitment.turns,recruitment.applicants,messenger_messages,whatsapp_messages;
    update recruitment.control set settings=settings||'{"adIds":["101"],"mode":"automatic"}'::jsonb`)
  await pg.query("insert into recruitment.applicants(id,business,channel,contact,name) values($1,'MBM','whatsapp',$2,'Applicant')",[app,contact])
})
afterAll(()=>pg.close())
async function message(id:string,body:string,age:number,direction='in',type='text'){
  const created=new Date((now-age)*1000)
  const ad=id==='open'
  const referral=ad?{referral:{source_id:'101',source_type:'ad'}}:{}
  const merged=type==='unsupported'?{unsupported:{type:'unknown',raw_type:'unknown'},errors:[{code:131060}]}:{}
  const raw=direction==='out'?{_inbox:{contentSource:'send',receiptOnly:false,provisionalTimestamp:true},localSend:true}
    :{type:'text',id,from:contact,timestamp:String(+created/1000),text:{body},
      _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false},...referral,...merged}
  await pg.query('insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,null,null)',
    [phoneNumberId,contact,id,direction,body,created,JSON.stringify(raw),type,direction==='out'?'read':null,ad?'101':null])
  if (direction==='in') await pg.query('insert into recruitment.turns(channel,applicant_id,inbound_id,received,body,reason) values($1,$2,$3,$4,$5,$6)',
    ['whatsapp',app,id,created,body,type==='unsupported'?attachmentHold:null])
}
async function evidence(){
  const turns=(await pg.query('select *,reason as "storedReason",false as acknowledged from recruitment.turns order by received desc,inbound_id desc')).rows as Turn[]
  const result=new Map<string,ReplyEvidence>()
  await channelHistory(db,new Map([[app,turns]]),result)
  return result.get(app)
}
async function partTime(question='Any part time position available please?',reply='Full time only.',opening='unsupported') {
  await message('open',greeting,12100,'in',opening)
  await message('question',question,12080)
  await message('answer',reply,300,'out')
}

it.each(['unsupported','text'])('recognises a delivered historical answer to a part-time question after %s',async opening=>{
  await partTime(undefined,undefined,opening)
  expect(await evidence()).toBe('staffAnswered')
  expect(await evidence()).toBe('staffAnswered')
  expect((await pg.query("select stage,slot_id from recruitment.applicants")).rows).toEqual([{stage:'new',slot_id:null}])
  expect((await pg.query("select status from recruitment.turns")).rows).toEqual([{status:null},{status:null}])
  await message('next','What about Saturdays?',200)
  expect(await evidence()).toBeUndefined()
})
it.each(['Can I cancel my order?', 'Please stop', 'What are the hours?', 'Do u hire part time? How much?',
  'Do u hire part time? Stop', 'Do u hire part time? My order never arrived.'])('keeps all other requests visible %#',async text=>{
  await partTime(text)
  expect(await evidence()).toBeUndefined()
})
it.each(['Noted', 'Will get back to you', 'Only full time. Your order is ready.', 'Yes', 'Only full time?'])(
  'requires the complete historical answer %#',async reply=>{
    await partTime(undefined,reply)
    expect(await evidence()).toBeUndefined()
  })
it.each([
  "update whatsapp_messages set status='sent' where id='answer'",
  "update whatsapp_messages set status='failed' where id='answer'",
  "update whatsapp_messages set raw='{}' where id='answer'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"id\":\"before\"}}' where id='question'",
  "update whatsapp_messages set raw=raw||'{\"reaction\":{}}' where id='open'",
  "update whatsapp_messages set media_id='media' where id='question'",
  "update whatsapp_messages set created_at=(select created_at from whatsapp_messages where id='question') where id='answer'",
  "update whatsapp_messages set body='A different question' where id='question'",
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'::jsonb",
  "update recruitment.applicants set owner_id=id",
  "update recruitment.turns set restricted=true where inbound_id='open'",
  "update recruitment.turns set resolved=true where inbound_id='question'",
  "update recruitment.turns set reason='check' where inbound_id='question'",
  "update recruitment.turns set status='unknown' where inbound_id='question'",
])('requires the original intact exchange with no overrides %#',async sql=>{
  await partTime()
  await pg.exec(sql)
  expect(await evidence()).toBeUndefined()
})

it.each([
  ['Any part time position available please?','Full timers only','unsupported'],
  ['Do u hire part time?', "Currently we're looking for full timers",'text'],
])('recognises the actual full-time replies after proving the source and delivery %#',async (body,reply,type)=>{
  await partTime(body,reply,type)
  expect(await evidence()).toBe('staffAnswered')
})

async function afterIntro(line='Yes\nCurepipe'){
  await message('open',greeting,23000)
  await message('intro',intro,22989,'out')
  await pg.query("update recruitment.turns set status='sent',reply=$1,outbound_id='intro',claimed=received+interval '10 seconds',sent_at=received+interval '12 seconds' where inbound_id='open'",[intro])
  await message('line',line,22970)
  await message('question','Am looking for partime',22956)
  await message('answer','Full time only',300,'out')
}
it('verifies the complete exchanged introduction and town before the historical response',async()=>{
  await afterIntro()
  expect(await evidence()).toBe('staffAnswered')
  await pg.exec("update recruitment.turns set outbound_id='other' where inbound_id='open'")
  expect(await evidence()).toBeUndefined()
})
it.each(['Yes\nCurepipe and can I ask about pay?', 'Yes\nStop', 'Yes\nNo thank you', 'Please cancel my order','Yes'])(
  'does not skip an intervening message %#',async line=>{
    await afterIntro(line)
    expect(await evidence()).toBeUndefined()
})

it('reserves the role answer through the same private claim only once when the introduction crossed the request',async()=>{
  const {continueAI,control,recentTurns}=await import('./store')
  const {reserve,previewRecovery}=await import('./delivery')
  await message('open',greeting,23000)
  await message('question','Details plz',22998)
  await message('intro',intro,22997,'out')
  await pg.query("update recruitment.turns set status='sent',reply=$1,outbound_id='intro',claimed=received+interval '1 second',sent_at=received+interval '4 seconds' where inbound_id='open'",[intro])
  await pg.exec(`update recruitment.control set mode_since=now()-interval '1 day',
    settings=settings||'{"intake":"open","collect":true,"faq":true}'::jsonb`)
  expect((await recentTurns(db,app)).get(app)?.[0].overlap).toBe(true)
  const actor={id:app,role:'admin' as const,name:'Admin'}
  async function queue(){
    return continueAI(db,actor,{type:'continueAI',ids:[app],revision:(await control(db)).revision})
  }
  expect((await queue()).queued).toBe(1)
  expect(await previewRecovery(db,app,'question')).toEqual({text:expect.stringContaining('Riders deliver parcels'),appointment:null})
  await message('another','Can I apply on weekends?',100)
  expect(await previewRecovery(db,app,'question')).toBeNull()
  await pg.exec("delete from whatsapp_messages where id='another'; delete from recruitment.turns where inbound_id='another'")
  expect(await reserve(db,app,{inbound:'question'})).toMatchObject({text:expect.stringContaining('Riders deliver parcels')})
  expect((await queue()).queued).toBe(0)
})

it('shows a delivered staff answer to a different day request without marking a visit confirmed',async()=>{
  const {interviewDocuments}=await import('./invitations')
  const invite='Thanks, we’ve received your application here in the chat. I’ve noted that you’re looking for part-time work.\n\nYou’re invited to a rider interview on Monday, 28 December 2026, 10:00–12:00. Come any time in that window.\nMade By Moris Office, La Marie\n'+interviewDocuments.en+'\nCan you attend? Reply YES to confirm.'
  await message('yes','Yes',22800)
  await message('intro',invite,22798,'out')
  await pg.query("update recruitment.turns set status='sent',reply=$1,outbound_id='intro',claimed=received+interval '1 second',sent_at=received+interval '3 seconds' where inbound_id='yes'",[invite])
  await message('question','Can i come on Tuesday?',21500)
  await message('answer','Yes sure',1500,'out')
  expect(await evidence()).toBe('staffAnswered')
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
  await pg.exec("update whatsapp_messages set status='sent' where id='answer'")
  expect(await evidence()).toBeUndefined()
  await pg.exec("update whatsapp_messages set status='delivered',body='Noted' where id='answer'")
  expect(await evidence()).toBeUndefined()
  await pg.exec("update whatsapp_messages set body='Yes sure' where id='answer'")
  await pg.query("update whatsapp_messages set raw=$1 where id='answer'",[JSON.stringify({id:'answer',type:'text',to:contact,text:{body:'Yes sure'},context:{id:'question',from:contact},_inbox:{contentSource:'webhook'}})])
  expect(await evidence()).toBe('staffAnswered')
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"other\"') where id='answer'")
  expect(await evidence()).toBeUndefined()
})

it('verifies a delivered replacement for the failed message only when both match the complete request',async()=>{
  const reply='Hi! Thanks for sharing your licence details and letting us know you’re in Central Flacq. Would you be using your own car or motorbike for deliveries, and are you looking for full-time or part-time work?'
  await message('open',greeting,23000)
  await message('question','Applicant \n.from c.flacq\nValid driving license..car,moto\nCall if u need  rider. 00000000',22900)
  await message('failed','Thanks for sharing your location in Central Flacq and your licence details. For the delivery contractor role, would you use your own car or motorbike, and are you available full-time?',14500,'out')
  await message('replacement',reply,9000,'out')
  await pg.exec(`update whatsapp_messages set status='failed',raw=jsonb_set(raw,'{_inbox,receipts}',jsonb_build_object('failed',jsonb_build_object('at',created_at))) where id='failed';
    update recruitment.turns set resolved=true where inbound_id='open'`)
  await pg.query("update recruitment.turns set status='sent',reply=$1,outbound_id='replacement',claimed=received+interval '13800 seconds',sent_at=received+interval '13905 seconds' where inbound_id='question'",[reply])
  expect(await evidence()).toBe('staffAnswered')
  await pg.exec("update whatsapp_messages set status='sent' where id='replacement'")
  expect(await evidence()).toBeUndefined()
  await pg.exec("update whatsapp_messages set status='read' where id='replacement'; update recruitment.applicants set owner_id=id")
  expect(await evidence()).toBeUndefined()
  await pg.exec("update recruitment.applicants set owner_id=null; update whatsapp_messages set status='read' where id='failed'")
  expect(await evidence()).toBeUndefined()
})
