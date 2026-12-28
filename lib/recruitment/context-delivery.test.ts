import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { deliver } from './delivery'
import { ownerOf } from './ingest'
import { CHECKED, FOLLOWUP, FOLLOWUP_HELD } from './pending'
import { backgroundQueue, readDesk, transaction } from './store'

// Run the actual reader, channel verification, claim and settlement over
// disposable messages. Only the external adapters receive test doubles.
const mocks=vi.hoisted(()=>({connect:vi.fn(),send:vi.fn(),model:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:mocks.connect}))
vi.mock('@/lib/whatsapp/store',()=>({sendText:mocks.send}))
vi.mock('@/lib/facebook/messages',()=>({}))
vi.mock('ai',()=>({generateText:mocks.model,Output:{object:(value:unknown)=>value}}))
vi.mock('@/lib/ai/standby',()=>({
  withStandbyModel:async(fn:(model:string)=>Promise<unknown>)=>({value:await fn('offline')}),
  isStandbyWorthy:()=>false,
}))

const pg=new PGlite()
const id='11111111-1111-4111-8111-111111111111'
const contact='23051111111'
const owner=ownerOf({channel:'whatsapp',business:'MBM'})
const verdict={output:{topic:'licence',language:'en'}}
const prompt='Thanks for the details. Do you have a valid driving licence?'
const answer='Thanks for the details. Do you have your own vehicle?'
const sweep=()=>transaction(db=>backgroundQueue(db,[]))
const desk=()=>transaction(db=>readDesk(db,{id:'staff',name:'Store',role:'storekeeper'}),true)
const run=()=>deliver(id,{inbound:'latest'})
const current=async()=>(await pg.query("select status,claimed,reply,outbound_id,reason from recruitment.turns where inbound_id='latest'")).rows[0]
const unchanged=async()=>expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])

beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,ad_id text,type text,status text);
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);`)
  await pg.exec(readFileSync('scripts/sql/20261011_inbox_ai_agent.sql','utf8'))
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
},30000)
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  mocks.connect.mockReset().mockResolvedValue({query:(sql:string,args?:unknown[])=>pg.query(sql,args),end:async()=>{}})
  mocks.send.mockReset().mockResolvedValue({id:'accepted-outbound'})
  mocks.model.mockReset().mockResolvedValue(verdict)
  await pg.exec(`truncate recruitment.turns,recruitment.applicants,recruitment.activity,whatsapp_messages;
    update recruitment.control set mode_since=now()-interval '1 hour',
      settings=settings||'{"mode":"automatic","intake":"open","collect":true,"faq":true,"location":"Test office"}'::jsonb`)
  await pg.query("insert into recruitment.applicants (id,business,channel,name,contact) values ($1,'MBM','whatsapp','Example',$2)",[id,contact])
  const now=Math.floor(Date.now()/1000)
  for (const [mid,body,age] of [['request','Interested in the rider job',1200],['prompt',prompt,1180],['latest','Yes car',900]] as const) {
    const out=mid==='prompt'
    const raw=out ? {} : {type:'text',id:mid,from:contact,text:{body},timestamp:String(now-age),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,null,'text',$8)",
      [owner,contact,mid,out?'out':'in',body,new Date((now-age)*1000),raw,out?'delivered':null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages where direction='in'`,[id])
  await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id='prompt',claimed=received+interval '17 seconds',
    sent_at=received+interval '21 seconds' where inbound_id='request'`,[prompt])
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='latest'",[FOLLOWUP])
})
afterEach(()=>vi.unstubAllEnvs())
afterAll(()=>pg.close())

async function checkedPair(body:string) {
  const paired=prompt+' Are you looking for full-time or part-time work?'
  await pg.query("update whatsapp_messages set body=$1 where id='prompt'",[paired])
  await pg.query("update recruitment.turns set reply=$1 where inbound_id='request'",[paired])
  await pg.query("update whatsapp_messages set body=$1,raw=jsonb_set(raw,'{text,body}',to_jsonb($1::text)) where id='latest'",[body])
  await pg.query("update recruitment.turns set body=$1,reason=$2 where inbound_id='latest'",[body,CHECKED])
}

it.each([
  ['Yes a valid license\nPart time',/Do you have your own vehicle\?/i],
  ['Yes valid driving licence.... What are you proposing?? For full time or part time',/I don.t have confirmed details about available shifts yet/i],
] as const)('continues a checked paired intake once without a model or booking · %#',async (body,expected)=>{
  await checkedPair(body)
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  expect(await current()).toMatchObject({reason:FOLLOWUP,status:null})
  await run()
  await run()
  expect(await sweep()).toEqual([])
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(expected))
  const reply=mocks.send.mock.calls[0][2]
  expect(reply).not.toMatch(/licen[cs]e|interview|booked|guarantee|shifts are available/i)
  expect(await current()).toMatchObject({status:'sent',reply,outbound_id:'accepted-outbound',reason:null})
  await unchanged()
})

it.each([
  "update recruitment.applicants set owner_id=id",
  "update whatsapp_messages set body='Please stop' where id='latest'",
])('rechecks a queued paired answer before sending · %#',async sql=>{
  await checkedPair('Yes a valid license\nPart time')
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.exec(sql)
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({status:null,claimed:null,reply:null,outbound_id:null})
  await unchanged()
})

it.each([null,CHECKED])('picks up both a future and a previously checked intake once · %s',async reason=>{
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='latest'",[reason])
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible'})
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  expect(await current()).toMatchObject({reason:FOLLOWUP,status:null})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,answer)
  expect(await sweep()).toEqual([])
  await unchanged()
})

it('recognises the licence answer once, asking separately about vehicle ownership',async()=>{
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(JSON.parse(mocks.model.mock.calls[0][0].prompt)).toMatchObject({asked:['licence'],pending:'yes car'})
  expect(mocks.model.mock.calls[0][0].prompt).not.toMatch(/Example|23051111111|Test office/)
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,answer)
  expect(await current()).toMatchObject({status:'sent',reply:answer,outbound_id:'accepted-outbound',reason:null})
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).toHaveBeenCalledTimes(1)
  await unchanged()
})

it.each([
  "update recruitment.applicants set owner_id=id",
  "update recruitment.applicants set details='Manual review'",
  "update recruitment.control set settings=settings||'{\"mode\":\"paused\"}'",
  "update recruitment.control set settings=settings||'{\"rate\":97}'",
  "update whatsapp_messages set body='Please stop' where id='latest'",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set raw=raw||'{\"image\":{}}' where id='latest'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','out','Answered elsewhere',now(),'{}',null,'text','sent' from whatsapp_messages where id='latest'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','in','No thanks',now(),'{}',null,'text',null from whatsapp_messages where id='latest'",
])('discards the earlier classification when the applicant, settings or thread changes · %#',async sql=>{
  mocks.model.mockImplementationOnce(async()=>{ await pg.exec(sql); return verdict })
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({status:null,claimed:null,reply:null,outbound_id:null})
  await unchanged()
})
it.each([
  {topic:'abstain',language:'en'},
  {topic:'schedule',language:'en'},
  {topic:'licence',language:'en',reply:'Book a visit now'},
])('keeps an abstention, invalid action or context mismatch visible after one check · %#',async output=>{
  mocks.model.mockResolvedValueOnce({output})
  await run()
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toEqual({status:null,claimed:null,reply:null,outbound_id:null,reason:FOLLOWUP_HELD})
  expect(await sweep()).toEqual([])
  expect((await desk()).applicants[0].replyState).toBe('review')
  await unchanged()
})
it('does not call the provider after a staff takeover',async()=>{
  await pg.exec('update recruitment.applicants set owner_id=id')
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
it('never replays a transmission whose outcome is uncertain',async()=>{
  mocks.send.mockRejectedValueOnce(new Error('No receipt'))
  await expect(run()).rejects.toThrow('Send unconfirmed')
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(await current()).toMatchObject({status:'unknown',outbound_id:null})
  await unchanged()
})
