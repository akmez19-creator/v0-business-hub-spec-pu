import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AI_AGENT_EMAIL } from '../inbox-ai-agent/contract'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { ingest } from './ingest'
import { contextForReading, reserve, settle } from './delivery'
import { clarifyRider } from './rider-intent'
import { PRIVATE_HELD, PRIVATE_REVIEW } from './pending'
import { jobChecks } from '../mega-ai/case-review'
import { isWorkCorrection } from './work-correction'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))
const pg=new PGlite()
const db={query:(sql:string,args?:unknown[])=>pg.query(sql,args)} as unknown as Client
const owner=AUTOPILOT_BUSINESSES.made_by_moris.phoneNumberId, contact='23050000000'
const key='whatsapp:'+owner+':'+contact
const text='No im asking for the work application'
const actor='11111111-1111-4111-a111-111111111111'
const now=()=>Math.floor(Date.now()/1000)
beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_conversations(page_id text,psid text,customer_name text,last_message_at timestamptz);
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);
    create table inbox_ad_clicks(channel text,page_id text,customer_id text,ad_id text,ad_name text,clicked_at timestamptz);
    create table whatsapp_conversations(phone_number_id text,wa_id text,profile_name text,last_message_at timestamptz,
      display_phone text,last_inbound_at timestamptz,last_snippet text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,type text,status text,ad_id text,ad_headline text,media_id text,error text);
    create table whatsapp_inbox_numbers(phone_number_id text,can_read boolean,can_send boolean);
    create table inbox_thread_stars(thread_key text); create table inbox_thread_marks(thread_key text);
    create table inbox_call_outcomes(thread_key text);
    create table inbox_autopilot_controls(channel text,owner_id text,customer_id text,paused boolean);
    create table profiles(id uuid,email text,approved boolean,role text);
    create table deliveries(status text,contact_1 text,contact_2 text);
    create function normalize_mru_phone(text) returns text language sql as 'select right($1,8)';`)
  for (const file of ['20261007_inbox_reply_audits','20261011_inbox_ai_agent','20261225_recruitment'])
    await pg.exec(readFileSync('scripts/sql/'+file+'.sql','utf8'))
  await pg.exec('alter table inbox_ai_agent_actions add column retry_requested_at timestamptz, add column retry_requested_by uuid;')
  await pg.query("insert into profiles values($1,$2,true,'marketing_agent')",[actor,AI_AGENT_EMAIL])
  await pg.query("insert into whatsapp_inbox_numbers values($1,true,true)",[owner])
},30000)
afterAll(()=>pg.close())
afterEach(async()=>{ await pg.exec('rollback');vi.unstubAllEnvs() })
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  vi.stubEnv('BUILD_AT',new Date().toISOString())
  await pg.exec(`begin; truncate recruitment.turns,recruitment.applicants,recruitment.activity,whatsapp_messages,
    whatsapp_conversations,inbox_ai_agent_actions,inbox_ai_agent_presence,inbox_ai_agent_thread_controls,
    inbox_reply_audits,deliveries,inbox_autopilot_controls,inbox_thread_marks,inbox_thread_stars,inbox_call_outcomes;
    update recruitment.control set installed_at=now()-interval '2 days',mode_since=now()-interval '2 days',
      last_scan=now()-interval '1 minute',settings=settings||'{"mode":"automatic","intake":"open","faq":true,"collect":true}';`)
})
async function native(id:string,body:string,age:number,out=false) {
  const time=now()-age
  const raw=out?{}:{id,type:'text',from:contact,text:{body},timestamp:String(time),
    _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
  await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,to_timestamp($6),$7,'text',$8)",
    [owner,contact,id,out?'out':'in',body,time,raw,out?'delivered':null])
}
async function held(age=3600,body=text) {
  await native('target',body,age)
  await pg.exec(`insert into whatsapp_conversations select phone_number_id,wa_id,'Example',created_at,
    '+23050000001',created_at,body from whatsapp_messages where id='target'`)
  await pg.query(`insert into inbox_ai_agent_actions(created_at,decided_at,business,channel,thread_key,
    inbound_message_id,inbound_at,customer_text,decision,reason,reply_text)
    select created_at+interval '5 seconds',created_at+interval '20 seconds','MBM','whatsapp',$1,
    id,created_at,body,'held','product_unmatched','Which product are you asking about?' from whatsapp_messages where id='target'`,[key])
}
async function prior() {
  await native('greeting','Hello! Can I get more info on this?',3900)
  await native('clarification','Which product are you asking about?',3870,true)
  await pg.query(`with audit as (insert into inbox_reply_audits(created_at,user_id,channel,thread_key,business,customer_text,sent_text,origin)
    select o.created_at,$1,'whatsapp',$2,'MBM',f.body,o.body,'ai' from whatsapp_messages f,whatsapp_messages o
    where f.id='greeting' and o.id='clarification' returning id)
    insert into inbox_ai_agent_actions(created_at,decided_at,business,channel,thread_key,inbound_message_id,
    inbound_at,customer_text,decision,reply_text,audit_id,provider_message_id)
    select f.created_at,o.created_at,'MBM','whatsapp',$2,f.id,f.created_at,f.body,'sent',o.body,audit.id,o.id
    from audit,whatsapp_messages f,whatsapp_messages o where f.id='greeting' and o.id='clarification'`,[actor,key])
}
it.each([3600,300])('queues an old or new verified hold once via the private worker, age %i',async age=>{
  if (age===300) vi.stubEnv('BUILD_AT',new Date(Date.now()-600000).toISOString())
  await held(age)
  const work=await ingest(db)
  expect(work).toEqual([{id:expect.any(String),inbound:'target'}])
  expect((await pg.query('select reason from recruitment.turns')).rows).toEqual([{reason:PRIVATE_REVIEW}])
  const [task]=work
  expect(await contextForReading(db,task.id,task.inbound)).toBeNull()
  const claim=await reserve(db,task.id,task)
  expect(claim?.text).toBe(clarifyRider)
  expect(await jobChecks(db)).toEqual({sent:0,other:1})
  await settle(db,claim!,'new-sent')
  expect(await jobChecks(db)).toEqual({sent:1,other:0})
  expect(await ingest(db)).toEqual([])
  expect(await reserve(db,task.id,task)).toBeNull()
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
  expect((await pg.query('select decision,reason from inbox_ai_agent_actions')).rows).toEqual([{decision:'held',reason:'product_unmatched'}])
})
it('accepts a preceding delivered and audited AI clarification but rechecks the staff identity',async()=>{
  await held()
  await prior()
  const [task]=await ingest(db)
  expect(task).toBeDefined()
  await pg.exec("update inbox_reply_audits set origin='manual'")
  expect(await reserve(db,task.id,task)).toBeNull()
  expect((await pg.query('select reason from recruitment.turns')).rows).toEqual([{reason:PRIVATE_HELD}])
  expect(await ingest(db)).toEqual([])
})
it.each(['Please apply now','No I want to buy one','No im asking for the work application but cancel my order',
  'No im asking for the work application stop','interested I have my own car','looking for a driver'])(
  'does not replay other phrases %s',async body=>{
    expect(isWorkCorrection(body)).toBe(false)
    await held(3600,body)
    expect(await ingest(db)).toEqual([])
  })
it.each([
  "update inbox_ai_agent_actions set decision='pending'",
  "update inbox_ai_agent_actions set retry_requested_at=now()",
  "update inbox_ai_agent_actions set audit_id=92",
  "update inbox_ai_agent_actions set flagged_at=now()",
  "update inbox_ai_agent_actions set delivery_id='sample'",
  "update inbox_ai_agent_actions set provider_message_id='unknown'",
  "update inbox_ai_agent_actions set customer_text='No I am asking about work application'",
  "update inbox_ai_agent_actions set reason='send_unavailable'",
  "update whatsapp_messages set media_id='file'",
  "update whatsapp_messages set raw=raw||'{\"context\":{}}'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}'",
  "update recruitment.control set mode_since=now()",
  "insert into inbox_ai_agent_thread_controls(thread_key) select thread_key from inbox_ai_agent_actions",
  "insert into inbox_ai_agent_presence(thread_key,user_id) select thread_key,'11111111-1111-4111-a111-111111111111' from inbox_ai_agent_actions",
  "insert into deliveries select 'pending',wa_id,null from whatsapp_messages",
])('fails closed when evidence changes before the claim %#',async change=>{
  await held()
  const [task]=await ingest(db)
  await pg.exec(change)
  expect(await reserve(db,task.id,task)).toBeNull()
  expect((await pg.query('select status,claimed,reply from recruitment.turns')).rows).toEqual([{status:null,claimed:null,reply:null}])
})
it.each(['staff','newer','mixed','expired','missing','paused'])('skips unsafe histories before staging, %s',async variant=>{
  await held(variant==='expired'?86000:3600)
  if (variant==='staff') await native('staff','I will get back to you',4000,true)
  if (variant==='newer') await native('reply','Thanks',3000,true)
  if (variant==='mixed') await native('earlier','Please cancel my order',4000)
  if (variant==='missing') await pg.exec('delete from inbox_ai_agent_actions')
  if (variant==='paused') await pg.exec("update recruitment.control set settings=settings||'{\"mode\":\"paused\"}'")
  expect(await ingest(db)).toEqual([])
  expect((await pg.query('select id from recruitment.applicants')).rows).toEqual([])
})

it('keeps new enquiries held by Sales for Recruitment on their normal path',async()=>{
  vi.stubEnv('BUILD_AT',new Date(Date.now()-600000).toISOString())
  await held(300)
  await pg.exec("update inbox_ai_agent_actions set reason='agent_has_it'")
  const [task]=await ingest(db)
  expect(task).toBeDefined()
  expect((await pg.query('select reason from recruitment.turns')).rows).toEqual([{reason:null}])
  expect((await reserve(db,task.id,task))?.text).toContain('own vehicle')
})
it('never starts the held correction workflow outside production or for an existing applicant',async()=>{
  await held()
  vi.stubEnv('VERCEL_ENV','preview')
  expect(await ingest(db)).toEqual([])
  vi.stubEnv('VERCEL_ENV','production')
  await pg.query("insert into recruitment.applicants(business,channel,contact,name) values('MBM','whatsapp',$1,'Existing')",[contact])
  expect(await ingest(db)).toEqual([])
  expect((await pg.query('select id from recruitment.applicants')).rows).toHaveLength(1)
  expect((await pg.query('select inbound_id from recruitment.turns')).rows).toEqual([])
})
it('isolates failed optional Sales evidence from unrelated automatic Recruitment messages',async()=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
  try {
    await held()
    await pg.exec("drop table inbox_call_outcomes")
    await native('ordinary','I want to apply as a delivery rider',30)
    await pg.exec("update whatsapp_messages set wa_id='23050000004' where id='ordinary'")
    await pg.exec("insert into whatsapp_conversations select phone_number_id,wa_id,'Normal',created_at,'+23050000001',created_at,body from whatsapp_messages where id='ordinary'")
    expect(await ingest(db)).toEqual([{id:expect.any(String),inbound:'ordinary'}])
    expect(warn).toHaveBeenCalledOnce()
    expect((await pg.query('select inbound_id from recruitment.turns')).rows).toEqual([{inbound_id:'ordinary'}])
  } finally {warn.mockRestore()}
})
it('does not duplicate an uncertain correction or book from a clarification',async()=>{
  await held()
  const [task]=await ingest(db)
  const claim=await reserve(db,task.id,task)
  expect(claim?.text).toBe(clarifyRider)
  await settle(db,claim!,null)
  expect(await ingest(db)).toEqual([])
  expect(await reserve(db,task.id,task)).toBeNull()
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
})
it('keeps the ordinary follow-up to a verified yes on the same applicant, with no appointment',async()=>{
  await held()
  const [task]=await ingest(db)
  const claim=await reserve(db,task.id,task)
  expect(claim?.text).toBe(clarifyRider)
  await settle(db,claim!,'clarification')
  await pg.exec("update recruitment.turns set claimed=now()-interval '90 seconds',sent_at=now()-interval '80 seconds'")
  await native('clarification',clarifyRider,85,true)
  await native('response','Yes',45)
  await pg.exec("update whatsapp_conversations set last_message_at=now()-interval '45 seconds',last_inbound_at=now()-interval '45 seconds',last_snippet='Yes'")
  const work=await ingest(db)
  expect(work).toEqual([{id:task.id,inbound:'response'}])
  const step=await reserve(db,task.id,work[0])
  expect(step?.text).toMatch(/own vehicle.*town or village/)
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
})
it('keeps the shared limit and rechecks the hold on a subsequent pass',async()=>{
  await held()
  const [task]=await ingest(db)
  await pg.exec(`with other as (insert into recruitment.applicants(channel,business,name) values('manual','MBM','Example') returning id)
    insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,claimed)
    select 'manual',i::text,id,now(),'Other',now() from other,generate_series(1,240) i`)
  expect(await reserve(db,task.id,task)).toBeNull()
  expect(await ingest(db)).toEqual([])
  await pg.exec("delete from recruitment.turns where channel='manual'")
  expect(await ingest(db)).toEqual([task])
  await pg.exec("update inbox_ai_agent_actions set reason='send_unavailable'")
  expect(await reserve(db,task.id,task)).toBeNull()
})
