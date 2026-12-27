import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { applicationReceipt } from './application'
import { acceptedWindow, offeredInterview } from './invitations'
import { ingest } from './ingest'
import { contextForReading, reserve } from './delivery'
import type { Slot } from './contract'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))

const place='Test venue'
const session:Slot={
  id:'55555555-5555-4555-a555-555555555555', start:'2099-12-28T10:00:00+04:00',
  end:'2099-12-28T12:00:00+04:00', capacity:1, booked:0, autoInvite:true, paused:false,
}
const offer=applicationReceipt(false,'en',session,place)

it('only extends explicit answers to a precise, still-open interview offer',()=>{
  for(const text of ['Yes 👍🏻','YES👍','Oui 👍🏿','Wiiii','Ouiii!','YES, please','Yes, I can attend','Yes,I confirm','Oui, je confirme','Wi, mo pou vini']) {
    expect(acceptedWindow(text,offer,[session],place)?.slot,text).toBe(session)
    expect(acceptedWindow(text,applicationReceipt(false,'en'),[session],place)).toBeNull()
    expect(acceptedWindow(text,offer,[{...session,paused:true}],place)).toBeNull()
  }
  for(const text of ['Wiiii?', 'Ouiii mais pas lundi','No','Yes, I cannot attend','Yes, another day',
    'yes, I confirm my order','Yes, cancel','Wi, mo pa pou vini','Yes, I can attend?','Oui, je confirme pas','Maybe','👍','👍🏻','No 👍','Yes? 👍','Yes if possible 👍','Yes 👍 tomorrow','Yes 👍👎']) {
    expect(acceptedWindow(text,offer,[session],place),text).toBeNull()
  }
  expect(offeredInterview(offer,[session],place)).toEqual({slot:session,lang:'en'})
  expect(offeredInterview(offer.replace(/\s+/g,' '),[session],place)).toBeNull()
  expect(offeredInterview(offer,[session],'Another venue')).toBeNull()
  expect(offeredInterview(offer,[{...session,autoInvite:false}],place)).toBeNull()
})

const pg=new PGlite()
const db={query:(sql:string,args?:unknown[])=>pg.query(sql,args)} as unknown as Client
const owner=AUTOPILOT_BUSINESSES.made_by_moris.phoneNumberId
const applicant='11111111-1111-4111-a111-111111111111', contact='23050000001', businessPhone='23050000002'
beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_conversations(page_id text,psid text,customer_name text,last_message_at timestamptz);
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);
    create table inbox_ad_clicks(channel text,page_id text,customer_id text,ad_id text,ad_name text,clicked_at timestamptz);
    create table whatsapp_conversations(phone_number_id text,wa_id text,profile_name text,last_message_at timestamptz,display_phone text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,type text,status text,ad_id text,ad_headline text,media_id text);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  await pg.query('insert into recruitment.slots(id,starts,capacity) values($1,$2,1)',[session.id,session.start])
  const settings={mode:'automatic',location:place,interviewWindows:{[session.id]:{end:session.end,autoInvite:true}}}
  await pg.query(`update recruitment.control set settings=settings||$1::jsonb,
    installed_at=now()-interval '1 hour',mode_since=now()-interval '1 hour'`,[JSON.stringify(settings)])
  await pg.query("insert into whatsapp_conversations values($1,$2,'Applicant',now(),$3)",[owner,contact,'+'+businessPhone])
},30000)
afterAll(()=>pg.close())

