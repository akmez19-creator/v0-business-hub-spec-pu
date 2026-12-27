import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES as businesses } from '@/lib/inbox-autopilot/contract'
import { verifiedOpening } from './verified-opening'

const pg=new PGlite()
const db={query:(sql:string,args:unknown[])=>pg.query(sql,args)} as unknown as Client
const {pageId,phoneNumberId}=businesses.made_by_moris
const stamp=Math.floor(Date.now()/1000)-30
const base={id:'opening',created_at:new Date(stamp*1000),body:'Am interested I have my own car',contact:'23050000000'}
const wa={...base,channel:'whatsapp',owner:phoneNumberId}
const messenger={...base,channel:'messenger',owner:pageId}
beforeAll(async()=>{
  await pg.exec(`create table whatsapp_messages(phone_number_id text,wa_id text,id text,direction text,
    body text,created_at timestamptz,raw jsonb,type text,status text,ad_id text,ad_headline text,media_id text);
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,
      raw jsonb,attachments jsonb,is_echo boolean);
    create table inbox_ad_clicks(channel text,page_id text,customer_id text,clicked_at timestamptz)`)
})
beforeEach(async()=>{
  vi.stubEnv('BUILD_AT',new Date((stamp-10)*1000).toISOString())
  await pg.exec('truncate whatsapp_messages,messenger_messages,inbox_ad_clicks')
})
afterEach(()=>vi.unstubAllEnvs())
afterAll(()=>pg.close())

async function whatsapp(extra:Record<string,unknown>={}) {
  const raw={id:wa.id,type:'text',from:wa.contact,text:{body:wa.body},timestamp:String(stamp),
    _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false},...extra}
  await pg.query("insert into whatsapp_messages values ($1,$2,$3,'in',$4,$5,$6,'text')",
    [wa.owner,wa.contact,wa.id,wa.body,wa.created_at,raw])
}
async function facebook(body=messenger.body) {
  const raw={sender:{id:messenger.contact},recipient:{id:pageId},timestamp:stamp*1000,message:{mid:messenger.id,text:body}}
  await pg.query("insert into messenger_messages values ($1,$2,$3,'in',$4,$5,$6,null,false)",
    [pageId,messenger.contact,messenger.id,body,messenger.created_at,raw])
}
it('requires the exact WhatsApp origin, body and time on each check',async()=>{
  await whatsapp()
  expect(await verifiedOpening(db,wa)).toBe(true)
  for (const change of [{id:'other'},{body:'For delivery driver'},{created_at:new Date(+wa.created_at-1)},
    {contact:'23051111111'},{owner:businesses.destockage.phoneNumberId}])
    expect(await verifiedOpening(db,{...wa,...change})).toBe(false)
  await pg.exec("update whatsapp_messages set media_id='new'")
  expect(await verifiedOpening(db,wa)).toBe(false)
})
it.each([{context:{id:'quoted'}},{forwarded:true},{imported:true},{from:'other'},{timestamp:'0'},
  {edit:{}},{reaction:{}},{document:{}},{image:{}},{errors:[{}]},{referral:{source_id:'ad'}}])(
  'does not use a changed, quoted, ad or media WhatsApp turn · %#',async extra=>{
    await whatsapp(extra)
    expect(await verifiedOpening(db,wa)).toBe(false)
  })
it.each([
  "raw=jsonb_set(raw,'{message,reply_to}','{}')",
  "raw=jsonb_set(raw,'{message,is_deleted}','true')",
  "raw=jsonb_set(raw,'{message,text}','\"I want one\"')",
  "raw=jsonb_set(raw,'{recipient,id}','\"wrong page\"')",
  "raw=jsonb_set(raw,'{sender,id}','\"other\"')",
  "raw=jsonb_set(raw,'{message,referral}','{\"ad_id\":\"ad\"}')",
  "raw=raw||'{\"imported\":true}'", "raw=raw||'{\"message_edit\":{}}'",
  "attachments='[{}]'", "is_echo=true",
])('drops a Messenger candidate when proof changes before reservation · %#',async change=>{
  await facebook()
  expect(await verifiedOpening(db,messenger)).toBe(true)
  await pg.exec('update messenger_messages set '+change)
  expect(await verifiedOpening(db,messenger)).toBe(false)
})
it('can recognise a correction after a price quote, never an order update or contradictory referral',async()=>{
  const text='No im asking for the work application'
  const m={...messenger,body:text}
  await facebook(text)
  await pg.query(`insert into messenger_messages values ($1,$2,'previous','out','The price is Rs 500',
    $3::timestamptz-interval '20 seconds','{}')`,[m.owner,m.contact,m.created_at])
  expect(await verifiedOpening(db,m)).toBe(true)
  await pg.exec("update messenger_messages set body='Your order is confirmed' where mid='previous'")
  expect(await verifiedOpening(db,m)).toBe(false)
  await pg.exec(`delete from messenger_messages where mid='previous';
    update messenger_messages set raw=jsonb_set(raw,'{message,referral}','{"ad_id":"a"}')||'{"referral":{"ad_id":"b"}}'`)
  expect(await verifiedOpening(db,m)).toBe(false)
})
it('blocks a newly attributed sales ad on an ambiguous opening',async()=>{
  await facebook()
  await pg.query("insert into inbox_ad_clicks values ('messenger',$1,$2,$3)",[pageId,messenger.contact,messenger.created_at])
  expect(await verifiedOpening(db,messenger)).toBe(false)
})
