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