beforeEach(async()=>{
  await pg.exec(`truncate recruitment.applicants,recruitment.turns,whatsapp_messages;`)
  await pg.query("insert into recruitment.applicants(id,business,channel,contact,name) values($1,'MBM','whatsapp',$2,'Applicant')",[applicant,contact])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reply,sent_at,status,outbound_id)
    values('whatsapp','details',$1,now()-interval '2 minutes','Full time',$2,now()-interval '1 minute','sent','invite')`,[applicant,offer])
  await pg.query(`insert into whatsapp_messages(phone_number_id,wa_id,id,direction,body,created_at,raw,type,status)
    values($1,$2,'invite','out',$3,now()-interval '1 minute','{}','text','delivered')`,[owner,contact,offer])
})

const context={from:businessPhone,id:'invite'}
async function reply(change:Record<string,unknown>={},body='Wiiii',timestamp=String(Math.floor(Date.now()/1000)-10)){
  const raw={type:'text',id:'rsvp',from:contact,timestamp,text:{body},context,_inbox:{contentSource:'webhook'},...change}
  await pg.query(`insert into whatsapp_messages(phone_number_id,wa_id,id,direction,body,created_at,raw,type)
    values($1,$2,'rsvp','in',$3,to_timestamp($4),$5,'text')`,[owner,contact,body,timestamp,JSON.stringify(raw)])
  await ingest(db)
}

it('books the quoted open invitation once without asking a model',async()=>{
  await reply({from_user_id:'opaque-metadata'})
  expect(await contextForReading(db,applicant,'rsvp')).toBeNull()
  const claim=await reserve(db,applicant,{inbound:'rsvp'})
  expect(claim?.text).toContain('interview is confirmed')
  expect(await reserve(db,applicant,{inbound:'rsvp'})).toBeNull()
  expect((await pg.query('select slot_id,stage from recruitment.applicants')).rows)
    .toEqual([{slot_id:session.id,stage:'scheduled'}])
})

it('accepts an explicit yes with a thumbs up only once for the actual open invitation',async()=>{
  await reply({},'Yes 👍🏻')
  const claim=await reserve(db,applicant,{inbound:'rsvp'})
  expect(claim?.text).toContain('interview is confirmed')
  expect(await reserve(db,applicant,{inbound:'rsvp'})).toBeNull()
  expect((await pg.query('select slot_id,stage from recruitment.applicants')).rows)
    .toEqual([{slot_id:session.id,stage:'scheduled'}])
})

it('recognises a swipe reply to the latest verified intake question without treating it as attendance',async()=>{
  const question='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
  await pg.query("update recruitment.turns set reply=$1,body='I have my own car'",[question])
  await pg.query("update whatsapp_messages set body=$1",[question])
  await reply({from_user_id:'opaque-metadata'},'Yes do have a valid driving license Full time')
  const result=await reserve(db,applicant,{inbound:'rsvp'})
  expect(result?.text).toContain('Which town or village')
  expect(result?.text).not.toMatch(/confirmed|full-time|licence/)
  expect((await pg.query('select slot_id from recruitment.applicants')).rows).toEqual([{slot_id:null}])
})

it('checks the actual conversation again after a valid quote',async()=>{
  await reply({},'Oui, je confirme')
  await pg.query(`insert into whatsapp_messages(phone_number_id,wa_id,id,direction,body,created_at,raw,type)
    values($1,$2,'later','out','Please wait',now(),'{}','text')`,[owner,contact])
  expect(await reserve(db,applicant,{inbound:'rsvp'})).toBeNull()
  expect((await pg.query('select slot_id,stage from recruitment.applicants')).rows)
    .toEqual([{slot_id:null,stage:'new'}])
})

it.each(['No','Wiiii?','Yes but not Monday','Yes, can I bring a friend?'])('keeps the quoted answer "%s" for staff',async text=>{
  await reply({},text)
  expect(await reserve(db,applicant,{inbound:'rsvp'})).toBeNull()
  expect((await pg.query('select slot_id,stage from recruitment.applicants')).rows)
    .toEqual([{slot_id:null,stage:'new'}])
})

it.each([
  ['other message',{context:{...context,id:'another'}}],
  ['other business',{context:{...context,from:'23050000003'}}],
  ['missing sender',{context:{id:'invite'}}],
  ['forward',{context:{...context,forwarded:true}}],
  ['additional context',{context:{...context,mentions:[contact]}}],
  ['attachment',{image:{id:'photo'}}],
  ['ad referral',{referral:{source_id:'1234'}}],
  ['mismatched body',{text:{body:'No'}}],
  ['other sender',{from:'23050000003'}],
  ['unverified source',{_inbox:{contentSource:'import'}}],
] as const)('holds WhatsApp quotes with %s',async(_,change)=>{
  await reply(change)
  expect((await pg.query("select reason from recruitment.turns where inbound_id='rsvp'")).rows)
    .toEqual([{reason:expect.stringMatching(/original message/)}])
  expect(await reserve(db,applicant,{inbound:'rsvp'})).toBeNull()
})

it.each([
  "update recruitment.turns set status='unknown'",
  "update recruitment.turns set resolved=true",
  "update recruitment.turns set reply='A different question'",
  "update recruitment.applicants set business='DBM'",
  "update recruitment.applicants set contact='23050000004'",
  "update whatsapp_messages set status='failed'",
  "update whatsapp_messages set body='Are you still interested in the rider job?'",
  "insert into whatsapp_messages(phone_number_id,wa_id,id,direction,body,created_at,raw,type) select phone_number_id,wa_id,'staff','out','Do you want to apply for a rider job?',now()-interval '30 seconds','{}','text' from whatsapp_messages",
])('blocks a quote after a change to the sent offer or thread (%s)',async sql=>{
  await pg.exec(sql)
  await reply({},'Yes, I will attend')
  expect((await pg.query("select reason from recruitment.turns where inbound_id='rsvp'")).rows)
    .toEqual([{reason:expect.stringMatching(/original message/)}])
  expect((await pg.query("select count(*)::int n from recruitment.applicants where stage='scheduled'")).rows).toEqual([{n:0}])
})

const paired='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
async function splitReply(first:string, second:string, prompt=paired, change:Record<string,unknown>={}, gap=2) {
  await pg.query("update recruitment.turns set reply=$1,body='I have my own car',received=now()-interval '5 minutes'",[prompt])
  await pg.query("update whatsapp_messages set body=$1,created_at=now()-interval '4 minutes'",[prompt])
  const end=Math.floor(Date.now()/1000)-5
  const raw={type:'text',id:'second',from:contact,timestamp:String(end),text:{body:second},_inbox:{contentSource:'webhook'},...change}
  await pg.query(`insert into whatsapp_messages(phone_number_id,wa_id,id,direction,body,created_at,raw,type)
    values($1,$2,'second','in',$3,to_timestamp($4),$5,'text')`,[owner,contact,second,end,JSON.stringify(raw)])
  await reply({},first,String(end-gap))
}

it.each([
  ['Yes I have','Full time',paired,'Which town or village'],
  ['Part time work','Yes a valid license',paired,'Which town or village'],
  ['Yes I have valide license','I am looking for part time job',paired,'Which town or village'],
  ['I have a car','Curepipe','Do you have your own vehicle? Which town or village do you live in?','driving licence'],
])('uses the second plain text answer to a quoted paired intake prompt (%s)',async(first,second,prompt,next)=>{
  await splitReply(first,second,prompt)
  expect(await reserve(db,applicant,{inbound:'rsvp'})).toBeNull()
  expect((await reserve(db,applicant,{inbound:'second'}))?.text).toContain(next)
  expect((await pg.query('select slot_id from recruitment.applicants')).rows).toEqual([{slot_id:null}])
})

it.each([
  ['Yes I have','Full time',paired,{},0],
  ['Yes I have','Full time',paired,{},61],
  ['Yes I have','Full time',paired,{image:{id:'photo'}},2],
  ['Yes I have','Full time',paired,{referral:{source_id:'ad'}},2],
  ['Yes I have','Full time',paired,{context},2],
  ['Yes I have','Full time',paired,{text:{body:'No'}},2],
  ['Yes I have','Part time or full time',paired,{},2],
  ['Yes I have','No, expired',paired,{},2],
  ['Yes a valid license','I am looking for part time job or full time',paired,{},2],
  ['Part time work','Yes a valid license?',paired,{},2],
  ['Yes I have','Full time, cancel my order',paired,{},2],
  ['Yes','Yes',offer,{},2],
] as const)('holds unsafe or conflicting split quote answers %s / %s',async(first,second,prompt,change,gap)=>{
  await splitReply(first,second,prompt,change,gap)
  expect((await pg.query("select reason from recruitment.turns where inbound_id='rsvp'")).rows)
    .toEqual([{reason:expect.stringMatching(/original message/)}])
  expect(await reserve(db,applicant,{inbound:'second'})).toBeNull()
  expect((await pg.query('select slot_id from recruitment.applicants')).rows).toEqual([{slot_id:null}])
})

it.each(['in','out'])('does not allow a split quote with an extra later message (%s)',async direction=>{
  await pg.query(`insert into whatsapp_messages(phone_number_id,wa_id,id,direction,body,created_at,raw,type)
    values($1,$2,'extra',$3,'Wait',now()-interval '1 second','{}','text')`,[owner,contact,direction])
  await splitReply('Yes I have','Full time')
  expect((await pg.query("select reason from recruitment.turns where inbound_id='rsvp'")).rows)
    .toEqual([{reason:expect.stringMatching(/original message/)}])
  expect(await reserve(db,applicant,{inbound:'second'})).toBeNull()
})

it('rechecks the native delivery result before acting on a tracked invitation',async()=>{
  await reply({},'Yes')
  await pg.exec("update whatsapp_messages set status='failed' where id='invite'")
  expect(await reserve(db,applicant,{inbound:'rsvp'})).toBeNull()
  expect((await pg.query('select slot_id,stage from recruitment.applicants')).rows).toEqual([{slot_id:null,stage:'new'}])
})
it('does not book an alternate date or give an alternative time a YES target',async()=>{
  await reply({context:undefined},'Can I come on Tuesday at 10')
  const claim=await reserve(db,applicant,{inbound:'rsvp'})
  expect(claim?.text).toContain('Monday')
  expect(claim?.text).not.toContain('Reply YES')
  expect((await pg.query('select slot_id,stage from recruitment.applicants')).rows).toEqual([{slot_id:null,stage:'new'}])
})
