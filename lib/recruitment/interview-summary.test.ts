import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { beforeAll, afterAll, beforeEach, it, expect } from 'vitest'
import { AUTOPILOT_BUSINESSES as business } from '../inbox-autopilot/contract'
import { applicationReceipt } from './application'
import type { Slot } from './contract'
import { interviewSummary } from './interview-summary'

const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const place='Office\nMap pin'
const slots:Slot[]=[1,2].map(day=>({
  id:'11111111-1111-4111-a111-11111111111'+day, start:`2099-03-0${day}T06:00:00Z`, end:`2099-03-0${day}T08:00:00Z`,
  capacity:1, booked:0, paused:false, autoInvite:true
}))
const summary=()=>interviewSummary(db,slots,place)
const offer=applicationReceipt(false,'en',slots[0],place)
const next=applicationReceipt(true,'fr',slots[1],place)
const mbm=business.made_by_moris, dbm=business.destockage
beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,body text,created_at timestamptz,raw jsonb);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,created_at timestamptz,type text,status text);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  for (const s of slots) await pg.query('insert into recruitment.slots(id,starts,capacity) values($1,$2,1)',[s.id,s.start])
},30000)
beforeEach(async()=>{
  await pg.exec('truncate recruitment.turns,recruitment.applicants,messenger_messages,whatsapp_messages')
})
afterAll(()=>pg.close())
async function send(contact:string,reply=offer,minute=1,channel='messenger',status='read'){
  const id=contact+minute, time=`2027-01-01T10:0${minute}:00Z`
  await pg.query(`insert into recruitment.applicants(business,channel,contact,name) values($1,$2,$3,'Applicant') on conflict do nothing`,
    [channel==='messenger'?'MBM':'DBM',channel,contact])
  await pg.query(`insert into recruitment.turns(channel,applicant_id,inbound_id,received,body,reply,status,sent_at,outbound_id)
    select channel,id,$1,$2::timestamptz-interval '5 seconds','Interested',$3,'sent',$2,$4
    from recruitment.applicants where contact=$5 and channel=$6`,['in'+id,time,reply,id,contact,channel])
  if (channel==='messenger') await pg.query(`insert into messenger_messages values($1,$2,$3,'out',$4,$5,'{}')`,
    [mbm.pageId,contact,id,reply,time])
  else await pg.query(`insert into whatsapp_messages values($1,$2,$3,'out',$4,$5,'text',$6)`,
    [dbm.phoneNumberId,contact,id,reply,time,status])
}
it('counts each current invitation once, accepts replies outside the transcript and books only its exact slot',async()=>{
  await send('one')
  await send('two',offer,1,'whatsapp')
  await send('three',offer)
  await send('three',next,3)
  await send('four',next)
  await send('five',applicationReceipt(false,'mfe',slots[0],place))
  await pg.query(`update recruitment.applicants set slot_id=$1,stage='scheduled' where contact in ('four','five')`,[slots[0].id])
  await pg.query(`insert into messenger_messages values
    ($1,'one','early','in','yes','2027-01-01T10:01:00Z','{}'),
    ($2,'one','other','in','yes','2027-01-01T10:02:00Z','{}'),
    ($1,'three','old','in','a later date?','2027-01-01T10:02:00Z','{}'),
    ($1,'four','new','in','yes','2027-01-01T10:04:00Z','{}')`,[mbm.pageId,dbm.pageId])
  await pg.query(`insert into whatsapp_messages values
    ($1,'two','staff','out','Team questionnaire','2027-01-01T10:02:00Z','text','sent'),
    ($1,'two','answer','in','How do I get there?','2027-01-01T10:03:00Z','text',null)`,[dbm.phoneNumberId])
  expect(await summary()).toEqual({invited:5,booked:1,responded:2,awaiting:2,before:0})
})
it('requires a sent tracked offer with exact channel, account, recipient, text and delivery evidence',async()=>{
  for (const status of ['failed','pending','unknown']) await send(status,offer,1,'whatsapp',status)
  for (const person of ['missing','wrong','different','copied','unsent','draft']) await send(person)
  await pg.query(`update messenger_messages set page_id=$1 where psid='wrong'`,[dbm.pageId])
  await pg.exec(`delete from messenger_messages where psid='missing';
    update messenger_messages set psid='someone' where psid='different';
    update messenger_messages set body='other' where psid='copied';
    update recruitment.turns set status='sending' where outbound_id='unsent1';
    update recruitment.turns set sent_at=null where outbound_id='draft1'`)
  expect(await summary()).toEqual({invited:0,booked:0,responded:0,awaiting:0,before:9})
})
it('keeps receipts, expired offers and wrong venues out of invitations, excluding manual and previously booked profiles from before',async()=>{
  await send('receipt',applicationReceipt(false,'en'))
  await send('wrongPlace',offer.replace(place,'Other office'))
  await send('booked',applicationReceipt(true,'fr'))
  await send('newer',offer)
  await send('newer',next,3)
  await pg.query(`update recruitment.applicants set slot_id=$1,stage='scheduled' where contact='booked'`,[slots[0].id])
  await pg.exec(`insert into recruitment.applicants(business,channel,name) values('MBM','manual','Staff')`)
  expect(await summary()).toEqual({invited:1,booked:0,responded:0,awaiting:1,before:2})
  const expired={...slots[1],end:'2001-01-01T12:00:00Z'}
  const none={invited:0,booked:0,responded:0,awaiting:0,before:3}
  expect(await interviewSummary(db,[slots[0],expired],place)).toEqual(none)
  expect(await interviewSummary(db,slots,'')).toEqual(none)
  expect(await interviewSummary(db,[],place)).toEqual(none)
})
