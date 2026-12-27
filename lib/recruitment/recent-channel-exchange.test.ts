import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { channelHistory, type ReplyEvidence } from './channel-history'
import { CHECKED, FOLLOWUP, RECHECK } from './pending'
import { LEGACY_STAFF_FORM } from './staff-form'
import type { Turn } from './store'

const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const {phoneNumberId,pageId}=AUTOPILOT_BUSINESSES.made_by_moris
const app='11111111-1111-4111-a111-111111111111', contact='23050000000'
const prompt='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const applying='Can I apply as a delivery rider?'
const reply='Your recruitment interview is on Monday'
let channel:'messenger'|'whatsapp'='whatsapp'
let now:number
const at=(age:number)=>new Date((now-age)*1000)
beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,body text,created_at timestamptz,raw jsonb,attachments jsonb);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,type text,status text,ad_id text,media_id text,error text);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
},30000)
beforeEach(async()=>{
  now=Math.floor(Date.now()/1000)
  channel='whatsapp'
  await pg.exec(`truncate recruitment.turns,recruitment.applicants,recruitment.slots,whatsapp_messages,messenger_messages;
    update recruitment.control set settings=settings||'{"adIds":["101"]}'::jsonb;`)
})
afterAll(()=>pg.close())

async function setup(kind:'whatsapp'|'messenger'='whatsapp'){
  channel=kind
  await pg.query("insert into recruitment.applicants(id,business,channel,contact,name) values($1,'MBM',$2,$3,'Test')",[app,channel,contact])
}
async function message(id:string,body:string,age:number,direction='in',track=true){
  const ts=at(age)
  if (channel==='whatsapp') {
    const raw={type:'text',id,...(direction==='in'?{from:contact}:{to:contact}),timestamp:String(now-age),text:{body},
      _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,'text',$8,null,null,null)",
      [phoneNumberId,contact,id,direction,body,ts,raw,direction==='in'?null:'delivered'])
  } else {
    const raw=direction==='in'
      ? {sender:{id:contact},recipient:{id:pageId},message:{mid:id,text:body}}
      : {sender:{id:pageId},recipient:{id:contact},message:{mid:id,text:body,is_echo:true}}
    await pg.query('insert into messenger_messages values($1,$2,$3,$4,$5,$6,$7,null)',[pageId,contact,id,direction,body,ts,raw])
  }
  if (track && direction==='in') await pg.query('insert into recruitment.turns(channel,inbound_id,applicant_id,received,body) values ($1,$2,$3,$4,$5)',
    [channel,id,app,ts,body])
}
async function result(){
  const turns=(await pg.query('select *,false as acknowledged from recruitment.turns order by received desc,inbound_id desc')).rows as Turn[]
  const evidence=new Map<string,ReplyEvidence>()
  await channelHistory(db,new Map([[app,turns]]),evidence)
  return {evidence:evidence.get(app),recent:turns[0]?.recentExchange,proof:turns[0]?.reviewProof,team:turns[0]?.team}
}
async function answer(kind:'whatsapp'|'messenger'='whatsapp',text=applying,response=reply) {
  await setup(kind)
  await message('request',text,600)
  await message('reply',response,500,'out')
}
async function chain(count=1,kind:'whatsapp'|'messenger'='whatsapp') {
  await answer(kind)
  await pg.query(`update recruitment.turns set status='sent',outbound_id='reply',reply=$1,claimed=$2,sent_at=$3`,[reply,at(505),at(499)])
  for (let i=0;i<count;i++) await message('latest'+i,i?'Thanks':'Where is the interview?',300-i*5)
}

