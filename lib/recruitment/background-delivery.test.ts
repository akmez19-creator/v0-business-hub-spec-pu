import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'
import {beforeAll,beforeEach,afterEach,afterAll,it,expect,vi} from 'vitest'
import {deliver} from './delivery'
import {ownerOf} from './ingest'
import {RECHECK,RECHECK_QUOTE} from './pending'

// The real background reader, signature, reservation and settlement run over
// disposable data. No provider, messaging adapter or production DB is loaded.
const mocks=vi.hoisted(()=>({connect:vi.fn(),send:vi.fn(),primary:vi.fn(),second:vi.fn(),model:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:mocks.connect}))
vi.mock('@/lib/whatsapp/store',()=>({sendText:mocks.send}))
vi.mock('@/lib/facebook/messages',()=>({}))
vi.mock('./understand',()=>({understandRecruitment:mocks.primary}))
vi.mock('./second-review',async importOriginal=>({
  ...await importOriginal<typeof import('./second-review')>(),secondReview:mocks.second,
}))
vi.mock('ai',()=>({generateText:mocks.model,Output:{object:(spec:unknown)=>spec}}))
vi.mock('@/lib/ai/standby',()=>({
  withStandbyModel:async (fn:(name:string)=>Promise<unknown>)=>({value:await fn('offline')}),
  isStandbyWorthy:()=>false,
}))

const pg=new PGlite()
const id='11111111-1111-4111-a111-111111111111'
const owner=ownerOf({channel:'whatsapp',business:'MBM'})
const contact='23050000001'
const question='Thanks for the details. Do you have your own vehicle?'
const input='C’est quoi les horaires de travail svp ?'
const expected='Je n’ai pas encore les horaires de travail confirmés pour les livreurs. Dans quelle ville ou quel village habitez-vous ?'
const verdict={output:{language:'fr',labels:['hours']}}
const run=()=>deliver(id,{inbound:'latest'})
const current=async()=>(await pg.query("select reply,status,outbound_id,reason from recruitment.turns where inbound_id='latest'")).rows[0]
const unchanged=async()=>expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])

beforeAll(async()=>{
  await pg.exec(`create role anon;create role authenticated;
    create table whatsapp_conversations(phone_number_id text,wa_id text,display_phone text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,created_at timestamptz,raw jsonb,ad_id text,type text,status text);
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);`)
  await pg.exec(readFileSync('scripts/sql/20261011_inbox_ai_agent.sql','utf8'))
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  await pg.query("insert into whatsapp_conversations values($1,$2,'+230 5000 0002')",[owner,contact])
  await pg.query("insert into recruitment.slots(id,starts,capacity) values($1,'2099-12-28T06:00:00Z',1)",[id])
},30000)
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  mocks.connect.mockReset().mockResolvedValue({query:(sql:string,args?:unknown[])=>pg.query(sql,args),end:async()=>{}})
  mocks.send.mockReset().mockResolvedValue({id:'example-outbound'})
  mocks.primary.mockReset().mockResolvedValue(null)
  mocks.second.mockReset().mockResolvedValue(null)
  mocks.model.mockReset().mockResolvedValue(verdict)
  await pg.exec(`truncate recruitment.turns,recruitment.applicants,recruitment.activity,whatsapp_messages;
    update recruitment.control set mode_since=now()-interval '1 hour',
      settings=settings||'{"mode":"automatic","intake":"open","collect":true,"faq":true,"invite":true,"location":"Test office"}'::jsonb`)
  await pg.query("insert into recruitment.applicants (id,business,channel,name,contact) values ($1,'MBM','whatsapp','Example',$2)",[id,contact])
})
afterEach(()=>vi.unstubAllEnvs())
afterAll(()=>pg.close())

async function setup(text=input,quoted=false) {
  const now=Math.floor(Date.now()/1000)
  for (const [mid,direction,body,age] of [
    ['opening','in','Interested in the rider job',1200],['prompt','out',question,1180],['latest','in',text,900],
  ] as const) {
    const context=quoted && mid==='latest'?{context:{id:'prompt',from:'23050000002'}}:{}
    const raw=direction==='in'?{_inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false},
      type:'text',id:mid,from:contact,timestamp:String(now-age),text:{body},...context}:{}
    await pg.query("insert into whatsapp_messages values ($1,$2,$3,$4,$5,$6,$7,null,'text',$8)",
      [owner,contact,mid,direction,body,new Date((now-age)*1000),raw,direction==='out'?'delivered':null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages where direction='in'`,[id])
  await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id='prompt',claimed=received+interval '19 seconds',
      sent_at=received+interval '20 seconds' where inbound_id='opening'`,[question])
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='latest'",[quoted?RECHECK_QUOTE:RECHECK])
}

it.each([false,true])('reuses only the approved follow-up, commits once and never books (quoted %s)',async quoted=>{
  await setup(input,quoted)
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.model.mock.calls[0][0].prompt).not.toMatch(/Example|23050000001|prompt|latest|opening/)
  expect(mocks.send).toHaveBeenCalledWith(contact,owner,expected)
  expect(mocks.primary).not.toHaveBeenCalled()
  expect(mocks.second).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({status:'sent',reply:expected,outbound_id:'example-outbound'})
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  await unchanged()
})
it.each([
  "update recruitment.applicants set owner_id=id",
  "update recruitment.applicants set details='Call tomorrow'",
  "update recruitment.turns set reason='Staff hold' where inbound_id='latest'",
  "update recruitment.control set settings=settings||'{\"mode\":\"paused\"}'",
  "update recruitment.control set settings=settings||'{\"rate\":92}'",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set body='Stop' where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"image\":{}}' where id='latest'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'external','out','Hello',now(),'{}',null,'text','sent' from whatsapp_messages where id='latest'",
])('discards the verdict when ownership, channel or inputs change before claim %#',async sql=>{
  await setup()
  mocks.model.mockImplementationOnce(async()=>{await pg.exec(sql);return verdict})
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({status:null,outbound_id:null})
  await unchanged()
})
it('rejects a quoted answer converted to plain text after generation',async()=>{
  await setup(input,true)
  mocks.model.mockImplementationOnce(async()=>{
    await pg.exec("update whatsapp_messages set raw=raw-'context' where id='latest'")
    return verdict
  })
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
it('does not retry an uncertain outcome',async()=>{
  await setup()
  mocks.send.mockRejectedValueOnce(new Error('No status'))
  await expect(run()).rejects.toThrow('Send unconfirmed')
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(await current()).toMatchObject({status:'unknown',outbound_id:null})
  await unchanged()
})

it('keeps an already resolved Creole vehicle answer on its existing path',async()=>{
  await setup('Wi mo ena mo prop loto')
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledWith(contact,owner,expect.stringMatching(/landrwa|town or village|ville/i))
  await unchanged()
})
