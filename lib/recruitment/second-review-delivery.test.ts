import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'
import {beforeAll,beforeEach,afterEach,afterAll,it,expect,vi} from 'vitest'
import {deliver} from './delivery'
import {ownerOf} from './ingest'
import {LEGACY_STAFF_FORM} from './staff-form'

const {connect,send,primary,model}=vi.hoisted(()=>({connect:vi.fn(),send:vi.fn(),primary:vi.fn(),model:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:connect}))
vi.mock('@/lib/whatsapp/store',()=>({sendText:send}))
vi.mock('./understand',()=>({understandRecruitment:primary}))
vi.mock('ai',()=>({generateText:model,Output:{object:(spec:unknown)=>spec}}))
vi.mock('@/lib/ai/standby',()=>({
  withStandbyModel:async (fn:(name:string)=>Promise<unknown>)=>({value:await fn('offline')}),
  isStandbyWorthy:()=>false,
}))

const pg=new PGlite()
const id='11111111-1111-4111-a111-111111111111'
const owner=ownerOf({channel:'whatsapp',business:'MBM'})
const prompt='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const question='What would be my duties as a driver?'
const deliverLast=()=>deliver(id,{inbound:'new'})
const verdict=(intent='role',labels=['question'])=>({output:{intent,labels,language:'en'}})
beforeAll(async()=>{
  await pg.exec('create role anon;create role authenticated;')
  await pg.exec(readFileSync('scripts/sql/20261011_inbox_ai_agent.sql','utf8'))
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  await pg.exec('create table whatsapp_messages(phone_number_id text,wa_id text,id text,direction text,body text,created_at timestamptz,raw jsonb,ad_id text,type text,status text);create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);')
},30000)
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  connect.mockReset().mockResolvedValue({query:(sql:string,args?:unknown[])=>pg.query(sql,args),end:async()=>{}})
  send.mockReset().mockResolvedValue({id:'sent'})
  primary.mockReset().mockResolvedValue({intent:'staff',affirmative:false,language:'en'})
  model.mockReset().mockResolvedValue(verdict())
  await pg.exec("truncate recruitment.turns,recruitment.applicants,recruitment.activity,whatsapp_messages;update recruitment.control set mode_since=now()-interval '1 hour',settings=settings||'{\"mode\":\"automatic\",\"faq\":true}'::jsonb")
  await pg.query("insert into recruitment.applicants (id,business,channel,name,contact) values ($1,'MBM','whatsapp','Example','sample')",[id])
})
afterEach(()=>vi.unstubAllEnvs())
afterAll(()=>pg.close())

async function setup(text=question,form=false) {
  const previous=form?LEGACY_STAFF_FORM:prompt
  for (const [mid,direction,body,age] of [['start','in','Rider recruitment',100],['prompt','out',previous,80],['new','in',text,10]] as const) {
    const raw={_inbox:{contentSource:'webhook'},type:'text',id:mid,from:'sample',text:{body}}
    await pg.query("insert into whatsapp_messages values ($1,'sample',$2,$3,$4,now()-interval '1 second'*$5,$6,null,'text','delivered')",[owner,mid,direction,body,age,raw])
  }
  await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body) select 'whatsapp',id,$1,created_at,body from whatsapp_messages where direction='in'",[id])
  if (!form) await pg.query("update recruitment.turns set status='sent',reply=$1,outbound_id='prompt',sent_at=now()-interval '79 seconds' where inbound_id='start'",[previous])
}

it('runs only after both plans abstain and commits one server-written reply without a booking',async()=>{
  await setup()
  await deliverLast()
  expect(primary).toHaveBeenCalledTimes(1)
  expect(model).toHaveBeenCalledTimes(1)
  expect(model.mock.calls[0][0].prompt).not.toContain('sample')
  expect(send).toHaveBeenCalledWith('sample',owner,expect.stringContaining('deliver parcels'))
  await deliverLast()
  expect(send).toHaveBeenCalledTimes(1)
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
})
it('uses only the next missing question for a private staff-form answer',async()=>{
  await setup('Full name: Example Applicant\nContact number: 50000000\nMy home is in Curepipe.',true)
  model.mockResolvedValue(verdict('details',['home']))
  await deliverLast()
  expect(primary).not.toHaveBeenCalled()
  expect(model).toHaveBeenCalledTimes(1)
  expect(model.mock.calls[0][0].prompt).not.toMatch(/Example|Curepipe|50000000|sample|remuneration/)
  expect(send).toHaveBeenCalledWith('sample',owner,'Thanks for the details. Do you have your own vehicle?')
})
it('does not re-read a primary answer',async()=>{
  await setup()
  primary.mockResolvedValue({intent:'role',affirmative:false,language:'en'})
  await deliverLast()
  expect(model).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
})
it('does not re-read a deterministic answer',async()=>{
  await setup('What does the job involve?')
  await deliverLast()
  expect(primary).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
})
it.each([
  "update recruitment.applicants set details='Check application'",
  "update recruitment.applicants set owner_id=id",
  "update recruitment.turns set reason='Hold for staff' where inbound_id='start'",
  "update recruitment.turns set status='unknown' where inbound_id='start'",
  "update recruitment.turns set status='failed' where inbound_id='start'",
  "update recruitment.turns set resolved=true where inbound_id='start'",
  "update recruitment.turns set body='Stop' where inbound_id='start'",
  "update recruitment.turns set body='Cancel my order' where inbound_id='start'",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set ad_id='another' where id='new'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"forwarded\":true}}'::jsonb where id='new'",
  "update whatsapp_messages set raw=raw||'{\"image\":{}}'::jsonb where id='new'",
])('rejects unsafe history and unsupported originals before second review %#',async sql=>{
  await setup()
  await pg.exec(sql)
  await deliverLast()
  expect(model).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})
it.each([
  "update recruitment.applicants set owner_id=id",
  "update recruitment.turns set reason='Staff hold' where inbound_id='new'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'::jsonb",
  "update recruitment.turns set received=received+interval '1 second' where inbound_id='start'",
  "update whatsapp_messages set raw=raw||'{\"context\":{}}'::jsonb where id='new'",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'manual','out','Hello',now(),'{}',null,'text','sent' from whatsapp_messages where id='new'",
])('revalidates live evidence and staff control under the claim lock %#',async sql=>{
  await setup()
  model.mockImplementation(async()=>{await pg.exec(sql);return verdict()})
  await deliverLast()
  expect(model).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})
it('rejects a second reader trying to change topic',async()=>{
  await setup()
  model.mockResolvedValue(verdict('pay'))
  await deliverLast()
  expect(model).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})