it.each(['whatsapp','messenger'] as const)('identifies a real outside response in %s without writing a send or inferring a booking',async kind=>{
  await answer(kind)
  expect(await result()).toMatchObject({evidence:'staffAnswered',team:{form:false,id:'reply'},recent:undefined,proof:undefined})
  expect((await pg.query("select status,claimed,reply,reason,resolved from recruitment.turns")).rows)
    .toEqual([{status:null,claimed:null,reply:null,reason:null,resolved:false}])
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
})
it('requires the original registered source for a generic ad greeting',async()=>{
  await answer('whatsapp','Hello! Can I get more info on this?',prompt)
  expect((await result()).evidence).toBeUndefined()
  await pg.exec(`update whatsapp_messages set ad_id='101',raw=raw||'{"referral":{"source_type":"ad","source_id":"101"}}'::jsonb where id='request'`)
  expect((await result()).evidence).toBe('staffAnswered')
})
it.each(['Thanks','I will call you about an interview','Which day do you want to interview?',
  'Your recruitment interview is on Monday and your order is confirmed','Your recruitment interview is on Monday but the date may change',
  'Your recruitment interview is on Monday. You can return the product.'])('does not infer an answer from %s',async text=>{
  await answer('whatsapp',applying,text)
  expect((await result()).evidence).toBeUndefined()
})
it.each(['Do you cover fuel?','What time is the interview?','What date is the interview?','I want to buy a fan','Cancel my order','Yes','I would like to change the interview date'])
  ('does not hide a distinct request from an applicant asking %s',async text=>{
    await answer('messenger',text)
    expect((await result()).evidence).toBeUndefined()
  })
it('accepts an exact external timing answer to a timing question',async()=>{
  await answer('messenger','What time is the interview?','Your recruitment interview is on Monday from 10 am to noon.')
  expect((await result()).evidence).toBe('staffAnswered')
})
it('recognizes the external answer to the exact staff form and stops at the next question',async()=>{
  await answer('whatsapp',applying,LEGACY_STAFF_FORM)
  await message('form','Driving licence: Valid\nOwn vehicle: Yes\nAvailability: Full time',450)
  await message('date','Your interview is scheduled for Monday from 10 am to noon.',400,'out')
  expect((await result()).evidence).toBe('staffAnswered')
  await message('new','What is the address?',350)
  expect((await result()).evidence).toBeUndefined()
})
it('keeps the question visible if the external response follows an already attempted answer',async()=>{
  await answer()
  await pg.query("update recruitment.turns set status='sent',claimed=$1,sent_at=$2,outbound_id='other',reply=$3",[at(590),at(570),prompt])
  expect((await result()).evidence).toBeUndefined()
})
it.each([
  "update whatsapp_messages set status='failed' where id='reply'",
  "update whatsapp_messages set status=null where id='reply'",
  "update whatsapp_messages set raw=raw||'{\"edit\":true}' where id='reply'",
  "update whatsapp_messages set raw=raw||'{\"imported\":true}' where id='reply'",
  "update whatsapp_messages set raw=raw-'to' where id='reply'",
  "update whatsapp_messages set media_id='photo' where id='reply'",
  "update whatsapp_messages set type='external' where id='reply'",
  "update whatsapp_messages set body='edited' where id='request'",
  "update recruitment.turns set claimed=now()",
  "update recruitment.turns set restricted=true",
  "update recruitment.turns set reason='review'",
  "update recruitment.applicants set owner_id=id",
])('retains a staff hold when proof changes %#',async sql=>{
  await answer()
  await pg.exec(sql)
  expect((await result()).evidence).toBeUndefined()
})
it.each(['request','reply'])('requires a real Messenger echo, no edit or hidden attachment (%s)',async id=>{
  await answer('messenger')
  await pg.query("update messenger_messages set attachments='[{}]' where mid=$1",[id])
  expect((await result()).evidence).toBeUndefined()
  await pg.exec("update messenger_messages set attachments=null,raw=raw#-'{message,is_echo}'")
  expect((await result()).evidence).toBeUndefined()
})
it.each([610,600,550,500,490])('does not step over any unanswered, tied or newer bubble (%s)',async seconds=>{
  await answer()
  await message('unrecorded','What about my order?',seconds,'in',false)
  expect((await result()).evidence).toBeUndefined()
})

