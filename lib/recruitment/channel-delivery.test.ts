import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { deliver } from './delivery'
import { ownerOf } from './ingest'
import { CHANNEL_HELD, CHANNEL_REVIEW, attachmentHold, CHECKED, pendingReplies } from './pending'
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
const verdict={output:{topic:'vehicle',language:'en'}}
const prompt='Thanks for the details. Do you have your own vehicle?'
const answer='Thanks for getting back to us. Which town or village do you live in?'
const sweep=()=>transaction(db=>backgroundQueue(db,[]))
const desk=()=>transaction(db=>readDesk(db,{id:'staff',name:'Store',role:'storekeeper'}),true)
const run=()=>deliver(id,{inbound:'latest'})
const current=async()=>(await pg.query("select status,claimed,reply,outbound_id,reason from recruitment.turns where inbound_id='latest'")).rows[0]
const unchanged=async()=>expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])

beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,ad_id text,type text,status text,media_id text);
    create table whatsapp_conversations(phone_number_id text,wa_id text,display_phone text);
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);`)
  await pg.query("insert into whatsapp_conversations values ($1,$2,'+230 5000 2222')",[owner,contact])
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
  for (const [mid,body,age] of [['request','I want to apply as a delivery rider',1200],['prompt',prompt,1180],['latest','Yes my own',900]] as const) {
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
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='latest'",[CHECKED])
})
afterEach(()=>vi.unstubAllEnvs())
afterAll(()=>pg.close())

async function media(type='audio') {
  await pg.query(`update whatsapp_messages set body=null,type=$1,media_id='private',
    raw=(raw-'text')||jsonb_build_object('type',$1::text,$1::text,jsonb_build_object('id','private')) where id='latest'`,[type])
  await pg.query("update recruitment.turns set reason=$1,body='[Attachment]' where inbound_id='latest'",[attachmentHold])
}
async function quote() {
  await pg.exec(`update whatsapp_messages set raw=raw||'{"context":{"from":"23050002222","id":"prompt"}}' where id='latest'`)
}

it.each([true,false])('checks a previously held intake against the source, quoted=%s',async quoted=>{
  if (quoted) await quote()
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible',sourceCheck:quoted?'quoted':'text'})
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  expect(await current()).toMatchObject({reason:CHANNEL_REVIEW,status:null})
  expect(await transaction(pendingReplies)).toEqual([{id,inbound:'latest'}])
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.model.mock.calls[0][0].prompt).not.toMatch(/private|Example|2305|Test office/i)
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,answer)
  expect(await current()).toMatchObject({status:'sent',reply:answer,reason:null})
  expect(await sweep()).toEqual([])
  expect(await transaction(pendingReplies)).toEqual([])
  await unchanged()
})

it.each(['image','audio'])('requests a written answer once without sharing %s',async type=>{
  await media(type)
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible',sourceCheck:'media'})
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  expect(await current()).toMatchObject({reason:CHANNEL_REVIEW})
  await run()
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('type your answer'))
  expect((await desk()).applicants[0].replyState).toBe('answered')
  await unchanged()
})

it.each([
  "update whatsapp_messages set media_id='different' where id='latest'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{audio,caption}',to_jsonb('Cancel order'::text)) where id='latest'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{id}',to_jsonb('different'::text)) where id='latest'",
  "update recruitment.applicants set owner_id=id",
  "update recruitment.turns set restricted=true where inbound_id='request'",
  "update recruitment.control set settings=settings||'{\"mode\":\"paused\"}'",
  "update recruitment.turns set received=now()-interval '25 hours' where inbound_id='latest'",
])('refuses to guess from a changed history or media · %#',async sql=>{
  await media()
  expect(await sweep()).toHaveLength(1)
  await pg.exec(sql)
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({status:null,claimed:null,reason:CHANNEL_HELD})
  expect(await sweep()).toEqual([])
  await unchanged()
})

it.each([
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,from}',to_jsonb('23000000'::text)) where id='latest'",
  "update whatsapp_messages set body='Cancel my order' where id='latest'",
  "update recruitment.applicants set owner_id=id",
  "update recruitment.applicants set details='Do not call'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'team','out','Staff reply',now(),null,null,'text','sent',null from whatsapp_messages where id='latest'",
])('checks the live thread again after the reader finishes · %#',async sql=>{
  await quote()
  expect(await sweep()).toHaveLength(1)
  mocks.model.mockImplementationOnce(async()=>{await pg.exec(sql);return verdict})
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({status:null,claimed:null,reason:CHANNEL_HELD})
  await unchanged()
})

it('leaves a declined verdict visible and never auto-requeues it',async()=>{
  expect(await sweep()).toHaveLength(1)
  mocks.model.mockResolvedValueOnce({output:{topic:'abstain',language:'en'}})
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({status:null,reason:CHANNEL_HELD})
  expect(await sweep()).toEqual([])
  expect((await desk()).applicants[0].replyState).toBe('review')
})

it('does not replay an uncertain send',async()=>{
  expect(await sweep()).toHaveLength(1)
  mocks.send.mockRejectedValueOnce(new Error('timeout'))
  await expect(run()).rejects.toThrow(/unconfirmed/)
  expect(await current()).toMatchObject({status:'unknown'})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  await unchanged()
})

async function edit(body:string) {
  await pg.exec(`update whatsapp_messages set body='Yes I do',raw=jsonb_set(raw,'{text,body}','"Yes I do"') where id='latest';
    update recruitment.turns set body='Yes I do', reason=null where inbound_id='latest'`)
  await pg.query(`insert into whatsapp_messages
    select phone_number_id,wa_id,'edit','in',null,created_at+interval '20 seconds',
      (raw-array['text','id','type','timestamp'])||jsonb_build_object('id','edit','type','edit',
       'timestamp',(extract(epoch from created_at)::bigint+20)::text,
       'edit',jsonb_build_object('original_message_id',id,'message',jsonb_build_object('type','text',
         'text',jsonb_build_object('body',$1::text)))),null,'edit',null,null
    from whatsapp_messages where id='latest'`,[body])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'whatsapp',id,$1,created_at,'[Attachment]',$2 from whatsapp_messages where id='edit'`,[id,attachmentHold])
}
it('keeps the original and edit but reads a verified correction once',async()=>{
  await edit('Yes I do have my own vehicle')
  expect(await sweep()).toEqual([{id,inbound:'edit'}])
  await deliver(id,{inbound:'edit'})
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,answer)
  expect(JSON.parse(mocks.model.mock.calls[0][0].prompt).pending).toEqual(['yes i do have my own vehicle'])
  expect(await current()).toMatchObject({status:null,reply:null})
  expect(await sweep()).toEqual([])
  await unchanged()
})
it.each(['I do not have my own vehicle','Stop','Yes, I accept the interview','Please refund my order'])('does not reinterpret an edited answer · %#',async text=>{
  await edit(text)
  expect(await sweep()).toEqual([])
  expect((await desk()).applicants[0]).toMatchObject({sourceCheck:'edit',replyState:'review'})
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
})
it('never uses an edit after a different target appears',async()=>{
  await edit('Yes I do have my own vehicle')
  expect(await sweep()).toHaveLength(1)
  mocks.model.mockImplementationOnce(async()=>{
    await pg.exec(`update whatsapp_messages set raw=jsonb_set(raw,'{edit,original_message_id}','"other"') where id='edit'`)
    return verdict
  })
  await deliver(id,{inbound:'edit'})
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).not.toHaveBeenCalled()
})
