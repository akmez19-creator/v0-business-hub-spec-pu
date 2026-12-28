import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { ingest, recordMissing } from './ingest'
import { contextForReading, previewRecovery, reserve, settle } from './delivery'
import { clarifyRider } from './rider-intent'
import { CHECKED, LIVE_HELD, LIVE_OPENING, PRIVATE_REVIEW, WAITING, pendingReplies } from './pending'
import { liveCandidate } from './live-opening'
import { jobReply } from './sales-guard'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))
const pg=new PGlite()
const db={query:(sql:string,args?:unknown[])=>pg.query(sql,args)} as unknown as Client
const phone=AUTOPILOT_BUSINESSES.made_by_moris.phoneNumberId
const page=AUTOPILOT_BUSINESSES.destockage.pageId
const contact='23050000000'
const key='whatsapp:'+phone+':'+contact
const text='I want to be a courier!'
const time=()=>Math.floor(Date.now()/1000)-20
const activation="insert into mbm_mega_wording.approvals(area,phrase,activated_at) values('rider','i want to be a courier',now()-interval '2 minutes')"
const revoke='update mbm_mega_wording.approvals set revoked_at=clock_timestamp()'

beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_conversations(page_id text,psid text,customer_name text,last_message_at timestamptz,
      last_from_customer boolean,done_at timestamptz,ad_id text,product_id text,product text);
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);
    create table messenger_ad_refs(page_id text,sender_id text);
    create table inbox_ad_clicks(channel text,page_id text,customer_id text,ad_id text,ad_name text,clicked_at timestamptz,phone_number_id text);
    create table whatsapp_conversations(phone_number_id text,wa_id text,profile_name text,last_message_at timestamptz,
      display_phone text,last_inbound_at timestamptz,last_snippet text,first_ad_id text,latest_ad_id text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,type text,status text,ad_id text,ad_headline text,media_id text,error text);
    create table whatsapp_inbox_numbers(phone_number_id text,can_read boolean,can_send boolean);
    create table inbox_thread_stars(thread_key text); create table inbox_thread_marks(thread_key text);
    create table inbox_call_outcomes(thread_key text);
    create table inbox_autopilot_controls(channel text,owner_id text,customer_id text,paused boolean);
    create table profiles(id uuid,email text,approved boolean,role text);
    create table deliveries(status text,contact_1 text,contact_2 text);
    create function normalize_mru_phone(text) returns text language sql as 'select right($1,8)';
    create schema mbm_mega_wording;
    create table mbm_mega_wording.approvals(id uuid primary key default gen_random_uuid(),area text,phrase text,
      activated_at timestamptz, revoked_at timestamptz,include_held boolean not null default false,rule_version int default 1);
    create table mbm_mega_wording.turn_rules(channel text,inbound_id text,applicant_id uuid,approval_id uuid,primary key(channel,inbound_id));`)
  for (const file of ['20261007_inbox_reply_audits','20261011_inbox_ai_agent','20261225_recruitment'])
    await pg.exec(readFileSync('scripts/sql/'+file+'.sql','utf8'))
  await pg.query('insert into whatsapp_inbox_numbers values($1,true,true)',[phone])
},30000)
afterAll(()=>pg.close())
afterEach(async()=>{await pg.exec('rollback');vi.unstubAllEnvs()})
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  vi.stubEnv('BUILD_AT',new Date(Date.now()-3600_000).toISOString())
  await pg.exec(`begin;
    update recruitment.control set installed_at=now()-interval '2 days',mode_since=now()-interval '2 days',
      last_scan=now()-interval '1 minute',settings=settings||'{"mode":"automatic","intake":"open","faq":true,"collect":true}';`)
  await pg.exec(activation)
})

async function native(channel='whatsapp',body=text) {
  const timestamp=time()
  if (channel==='whatsapp') {
    const raw={id:'target',type:'text',from:contact,text:{body},timestamp:String(timestamp),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,'target','in',$3,to_timestamp($4),$5,'text')",
      [phone,contact,body,timestamp,raw])
    await pg.exec(`insert into whatsapp_conversations select phone_number_id,wa_id,'Example',created_at,
      '+23050000001',created_at,body from whatsapp_messages`)
  } else {
    const raw={sender:{id:contact},recipient:{id:page},timestamp:timestamp*1000,message:{mid:'target',text:body}}
    await pg.query("insert into messenger_messages values($1,$2,'target','in',$3,to_timestamp($4),$5)",
      [page,contact,body,timestamp,raw])
    await pg.exec("insert into messenger_conversations select page_id,psid,'Example',created_at,true from messenger_messages")
  }
}
const sales=(channel='whatsapp',body=text)=>jobReply({db,channel,text:body,inboundId:'target'})
const turn=async()=>(await pg.query('select status,reason,reply from recruitment.turns')).rows
it.each(['whatsapp','messenger'])('protects the exact opening from Sales, sends only one clarification and cannot book on %s',async channel=>{
  await native(channel)
  expect(liveCandidate(text)).toBe(true)
  expect(await sales(channel)).toBe(true)
  const [job]=await ingest(db)
  expect(job).toBeDefined()
  expect(await turn()).toEqual([{status:null,reason:LIVE_OPENING,reply:null}])
  expect(await contextForReading(db,job.id,job.inbound)).toBeNull()
  expect(await previewRecovery(db,job.id,job.inbound)).toEqual({text:clarifyRider,appointment:null})
  const claim=await reserve(db,job.id,job)
  expect(claim?.text).toBe(clarifyRider)
  expect(await reserve(db,job.id,job)).toBeNull()
  await settle(db,claim!,null)
  expect(await reserve(db,job.id,job)).toBeNull()
  expect(await ingest(db)).toEqual([])
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
})
it.each([revoke, "update mbm_mega_wording.approvals set activated_at=now()",
  "update mbm_mega_wording.approvals set phrase='how do i become a courier'",
  "update mbm_mega_wording.approvals set rule_version=0",
  "drop schema mbm_mega_wording cascade",
  "update whatsapp_messages set raw=raw||'{\"context\":{}}'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}'",
  "update whatsapp_messages set media_id='attachment'",
  "update whatsapp_messages set ad_id='product'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'previous','in','Earlier',now()-interval '8 days','{}','text' from whatsapp_messages",
  "insert into deliveries values('pending','23050000000',null)",
])('does not redirect a sale or stage an unverified opening after %s',async sql=>{
  await native()
  await pg.exec(sql)
  expect(await sales()).toBe(false)
  expect(await ingest(db)).toEqual([])
  expect(await turn()).toEqual([])
})
it.each([
  'I want to be a courier and buy a fan','I want to be a courier, cancel my order',
  'I do not want to be a courier','I want to be a courier\nStop','How do I become a courier?',
  'No im asking for the work application','I would like to join your delivery team','I need a driver',
])('does not broaden a rule or replace existing handlers for %s',async body=>{
  await native('whatsapp',body)
  await ingest(db)
  expect((await pg.query('select * from mbm_mega_wording.turn_rules')).rows).toEqual([])
})
it('does not adopt a prior message after activation or while repairing history',async()=>{
  await native()
  await recordMissing(db,new Date(Date.now()-3600000),new Set(['whatsapp:target']))
  expect(await turn()).toEqual([])
  vi.stubEnv('BUILD_AT',new Date().toISOString())
  expect(await ingest(db)).toEqual([])
  expect(await sales()).toBe(false)
})
it.each([revoke, revoke+';'+activation,"drop schema mbm_mega_wording cascade",
  'delete from mbm_mega_wording.turn_rules',
  'update recruitment.control set mode_since=clock_timestamp()',
  "update recruitment.control set settings=settings||'{\"faq\":false}'",
  "update recruitment.applicants set details='staff took over'",
  "update recruitment.turns set reply='A different reply'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'second','out','Already answered',now(),'{}','text','sent' from whatsapp_messages",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}'",
  "update whatsapp_inbox_numbers set can_send=false",
  "insert into deliveries values('pending','23050000000',null)",
  "insert into inbox_thread_stars values('"+key+"')",
  "insert into inbox_ai_agent_thread_controls(thread_key) values('"+key+"')"
])('rechecks the rule binding, native messages and ownership before claiming after %s',async sql=>{
  await native()
  const [job]=await ingest(db)
  expect(job).toBeDefined()
  await pg.exec(sql)
  expect(await previewRecovery(db,job.id,job.inbound)).toBeNull()
  expect(await reserve(db,job.id,job)).toBeNull()
  expect(await pendingReplies(db)).toEqual([])
  expect(await turn()).toEqual([{status:null,reason:LIVE_HELD,reply:null}])
  expect(await reserve(db,job.id,job)).toBeNull()
})
it('rolls back a failed binding without losing an unrelated normal application',async()=>{
  await native()
  await native('messenger','I want to apply as a driver')
  await pg.exec('drop table mbm_mega_wording.turn_rules')
  const jobs=await ingest(db)
  expect(jobs).toHaveLength(1)
  expect((await pg.query('select channel from recruitment.applicants')).rows).toEqual([{channel:'messenger'}])
})
it('retains the exact marker at capacity and never releases an old opening after undo',async()=>{
  await native()
  const [job]=await ingest(db)
  await pg.exec(`with a as (insert into recruitment.applicants(channel,business,name) values('manual','MBM','Example') returning id)
    insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,claimed)
    select 'manual',i::text,id,now(),'Example',now() from a,generate_series(1,240) i`)
  expect(await reserve(db,job.id,job)).toBeNull()
  expect(await pendingReplies(db)).toEqual([])
  await pg.exec("delete from recruitment.turns where channel='manual'")
  expect(await pendingReplies(db)).toEqual([job])
  await pg.exec(revoke+';'+activation)
  expect(await reserve(db,job.id,job)).toBeNull()
  expect(await pendingReplies(db)).toEqual([])
})

it.each([null,WAITING,PRIVATE_REVIEW])('retains the binding even if another queue replaced the marker with %s',async marker=>{
  await native()
  const [job]=await ingest(db)
  expect(job).toBeDefined()
  await pg.exec(revoke)
  await pg.query('update recruitment.turns set reason=$1',[marker])
  expect(await contextForReading(db,job.id,job.inbound)).toBeNull()
  expect(await previewRecovery(db,job.id,job.inbound)).toBeNull()
  expect(await reserve(db,job.id,job)).toBeNull()
  expect(await turn()).toMatchObject([{status:null}])
})

it('accepts the exact Sales handoff and stops on a pending sales attempt',async()=>{
  await native()
  await pg.query(`insert into inbox_ai_agent_actions(channel,business,thread_key,inbound_at,inbound_message_id,customer_text)
    select 'whatsapp','MBM',$1,created_at,id,body from whatsapp_messages`,[key])
  expect(await sales()).toBe(true)
  expect(await ingest(db)).toEqual([])
  await pg.exec("update inbox_ai_agent_actions set decision='held',reason='agent_has_it',reason_detail='Recruitment enquiry. Check it.'")
  const [job]=await ingest(db)
  expect(job).toBeDefined()
  expect(await previewRecovery(db,job.id,job.inbound)).toMatchObject({text:clarifyRider,appointment:null})
  await pg.exec("update inbox_ai_agent_actions set decision='pending'")
  expect(await reserve(db,job.id,job)).toBeNull()
})

const optIn="update mbm_mega_wording.approvals set activated_at=now()-interval '1 second',include_held=true"
async function existingHold(channel='whatsapp') {
  vi.stubEnv('BUILD_AT',new Date().toISOString())
  await native(channel)
  const business=channel==='whatsapp'?'MBM':'DBM'
  const {rows}=await pg.query<{id:string}>("insert into recruitment.applicants(channel,business,contact,name) values($1,$2,$3,'Example') returning id",
    [channel,business,contact])
  const id=rows[0].id
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,body,received,reason)
    select $1,'target',$2,body,created_at,$3 from ${channel==='whatsapp'?'whatsapp_messages':'messenger_messages'}`,[channel,id,CHECKED])
  await pg.exec("update mbm_mega_wording.approvals set activated_at=now()-interval '1 second'")
  return {id,inbound:'target'}
}
it.each(['messenger','whatsapp'])('rechecks a pre-build held %s turn only with explicit opt-in and only once',async channel=>{
  const job=await existingHold(channel)
  expect(await ingest(db)).toEqual([])
  expect(await turn()).toEqual([{status:null,reason:CHECKED,reply:null}])
  await pg.exec(optIn)
  expect(await ingest(db)).toEqual([job])
  expect(await turn()).toEqual([{status:null,reason:LIVE_OPENING,reply:null}])
  expect(await contextForReading(db,job.id,job.inbound)).toBeNull()
  expect(await previewRecovery(db,job.id,job.inbound)).toEqual({text:clarifyRider,appointment:null})
  const claim=await reserve(db,job.id,job)
  expect(claim?.text).toBe(clarifyRider)
  await settle(db,claim!,'sent')
  expect(await ingest(db)).toEqual([])
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
})
it.each([
  "update mbm_mega_wording.approvals set activated_at=(select received from recruitment.turns)",
  "update mbm_mega_wording.approvals set activated_at=now()-interval '1 hour'",
  "update mbm_mega_wording.approvals set phrase='how do i become a courier'",
  "update recruitment.turns set status='unknown'",
  "update recruitment.turns set status='failed'",
  "update recruitment.turns set claimed=now()",
  "update recruitment.turns set reason=null",
  "update recruitment.turns set reason='Other hold'",
  "update recruitment.turns set resolved=true",
  "update recruitment.turns set restricted=true",
  "update recruitment.turns set body='I want to be a courier?'",
  "update recruitment.turns set received=now()-interval '23 hours 50 minutes'",
  "update recruitment.control set mode_since=clock_timestamp()",
  "update recruitment.applicants set owner_name='Owner'",
  "update recruitment.applicants set stage='declined'",
  "insert into recruitment.turns select channel,'earlier',applicant_id,received-interval '5 days',body from recruitment.turns",
  "insert into whatsapp_messages select phone_number_id,wa_id,'previous','out','Earlier',now()-interval '8 days','{}','text','sent' from whatsapp_messages",
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','out','Answered',now(),'{}','text','sent' from whatsapp_messages",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}'",
  "insert into deliveries values('pending','23050000000',null)",
  "insert into inbox_thread_marks values('"+key+"')",
  "insert into mbm_mega_wording.approvals(area,phrase,activated_at,revoked_at) select area,phrase,now()-interval '1 day',now() from mbm_mega_wording.approvals"
])('does not adopt an existing hold after %s',async sql=>{
  await existingHold()
  await pg.exec(optIn+';'+sql)
  expect(await ingest(db)).toEqual([])
  expect((await pg.query('select * from mbm_mega_wording.turn_rules')).rows).toEqual([])
})
it.each([revoke,revoke+';'+activation+';'+optIn,
  'update mbm_mega_wording.approvals set include_held=false',
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','out','Answered',now(),'{}','text','sent' from whatsapp_messages",
])('refuses an already queued recovery when the evidence changes after activation · %s',async sql=>{
  const job=await existingHold()
  await pg.exec(optIn)
  expect(await ingest(db)).toEqual([job])
  await pg.exec(sql)
  expect(await reserve(db,job.id,job)).toBeNull()
  expect(await turn()).toEqual([{status:null,reason:LIVE_HELD,reply:null}])
  expect(await ingest(db)).toEqual([])
})
