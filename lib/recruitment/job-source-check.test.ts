import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { jobReceiptOpeningSql } from './job-source-check'

const db = new PGlite()
const body = 'Hello! Can I get more info on this?'
const timestamp = 1770000000
const raw = {
  id:'event', from:'sender', type:'unsupported', text:{body}, timestamp:String(timestamp),
  referral:{source_id:'101',source_type:'ad'},
  _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false},
  unsupported:{type:'unknown',raw_type:'unknown'}, errors:[{code:131060}],
}
beforeAll(async()=>{
  await db.exec(`create schema recruitment;
    create table recruitment.control(singleton boolean, settings jsonb);
    insert into recruitment.control values(true,'{"adIds":["101"]}'),(false,'{"adIds":["other"]}');
    create table messages(id text,wa_id text,created_at timestamptz,direction text,status text,
      body text,ad_id text,type text,raw jsonb,media_id text,error text)`)
})
afterAll(async()=>db.close())

async function verify(patch:object={},row:object={}) {
  const message={id:'event',wa_id:'sender',created_at:new Date(timestamp*1000).toISOString(),
    direction:'in',body,ad_id:'101',type:'unsupported',raw:{...raw,...patch},...row}
  const result=await db.query<{ok:boolean}>(`select (${jobReceiptOpeningSql}) as ok
    from jsonb_populate_record(null::messages,$1::jsonb) m`,[message])
  return result.rows[0].ok
}

it('checks both forms of the retained greeting on a registered WhatsApp source',async()=>{
  expect(await verify()).toBe(true)
  expect(await verify({from_user_id:'provider',text:{body,preview_url:false},referral:{source_type:'post',source_id:'101'}})).toBe(true)
  expect(await verify({type:'text',unsupported:undefined,errors:undefined,imported:false,from_user_id:null})).toBe(true)
  expect(await verify({type:'text',timestamp:String(timestamp+60)})).toBe(true)
})

it.each(['unsupported','text'])('requires intact metadata and sender identity for the %s callback',async type=>{
  for(const change of [
    {id:'another'}, {from:'other'}, {text:{body:'Where is my order?'}}, {text:{body,extra:true}},
    {referral:{source_id:'other',source_type:'ad'}}, {referral:{source_id:'101',source_type:'product'}},
    {referral:undefined}, {imported:true}, {context:{id:'other'}}, {forwarded:true}, {document:{}},
    {from_user_id:123}, {errors:[{code:131060},{code:131060}]}, {errors:[{code:1}]},
    {unsupported:{type:'unknown',raw_type:'edited'}}, {timestamp:'invalid'},
    {timestamp:String(timestamp-1)}, {timestamp:String(timestamp+61)},
  ]) expect(await verify({type,...change}),JSON.stringify(change)).toBe(false)
  for(const change of [{provisionalTimestamp:true},{receiptOnly:true},{contentSource:'import'},{secondary:true}])
    expect(await verify({type,_inbox:{...raw._inbox,...change}})).toBe(false)
})

it('never trusts an unsupported callback with missing provider proof or a later timestamp',async()=>{
  expect(await verify({},{raw:'invalid'})).toBe(false)
  expect(await verify({_inbox:'invalid'})).toBe(false)
  expect(await verify({errors:undefined})).toBe(false)
  expect(await verify({unsupported:undefined})).toBe(false)
  expect(await verify({timestamp:String(timestamp+1)})).toBe(false)
  expect(await verify({type:'text',timestamp:String(timestamp+1),errors:undefined,unsupported:undefined})).toBe(false)
})

it('requires the exact registered inbound greeting on the original row',async()=>{
  for(const row of [{direction:'out'},{status:'sent'},{media_id:'file'},{error:'failed'},{type:'image'},
    {type:'text'},{ad_id:null},{created_at:new Date(timestamp*1000+1).toISOString()}])
    expect(await verify({},row)).toBe(false)
  expect(await verify({referral:{source_type:'ad',source_id:'other'}},{ad_id:'other'})).toBe(false)
  const altered=body+' I want one.'
  expect(await verify({text:{body:altered}},{body:altered})).toBe(false)
})