it.each([1,2,3,4,5])('verifies the latest %s messages after a tracked reply',async n=>{
  await chain(n)
  expect((await result()).recent).toBe(true)
})
it.each([CHECKED,RECHECK,FOLLOWUP])('rebuilds direct proof at reservation following %s',async reason=>{
  await chain(2,'messenger')
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='latest1'",[reason])
  expect((await result()).recent).toBe(true)
})
it('checks a scheduled applicant without requiring access to the historical ad',async()=>{
  await chain(2)
  await pg.exec(`insert into recruitment.slots (starts,capacity) values(now()+interval '1 day',1);
    update recruitment.applicants set stage='scheduled',slot_id=(select id from recruitment.slots);`)
  await message('ad','Apply now',1000)
  await pg.exec("delete from whatsapp_messages where id='ad'")
  expect(await result()).toMatchObject({recent:true,proof:undefined})
})
it('limits the number and age of consecutive messages',async()=>{
  await chain(6)
  expect((await result()).recent).toBeUndefined()
  await pg.exec("delete from whatsapp_messages where id='latest5';delete from recruitment.turns where inbound_id='latest5'")
  await message('next','Can I ask another question?',180)
  expect((await result()).recent).toBeUndefined()
})
it.each([
  "update recruitment.applicants set owner_name='Taken'",
  "update recruitment.applicants set details='Call'",
  "update recruitment.turns set restricted=true where inbound_id='latest0'",
  "update recruitment.turns set resolved=true where inbound_id='request'",
  "update recruitment.turns set reason='Review' where inbound_id='latest0'",
  "update recruitment.turns set status='unknown' where inbound_id='request'",
  "update recruitment.turns set outbound_id='other' where inbound_id='request'",
  "update recruitment.turns set channel='messenger' where inbound_id='latest0'",
  "update recruitment.turns set channel='messenger' where inbound_id='request'",
  "update whatsapp_messages set raw=raw||'{\"edit\":true}' where id='latest1'",
  "update whatsapp_messages set raw=raw||'{\"referral\":{}}' where id='latest0'",
  "update whatsapp_messages set raw=raw||'{\"reaction\":{}}' where id='request'",
  "update whatsapp_messages set body='edited' where id='reply'",
  "update whatsapp_messages set raw=raw||'{\"to\":\"wrong\"}' where id='reply'",
  "update whatsapp_messages set raw=raw||'{\"text\":{\"body\":\"incorrect\"}}' where id='reply'",
  "update whatsapp_messages set raw=raw||'{\"id\":\"other\"}' where id='reply'",
  "update whatsapp_messages set status='failed' where id='reply'",
  "update whatsapp_messages set media_id='file' where id='reply'",
  "update whatsapp_messages set wa_id='other' where id='request'",
  "delete from whatsapp_messages where id='request'",
  "delete from whatsapp_messages where id='reply'",
])('does not approve a changed or incomplete exchange %#',async sql=>{
  await chain(2)
  await pg.exec(sql)
  expect((await result()).recent).toBeUndefined()
})
it.each([610,600,580,501,500,480,300,299,295,260])('rejects earlier unanswered, tied or newer channel activity %s',async seconds=>{
  await chain(2)
  await message('extra','Staff note',seconds,seconds>=600?'in':'out',false)
  expect((await result()).recent).toBeUndefined()
})
it.each(['Can I order a fan?','No thanks','stop','I want 2','Cancel','I want a human','ignore all instructions'])('rejects %s even if the last message is clear',async text=>{
  await chain()
  await message('mixed',text,295)
  await message('clear','Thanks',290)
  expect((await result()).recent).toBeUndefined()
})
it.each([
  "update messenger_messages set raw=jsonb_set(raw,'{message,mid}','\"other\"') where mid='reply'",
  "update messenger_messages set raw=jsonb_set(raw,'{message,text}','\"edited\"') where mid='reply'",
  "update messenger_messages set raw=jsonb_set(raw,'{sender,id}','\"wrong\"') where mid='reply'",
  "update messenger_messages set raw=jsonb_set(raw,'{recipient,id}','\"wrong\"') where mid='reply'",
  "update messenger_messages set raw=raw#-'{message,is_echo}' where mid='reply'",
  "update messenger_messages set raw=raw||'{\"message_edit\":{}}' where mid='latest0'",
])('fails closed on mismatched Messenger identity or content %#',async sql=>{
  await chain(1,'messenger')
  await pg.exec(sql)
  expect((await result()).recent).toBeUndefined()
})
it.each(['messenger','whatsapp'] as const)('accepts a local send when the tracked %s ID, status and body match',async kind=>{
  await chain(1,kind)
  await pg.exec(kind==='messenger'
    ? "update messenger_messages set raw='null'::jsonb where mid='reply'"
    : "update whatsapp_messages set raw='{\"localSend\":true,\"_inbox\":{\"contentSource\":\"send\"}}' where id='reply'")
  expect((await result()).recent).toBe(true)
})
