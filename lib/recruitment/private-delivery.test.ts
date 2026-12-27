import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { interviewConfirmation } from './invitations'
import { withWorkRegionPrompt } from './work-regions'
import { deliver } from './delivery'
import { ownerOf } from './ingest'
import { PRIVATE_HELD, PRIVATE_REVIEW, attachmentHold, CHECKED, pendingReplies } from './pending'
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

async function setup(question=prompt,body='What kind of delivery',reason=CHECKED) {
  await pg.query("update whatsapp_messages set body=$1 where id='prompt'",[question])
  await pg.query("update recruitment.turns set reply=$1 where inbound_id='request'",[question])
  await pg.query("update whatsapp_messages set body=$1,raw=jsonb_set(raw,'{text,body}',to_jsonb($1::text)) where id='latest'",[body])
  await pg.query("update recruitment.turns set body=$1,reason=$2 where inbound_id='latest'",[body,reason])
}
async function queue() {
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  expect(await current()).toMatchObject({reason:PRIVATE_REVIEW,status:null})
  expect(await transaction(pendingReplies)).toEqual([{id,inbound:'latest'}])
}
it('answers a verified delivery-role question once, using the actual sender and controls',async()=>{
  await setup()
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible'})
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('parcels'))
  expect(await current()).toMatchObject({status:'sent',outbound_id:'accepted-outbound',reason:null})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each([attachmentHold,PRIVATE_REVIEW])('rechecks a split answer over a minute apart with earlier marker %s',async reason=>{
  await setup()
  await pg.query(`insert into whatsapp_messages
    select phone_number_id,wa_id,'first','in','Yess',created_at-interval '100 seconds',
      (raw-'text')||jsonb_build_object('text',jsonb_build_object('body','Yess'),'id','first','timestamp',
      extract(epoch from created_at-interval '100 seconds')::bigint::text)||$1::jsonb,null,'text',null,null
    from whatsapp_messages where id='latest'`,[reason===attachmentHold?{context:{from:'23050002222',id:'prompt'}}:{}])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'whatsapp',id,$1,created_at,body,$2 from whatsapp_messages where id='first'`,[id,reason])
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('parcels'))
  expect((await pg.query("select reason,claimed,status from recruitment.turns where inbound_id='first'")).rows)
    .toEqual([{reason:null,claimed:null,status:null}])
  await unchanged()
})
it('keeps an existing visit intact and records only the requested work area',async()=>{
  const slot={id:'eeeeeeee-1111-4111-8111-111111111111',start:new Date(Date.now()+86400000).toISOString(),
    end:new Date(Date.now()+93600000).toISOString(),capacity:1,booked:1,autoInvite:true,paused:true}
  await pg.query('insert into recruitment.slots(id,starts,capacity,paused) values($1,$2,1,true)',[slot.id,slot.start])
  await pg.query("update recruitment.control set settings=settings||$1::jsonb",[{interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true}}}])
  await pg.query("update recruitment.applicants set stage='scheduled',slot_id=$1",[slot.id])
  await setup(withWorkRegionPrompt(interviewConfirmation(slot,'Test office','en'),'en'),'Centre plz')
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('preferred work areas'))
  expect((await desk()).applicants[0]).toMatchObject({stage:'scheduled',slotId:slot.id,workRegions:['Centre']})
})
it.each([
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set body='A different reply' where id='latest'",
  "update recruitment.applicants set owner_name='Staff'",
  "update recruitment.applicants set stage='withdrawn'",
  "update recruitment.control set settings=settings||'{\"mode\":\"paused\"}'::jsonb",
  "update recruitment.control set settings=settings||'{\"faq\":false}'::jsonb",
  "update recruitment.turns set restricted=true where inbound_id='request'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','out','Staff answered',now(),'{}',null,'text','read',null from whatsapp_messages where id='latest'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','in','Stop',now(),'{}',null,'text',null,null from whatsapp_messages where id='latest'",
])('does not transmit on changes between sweep and claim: %s',async sql=>{
  await setup()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({claimed:null,status:null,reason:PRIVATE_HELD})
  expect(await sweep()).toEqual([])
})
it('never retries a send when the provider did not acknowledge it',async()=>{
  await setup()
  await queue()
  mocks.send.mockRejectedValueOnce(new Error('timeout'))
  await expect(run()).rejects.toThrow(/unconfirmed/)
  expect(await current()).toMatchObject({status:'unknown'})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
})
it.each(['Stop','My order has not arrived','What kind of delivery? Please cancel my order','What kind of delivery? Also I want two'])('skips opt-outs and customer issues: %s',async body=>{
  await setup(prompt,body)
  expect(await sweep()).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
it('does not poison a fresh group when a late worker picks up a superseded marker',async()=>{
  await setup(prompt,'What kind of delivery')
  await queue()
  await pg.exec(`insert into whatsapp_messages
    select phone_number_id,wa_id,'newer','in','please',created_at+interval '100 seconds',
      (raw-'text')||jsonb_build_object('text',jsonb_build_object('body','please'),'id','newer','timestamp',
      extract(epoch from created_at+interval '100 seconds')::bigint::text),null,'text',null,null
    from whatsapp_messages where id='latest'`)
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'whatsapp',id,$1,created_at,body,$2 from whatsapp_messages where id='newer'`,[id,CHECKED])
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({reason:PRIVATE_REVIEW,status:null})
  expect(await sweep()).toEqual([{id,inbound:'newer'}])
  await deliver(id,{inbound:'newer'})
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('parcels'))
  expect(await current()).toMatchObject({reason:null,claimed:null,status:null})
})
async function duplicateText(change: Record<string,unknown> = {}) {
  await setup(prompt,'What kind of delivery?',attachmentHold)
  await pg.query(`update whatsapp_messages set type='unsupported',raw=raw||$1::jsonb where id='latest'`,
    [{errors:[{code:131060}],unsupported:{type:'unknown',raw_type:'unknown'},...change}])
}
it('verifies a WhatsApp duplicate only with the entire original plain text payload before and during claim',async()=>{
  await duplicateText()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('parcels'))
  await unchanged()
})
it.each([
  {errors:[{code:131060},{code:1}]},{errors:[]},{errors:[{code:1}]},{type:'document'},
  {context:{id:'unrelated'}},{image:{id:'test'}},{timestamp:'1'},{text:{body:'Stop'}},
  {from:'unknown'},{id:'other'},{referral:{source_id:'ad'}},{forwarded:true},
])('will not release a duplicate with conflicting or incomplete metadata · %#',async patch=>{
  await duplicateText(patch)
  expect(await sweep()).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
})
it('withdraws a previously queued reply if the duplicate now references an upload',async()=>{
  await duplicateText()
  await queue()
  await pg.exec(`update whatsapp_messages set raw=raw||'{"document":{"id":"private"}}'::jsonb where id='latest'`)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({reason:PRIVATE_HELD,status:null})
})
it.each([['Ok','finished'],['Ok thanks','finished'],['Ok, what about pay?','review'],['Yes','review'],['Ok, can I come?','review']])(
  'keeps a simple closing after a verified automatic reply distinct from a new enquiry · %#',async (text,state)=>{
    await setup('You’re welcome. Nothing has been booked. You can check here for the next interview when you’re ready.',text)
    await pg.exec("update recruitment.turns set reason=null where inbound_id='latest'")
    expect((await desk()).applicants[0].replyState).toBe(state)
    expect(mocks.send).not.toHaveBeenCalled()
    await unchanged()
  })

it.each([
  ['RHill','Just to check, do you mean Rose Hill as your home town?','Yes'],
  ['Part time my free time from 08:00 to 12:00','Thanks for sharing your availability. The working hours haven’t been confirmed, so I can’t guarantee those shifts. Would you like to continue your rider application?','Sure'],
])('continues our own verified question exactly once without booking · %#',async (original,question,text)=>{
  await setup(question,text)
  await pg.query("update whatsapp_messages set body=$1,raw=jsonb_set(raw,'{text,body}',to_jsonb($1::text)) where id='request'",[original])
  await pg.query("update recruitment.turns set body=$1 where inbound_id='request'",[original])
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,'Thanks for confirming. Do you have your own vehicle?')
  expect(await sweep()).toEqual([])
  await unchanged()
})
