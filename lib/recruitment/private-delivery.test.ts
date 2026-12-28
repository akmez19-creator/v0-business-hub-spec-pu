import { workApplicationPrompt } from './work-pattern'
import { riderFaqTopic } from './rider-faq'
import { staffEnquiry } from './fresh-enquiry'
import { applicationReceipt } from './application'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { interviewConfirmation, invitation } from './invitations'
import { LEGACY_STAFF_FORM } from './staff-form'
import { withWorkRegionPrompt } from './work-regions'
import { deliver, previewRecovery } from './delivery'
import { ingest, ownerOf } from './ingest'
import { HOURLY_REPLY_LIMIT, HELD_CHECKED, HELD_REVIEW, PRIVATE_HELD, PRIVATE_REVIEW, attachmentHold, CHECKED, pendingReplies } from './pending'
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
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb,attachments jsonb);`)
  await pg.query("insert into whatsapp_conversations values ($1,$2,'+230 5000 2222')",[owner,contact])
  await pg.exec(readFileSync('scripts/sql/20261011_inbox_ai_agent.sql','utf8'))
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
},30000)
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  mocks.connect.mockReset().mockResolvedValue({query:(sql:string,args?:unknown[])=>pg.query(sql,args),end:async()=>{}})
  mocks.send.mockReset().mockResolvedValue({id:'accepted-outbound'})
  mocks.model.mockReset().mockResolvedValue(verdict)
  await pg.exec(`truncate recruitment.turns,recruitment.applicants,recruitment.slots,recruitment.activity,whatsapp_messages,messenger_messages;
    update recruitment.control set mode_since=now()-interval '1 hour',
      settings=settings||'{"mode":"automatic","intake":"open","collect":true,"faq":true,"location":"Test office","invite":false,"adIds":[],"interviewWindows":{}}'::jsonb`)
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

const application=['Alex Example','Quatre Bornes','51111111','Driving license : Car','Own vehicle : Yes',
  'Type : Toyota Yaris 2015','Delivery experience : Yes','Currently employed: No','Availability: Full Time',
  'Starting date : Immediately'].join('\n')

async function staffReceipts(details=application,receiptAge=600) {
  const now=Math.floor(Date.now()/1000)
  const slot={id:'eeeeeeee-1111-4111-8111-111111111112',start:new Date((now+86400)*1000).toISOString(),
    end:new Date((now+93600)*1000).toISOString(),capacity:1,booked:0,autoInvite:true,paused:false}
  await pg.exec('truncate recruitment.turns,whatsapp_messages')
  await pg.query('insert into recruitment.slots(id,starts,capacity) values($1,$2,1)',[slot.id,slot.start])
  await pg.query('update recruitment.control set settings=settings||$1::jsonb',[
    {invite:false,adIds:['101'],interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true}}}])
  for (const [mid,body,age,out] of [
    ['request','Hello! Can I get more info on this?',1500,false],['form',LEGACY_STAFF_FORM,1400,true],
    ['latest',details,900,false],['ack','Noted',receiptAge+9,true],['receipt','Will get back to you',receiptAge,true],
  ] as const) {
    const ad=mid==='request'
    const raw={type:'text',id:mid,text:{body},timestamp:String(now-age),...(out?{to:contact}:{from:contact}),
      ...(ad?{referral:{source_type:'ad',source_id:'101'}}:{}),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,$8,'text',$9,null)",
      [owner,contact,mid,out?'out':'in',body,new Date((now-age)*1000),raw,ad?'101':null,out?'delivered':null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages where direction='in'`,[id])
  return invitation(slot,'Test office','en')
}

it('offers the exact open interview once after verified staff form receipts without booking',async()=>{
  const offer=await staffReceipts()
  await queue()
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining(offer))
  expect(mocks.send.mock.calls[0][2]).not.toMatch(/Alex Example|51111111|Toyota|interview is confirmed/)
  expect(await current()).toMatchObject({status:'sent',outbound_id:'accepted-outbound',reason:null})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})

const receiptChanges=[
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','out','Staff answered',now(),'{}',null,'text','read',null from whatsapp_messages where id='receipt'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','in','Stop',now(),'{}',null,'text',null,null from whatsapp_messages where id='receipt'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='latest'",
  "update whatsapp_messages set status='failed' where id='receipt'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{text,body}','\"Call me\"') where id='ack'",
  "update recruitment.applicants set owner_id=id",
  "update recruitment.slots set paused=true",
  "update recruitment.control set settings=settings||'{\"interviewWindows\":{}}'",
  "update recruitment.control set settings=settings||'{\"mode\":\"paused\"}'",
]
it.each([...receiptChanges,
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'",
  "update whatsapp_messages set status='failed' where id='form'",
  "update whatsapp_messages set status='failed' where id='ack'",
  "delete from whatsapp_messages where id='ack'",
  "update whatsapp_messages set body='Noted, I will call you',raw=jsonb_set(raw,'{text,body}',to_jsonb('Noted, I will call you'::text)) where id='ack'",
  "update recruitment.applicants set owner_name='Staff'",
  "update recruitment.turns set status='unknown' where inbound_id='request'",
  "update whatsapp_messages set wa_id='other' where id='receipt'",
  "update whatsapp_messages set created_at=(select created_at from whatsapp_messages where id='ack') where id='receipt'",
])('does not queue an unverified staff receipt · %#',async sql=>{
  await staffReceipts()
  await pg.exec(sql)
  expect(await sweep()).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
it.each(receiptChanges)('rechecks staff receipts and the open invitation before sending · %#',async sql=>{
  await staffReceipts()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await current()).toMatchObject({status:null,claimed:null})
  await unchanged()
})
it.each([
  [application,60],[application+'\nPlease cancel my order',600],
  [application.replace('Own vehicle : Yes','Own vehicle : Maybe'),600],
  [application+'\nCan you call me?',600],
] as const)('leaves recent or ambiguous staff receipt exchanges alone · %#',async(body,age)=>{
  await staffReceipts(body,age)
  expect(await sweep()).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

const missingTown=application.replace('Quatre Bornes','25 years old')
const townQuestion='Thanks for the details. Which town or village do you live in?'
it('asks for the missing town once when the second line is an age',async()=>{
  await staffReceipts(missingTown)
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,townQuestion)
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it('continues a verified town answer after staff receipts with the open invitation only',async()=>{
  const offer=await staffReceipts(missingTown)
  const now=Math.floor(Date.now()/1000)
  const at=(age:number)=>new Date((now-age)*1000)
  for (const [mid,text,age,out] of [['town-question',townQuestion,450,true],['town','Quatre Bornes',180,false]] as const) {
    const raw={type:'text',id:mid,text:{body:text},timestamp:String(now-age),...(out?{to:contact}:{from:contact}),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,null,'text',$8,null)",
      [owner,contact,mid,out?'out':'in',text,at(age),raw,out?'delivered':null])
  }
  await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id='town-question',claimed=$2,sent_at=$3
    where inbound_id='latest'`,[townQuestion,at(451),at(449)])
  await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body) values('whatsapp','town',$1,$2,'Quatre Bornes')",[id,at(180)])
  await sweep()
  await deliver(id,{inbound:'town'})
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining(offer))
  expect(await sweep()).toEqual([])
  await deliver(id,{inbound:'town'})
  expect(mocks.send).toHaveBeenCalledTimes(1)
  await unchanged()
})

const localSend={localSend:true,_inbox:{contentSource:'send',provisionalTimestamp:true,receiptOnly:false}}
it('checks a recovered registered ad and locally sent staff receipts before offering the interview once',async()=>{
  const offer=await staffReceipts()
  await pg.query("update whatsapp_messages set raw=$1::jsonb where direction='out'",[localSend])
  await pg.query("update whatsapp_messages set type='unsupported',raw=raw||$1::jsonb where id='request'",[
    {errors:[{code:131060}],unsupported:{type:'unknown',raw_type:'unknown'}}])
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='request'",[attachmentHold])
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining(offer))
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  await unchanged()
})

async function repeatGreeting() {
  const now=Math.floor(Date.now()/1000)
  const greeting='Hello! Can I get more info on this?'
  const question='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
  await pg.exec(`truncate recruitment.turns,whatsapp_messages;
    update recruitment.control set mode_since=now()-interval '4 hours', settings=settings||'{"adIds":["101","102"]}'::jsonb`)
  for (const [mid,body,age] of [['request',greeting,11100],['prompt',question,11080],
    ['interest','je suis intereC',10930],['places','floreal curepipe',10915],
    ['vehicle',"oui j'ai une moto",10900],['latest',greeting,580]] as const) {
    const out=mid==='prompt', ad=mid==='request'||mid==='latest'
    const raw=out?localSend:{type:'text',id:mid,text:{body},from:contact,timestamp:String(now-age),
      ...(ad?{referral:{source_type:'ad',source_id:'101'}}:{}),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,$8,'text',$9,null)",
      [owner,contact,mid,out?'out':'in',body,new Date((now-age)*1000),raw,ad?'101':null,out?'delivered':null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages where direction='in'`,[id])
  await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id='prompt',claimed=received+interval '17 seconds',
    sent_at=received+interval '21 seconds' where inbound_id='request'`,[question])
}
it('asks one French home question after three answers and the same repeated job ad',async()=>{
  await repeatGreeting()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/moto.*(?:ville|village).*\?/iu))
  expect(mocks.send.mock.calls[0][2]).not.toMatch(/flor[ée]al|curepipe|entretien|confirm[ée] pour/i)
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it('blocks a change to a different registered ad before sending a home clarification',async()=>{
  await repeatGreeting()
  await queue()
  await pg.exec(`update whatsapp_messages set ad_id='102',raw=jsonb_set(raw,'{referral,source_id}','"102"') where id='latest'`)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})


const acceptedWithCertificate="Yes. I don't have certificate of character. YES I WILL ATTEND"
async function prepareInterview() {
  const start=new Date(Date.now()+86400000)
  start.setUTCHours(6,0,0,0)
  const slot={id:'eeeeeeee-1111-4111-8111-111111111113',start:start.toISOString(),capacity:1,booked:0,
    end:new Date(+start+7200000).toISOString(),autoInvite:true,paused:false}
  await pg.query('insert into recruitment.slots(id,starts,capacity) values($1,$2,1)',[slot.id,slot.start])
  await pg.query('update recruitment.control set settings=settings||$1::jsonb',[
    {interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true}}}])
  await setup(applicationReceipt(true,'en',slot,'Test office'),acceptedWithCertificate)
  await pg.query("update whatsapp_messages set raw=$1::jsonb where direction='out'",[localSend])
  return slot
}
it('books an explicitly accepted live offer once and explains that the certificate may follow',async()=>{
  const slot=await prepareInterview()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('apply for your Certificate of Character'))
  expect(mocks.send.mock.calls[0][2]).toContain('10:00–12:00')
  expect((await desk()).applicants[0]).toMatchObject({stage:'scheduled',slotId:slot.id})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
})
it.each(["update recruitment.slots set paused=true",
  "update recruitment.applicants set owner_id=id",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set body='Actually no' where id='latest'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'extra','out','Different time',now(),'{}',null,'text','read',null from whatsapp_messages where id='prompt'"
])('rechecks certificate acceptance before sending and booking · %#',async sql=>{
  await prepareInterview()
  expect(await sweep()).toHaveLength(1)
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

async function repeatedTuesday(answer='Yes I can attend on Tuesday') {
  const slot=await prepareInterview()
  const tuesday=new Date(slot.start)
  tuesday.setUTCDate(tuesday.getUTCDate()+(9-tuesday.getUTCDay())%7)
  slot.start=tuesday.toISOString()
  slot.end=new Date(+tuesday+7200000).toISOString()
  await pg.query('update recruitment.slots set starts=$1',[slot.start])
  await pg.query('update recruitment.control set settings=settings||$1::jsonb',[
    {interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true}}}])
  const suffix='\n\n'+invitation(slot,'Test office','en')
  await setup('Thanks for completing the rider application.'+suffix,answer)
  const repeat='Just to make sure I have the right date, please reply YES on its own to the invitation below. Nothing has been booked yet.'+suffix
  const stamp=Math.floor(Date.now()/1000)-1110
  const body='Yes I can'
  const raw={type:'text',id:'initial',from:contact,text:{body},timestamp:String(stamp),
    _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
  await pg.query("insert into whatsapp_messages values ($1,$2,'initial','in',$3,$4,$5,null,'text',null,null),($1,$2,'repeat','out',$6,$7,$8,null,'text','read',null)",
    [owner,contact,body,new Date(stamp*1000),raw,repeat,new Date((stamp+100)*1000),localSend])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reply,status,outbound_id,claimed,sent_at)
    values ('whatsapp','initial',$1,$2,$3,$4,'sent','repeat',$5,$6)`,[id,new Date(stamp*1000),body,repeat,
      new Date((stamp+99)*1000),new Date((stamp+101)*1000)])
  return slot
}
it('books only the repeated Tuesday window on explicit, matching weekday consent after a previous check',async()=>{
  const slot=await repeatedTuesday()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('interview is confirmed for Tuesday'))
  expect((await desk()).applicants[0]).toMatchObject({stage:'scheduled',slotId:slot.id})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledTimes(1)
})
it.each(['Yes I can attend on Monday','Yes I can attend on Tuesday?','Yes I can attend on Tuesday after 2 pm',
  'Yes I can attend on Tuesday if free','I cannot attend on Tuesday','Yes I can'])('never books ambiguous weekday answers · %#',async text=>{
  await repeatedTuesday(text)
  await sweep()
  await run()
  await unchanged()
})
it.each(["update recruitment.slots set paused=true",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set body='Wrong time' where id='repeat'",
  "update whatsapp_messages set body='No' where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"id\":\"prompt\"}}' where id='latest'",
  "update recruitment.applicants set owner_id=id",
  "update recruitment.control set settings=settings||'{\"location\":\"Other office\"}'"
])('rechecks the weekday reply against the source conversation and calendar · %#',async sql=>{
  await repeatedTuesday()
  expect(await sweep()).toHaveLength(1)
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
it('does not choose between two active windows on the same weekday',async()=>{
  const slot=await repeatedTuesday()
  expect(await sweep()).toHaveLength(1)
  const next={...slot,id:'eeeeeeee-1111-4111-8111-111111111114',start:new Date(Date.parse(slot.start)+14400000).toISOString(),end:new Date(Date.parse(slot.end)+14400000).toISOString()}
  await pg.query('insert into recruitment.slots(id,starts,capacity) values($1,$2,1)',[next.id,next.start])
  await pg.query('update recruitment.control set settings=settings||$1::jsonb',[
    {interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true},[next.id]:{end:next.end,autoInvite:true}}}])
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

async function repeatedTuesdayPair(gap=358) {
  const slot=await repeatedTuesday()
  await pg.query("update recruitment.turns set inbound_id='dated' where inbound_id='latest'")
  await pg.query("update whatsapp_messages set id='dated',raw=raw||'{\"id\":\"dated\"}' where id='latest'")
  const now=Math.floor(Date.now()/1000)
  for (const [mid,body,age] of [['vehicle','Yes I hv my own vehicle',1208],['latest','YES',900-gap]] as const) {
    const raw={type:'text',id:mid,from:contact,text:{body},timestamp:String(now-age),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,'in',$4,$5,$6,null,'text',null,null)",
      [owner,contact,mid,body,new Date((now-age)*1000),raw])
    await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason) values ('whatsapp',$1,$2,$3,$4,$5)",
      [mid,id,new Date((now-age)*1000),body,mid==='latest'?CHECKED:null])
  }
  await pg.exec(`update whatsapp_messages set body='Am from Rosehill',raw=jsonb_set(raw,'{text,body}','"Am from Rosehill"') where id='request';
    update recruitment.turns set body='Am from Rosehill' where inbound_id='request'`)
  return slot
}
it('verifies a matching weekday then YES 358 seconds later against both tracked invitations',async()=>{
  const slot=await repeatedTuesdayPair()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('interview is confirmed for Tuesday'))
  expect((await desk()).applicants[0]).toMatchObject({stage:'scheduled',slotId:slot.id})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledTimes(1)
})
it.each(["update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set body='Different invitation' where id='repeat'",
  "update whatsapp_messages set body='No' where id='dated'",
  "update whatsapp_messages set body='YES?' where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"id\":\"repeat\"}}' where id='dated'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"id\":\"repeat\"}}' where id='latest'",
  "update recruitment.slots set paused=true",
  "insert into whatsapp_messages select phone_number_id,wa_id,'extra','out','Wait',created_at+interval '1 second','{}',null,'text','read',null from whatsapp_messages where id='dated'"
])('rechecks both weekday answers and both invitations under the claim lock · %#',async sql=>{
  await repeatedTuesdayPair()
  expect(await sweep()).toHaveLength(1)
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

it('keeps the weekday exception limited to the verified pair within ten minutes',async()=>{
  await repeatedTuesdayPair(601)
  await sweep()
  await run()
  await unchanged()
})

it('keeps a split later-time request waiting for a real second window and offers it once without booking',async()=>{
  const slot=await prepareInterview()
  await setup(applicationReceipt(true,'en',slot,'Test office'),'As I am not available in the time frame provided')
  const stamp=Math.floor(Date.now()/1000)-1100
  const body='A bit later please'
  const raw={type:'text',id:'earlier',from:contact,text:{body},timestamp:String(stamp),
    _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
  await pg.query("insert into whatsapp_messages values ($1,$2,'earlier','in',$3,$4,$5,null,'text',null,null)",[owner,contact,body,new Date(stamp*1000),raw])
  await pg.query("insert into recruitment.turns(channel,inbound_id,applicant_id,received,body) values ('whatsapp','earlier',$1,$2,$3)",[id,new Date(stamp*1000),body])
  expect(await sweep()).toEqual([])
  expect((await desk()).applicants[0].reason).toContain('Later interview time')
  const next={...slot,id:'eeeeeeee-1111-4111-8111-111111111114',start:new Date(Date.parse(slot.start)+14400000).toISOString(),end:new Date(Date.parse(slot.end)+14400000).toISOString()}
  await pg.query('insert into recruitment.slots(id,starts,capacity) values($1,$2,1)',[next.id,next.start])
  await pg.query('update recruitment.control set settings=settings||$1::jsonb',[
    {interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true},[next.id]:{end:next.end,autoInvite:true}}}])
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining(invitation(next,'Test office','en')))
  expect(await sweep()).toEqual([])
  await unchanged()
})

async function formWithQuote() {
  await staffReceipts(missingTown)
  await pg.query("update whatsapp_messages set raw=$1::jsonb where direction='out'",[localSend])
  await pg.query("update whatsapp_messages set type='unsupported' where id='request'")
  await pg.query("update whatsapp_messages set raw=raw||$1::jsonb where id='latest'",[
    {context:{id:'form',from:'23050002222'}}])
  await pg.query("update recruitment.turns set reason=$1",[attachmentHold])
}
it('continues an exact quoted form after locally sent staff acknowledgements once, even with a recovered greeting',async()=>{
  await formWithQuote()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,townQuestion)
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each([
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"receipt\"') where id='latest'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,from}','\"23051111111\"') where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"id\":\"form\",\"from\":\"23050002222\",\"forwarded\":true}}' where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"timestamp\":\"1\"}' where id='request'",
  "update whatsapp_messages set raw=raw||'{\"errors\":[{\"code\":400}]}' where id='request'",
  "update whatsapp_messages set raw=raw||'{\"document\":{}}' where id='request'",
  "update whatsapp_messages set raw=raw||'{\"image\":{}}' where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='latest'",
  "update recruitment.turns set restricted=true where inbound_id='latest'",
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'",
  "update whatsapp_messages set status='failed' where id='ack'",
  "update recruitment.applicants set owner_name='Staff'",
])('re-verifies the original ad, quoted questionnaire and staff receipts at reservation · %#',async sql=>{
  await formWithQuote()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
const orderedForm=['Alex Example','25 yrs','Port Louis','51111111','Car','Yes','EK9','Yes','No','Part Time','Any time']
it('understands a separate home and age in the complete sequence of staff fields',async()=>{
  await staffReceipts(orderedForm.join('\n'))
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.send.mock.calls[0][2]).not.toMatch(/Alex|51111111|EK9|confirmed your visit/)
  expect(await sweep()).toEqual([])
  await unchanged()
})
it.each([[1,'Port Louis'],[2,'25 yrs'],[3,'555'],[4,'Expired'],[5,'No'],[6,'Please call'],[9,'Can you call me'],[10,'Stop']] as const)(
  'does not infer an answer from missing or conflicting fields · %#',async(i,v)=>{
    const lines=[...orderedForm]
    lines[i]=v
    await staffReceipts(lines.join('\n'))
    expect(await sweep()).toEqual([])
    expect(mocks.send).not.toHaveBeenCalled()
    await unchanged()
  })

it('verifies a merged ad placeholder from the retained native text and exact registered source only',async()=>{
  await staffReceipts(missingTown)
  await pg.query("update whatsapp_messages set raw=$1::jsonb where direction='out'",[localSend])
  await pg.query("update whatsapp_messages set type='unsupported',raw=raw||$1::jsonb where id='request'",[
    {type:'unsupported',errors:[{code:131060}],unsupported:{type:'unknown',raw_type:'unknown'}}])
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='request'",[attachmentHold])
  await queue()
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{referral,source_id}','\"another-ad\"') where id='request'")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

async function duplicateGreeting() {
  await staffReceipts(missingTown)
  await pg.query("update whatsapp_messages set raw=$1::jsonb where direction='out'",[localSend])
  await pg.query(`update whatsapp_messages set type='unsupported',
    raw=raw||$1::jsonb||jsonb_build_object('timestamp',(extract(epoch from created_at)::bigint+1)::text)
    where id='request'`,[{errors:[{code:131060}],unsupported:{type:'unknown',raw_type:'unknown'},imported:false}])
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='request'",[attachmentHold])
}
it('can verify a duplicate provider greeting without using it for an application answer',async()=>{
  await duplicateGreeting()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,townQuestion)
  expect(await sweep()).toEqual([])
  await unchanged()
})
it.each([
  "update whatsapp_messages set raw=raw||'{\"imported\":true}' where id='request'",
  "update whatsapp_messages set raw=raw||'{\"forwarded\":true}' where id='request'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='request'",
  "update whatsapp_messages set raw=raw||'{\"image\":{}}' where id='request'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{_inbox,importObservation}','{}') where id='request'",
  "update whatsapp_messages set raw=raw-'unsupported' where id='request'",
  "update whatsapp_messages set raw=raw||jsonb_build_object('timestamp',(extract(epoch from created_at)::bigint+61)::text) where id='request'",
  "update whatsapp_messages set raw=raw||jsonb_build_object('timestamp',(extract(epoch from created_at)::bigint+1)::text) where id='latest'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{referral,source_id}','\"wrong\"') where id='request'",
])('never applies duplicate greeting handling to an unverified message · %#',async sql=>{
  await duplicateGreeting()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

async function sameSecondWorkQuestion(reverse=false,question='Part time job on weekend if po') {
  await pg.exec(`truncate recruitment.turns,whatsapp_messages;
    update recruitment.control set settings=settings||'{"adIds":["101"]}'::jsonb`)
  const now=Math.floor(Date.now()/1000)-500
  for(const ad of [true,false]) {
    const mid=ad===reverse?'latest':'first'
    const body=ad?'Hello! Can I get more info on this?':question
    const raw={type:'text',id:mid,text:{body},from:contact,timestamp:String(now),
      ...(ad?{referral:{source_type:'ad',source_id:'101'}}:{}),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,'in',$4,$5,$6,$7,'text',null,null)",
      [owner,contact,mid,body,new Date(now*1000),raw,ad?'101':null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages`,[id])
}
it.each([true,false])('answers a simultaneous registered greeting and weekend work question once, reverse %s',async reverse=>{
  await sameSecondWorkQuestion(reverse)
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible'})
  await queue()
  expect((await desk()).applicants[0].replyState).toBe('queued')
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/part-time and full-time.*Saturday, Sunday.*08:00–12:00/))
  expect((await current())).toMatchObject({status:'sent',reason:null})
  await run()
  expect(await sweep()).toEqual([])
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each(['Yes','Part time','Stop','Cancel my order','Part time job on weekend if po and order please','Can I book an interview?'])(
  'never infers consent or context from an unrelated tied reply %s',async text=>{
    await sameSecondWorkQuestion(false,text)
    expect(await sweep()).toEqual([])
    await run()
    expect(mocks.send).not.toHaveBeenCalled()
    await unchanged()
  })
it.each([
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'",
  "update recruitment.applicants set owner_name='Staff'",
  "update whatsapp_messages set body='Stop' where id='first'",
  "update whatsapp_messages set type='document' where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"id\":\"x\"}}' where id='latest'",
  "update recruitment.turns set restricted=true where inbound_id='first'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'third','out','Answered already',now(),'{}',null,'text','sent',null from whatsapp_messages limit 1",
  "insert into whatsapp_messages select phone_number_id,wa_id,'third','in','Yes',created_at,'{}',null,'text',null,null from whatsapp_messages limit 1"
])('rechecks both original messages before sending an answer to a tied work enquiry %s',async sql=>{
  await sameSecondWorkQuestion()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
it('keeps simultaneous full-time hiring questions separate from part-time scheduling',async()=>{
  await sameSecondWorkQuestion(true,'Do you hire full-time riders?')
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/full-time and part-time.*own vehicle/))
  expect(mocks.send.mock.calls[0][2]).not.toMatch(/Saturday|Sunday|shift|appointment|interview/i)
  await unchanged()
})

async function eveningAvailability() {
  await pg.exec(`truncate recruitment.turns,whatsapp_messages;
    update recruitment.control set settings=settings||'{"adIds":["101"]}'::jsonb`)
  const now=Math.floor(Date.now()/1000)
  const hours='Thanks for asking about the delivery job. Shift times haven’t been confirmed. What hours would work for you, and which town or village do you live in?'
  for (const [mid,body,age] of [['ad','Hello! Can I get more info on this?',1291],['inquiry','What are your shifts?',1290],
    ['sent',hours,1200],['town','I live in port louis',480],['time','Am available from 5.30 pm to 12.00 am',450],
    ['latest','Everyday',442]] as const) {
    const out=mid==='sent', merged=mid==='inquiry'||mid==='ad'
    const raw=out?{}:{type:'text',id:mid,from:contact,text:{body},timestamp:String(now-age),
      ...(merged?{errors:[{code:131060}],unsupported:{type:'unknown',raw_type:'unknown'}}:{}),
      ...(mid==='ad'?{referral:{source_type:'ad',source_id:'101'}}:{}),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query('insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null)',
      [owner,contact,mid,out?'out':'in',body,new Date((now-age)*1000),raw,mid==='ad'?'101':null,merged?'unsupported':'text',out?'read':null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages where direction='in'`,[id])
  await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id='sent',claimed=received+interval '89 seconds',
    sent_at=received+interval '91 seconds' where inbound_id='inquiry'`,[hours])
}
it('rechecks all three separate availability replies after a verified duplicate WhatsApp greeting and question',async()=>{
  await eveningAvailability()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/can’t promise evening shifts.*own vehicle/))
  await unchanged()
})
it('holds the split schedule if a message was removed before the worker claimed it',async()=>{
  await eveningAvailability()
  await queue()
  await pg.exec("delete from whatsapp_messages where id='time'")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

it('uses a verified duplicate shift enquiry only for the matching non-booking response',async()=>{
  await eveningAvailability()
  await pg.query("update whatsapp_messages set raw=$1 where id='sent'",[localSend])
  await pg.exec(`update whatsapp_messages set raw=raw||'{"imported":false}'::jsonb||
    jsonb_build_object('timestamp',(extract(epoch from created_at)::bigint+1)::text) where id in ('ad','inquiry');
    update whatsapp_messages set raw=raw||'{"type":"unsupported"}'::jsonb where id='inquiry'`)
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/can’t promise evening shifts.*own vehicle/))
  await unchanged()
})

const shortApplication=['Example Person','30','Example Village','Car','Yes','SUV','Driving experience','Yes','Part time','Immediately'].join('\n')
it.each([false,true])('clarifies an informal application after verified acknowledgements, combined %s',async combined=>{
  await staffReceipts(shortApplication)
  if (combined) await pg.exec(`delete from whatsapp_messages where id='ack';
    update whatsapp_messages set body='Noted, will get back to you', raw=jsonb_set(raw,'{text,body}','"Noted, will get back to you"')
    where id='receipt'`)
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible'})
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,'Thanks for your application. Is your driving licence currently valid?')
  await pg.query(`insert into whatsapp_messages
    select $1,$2,outbound_id,'out',reply,sent_at,$3,null,'text','read',null
    from recruitment.turns where inbound_id='latest'`,[owner,contact,localSend])
  expect((await desk()).applicants[0].replyState).toBe('answered')
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  await unchanged()
})
it.each([
  "update whatsapp_messages set body='Stop' where id='latest'",
  "update whatsapp_messages set status='sent' where id='ack'",
  "update whatsapp_messages set status='failed' where id='receipt'",
  "delete from whatsapp_messages where id='form'",
  "update recruitment.turns set status='unknown' where inbound_id='request'",
  "update recruitment.applicants set owner_name='Agent'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'",
  "update whatsapp_messages set raw=raw||'{\"forwarded\":true}' where id='latest'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'newer','in','Stop',now(),raw,null,'text',null,null from whatsapp_messages where id='latest'",
])('rechecks staff acknowledgements, changed form and ownership before a clarification · %#',async sql=>{
  await staffReceipts(shortApplication)
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
it.each(['No longer interested','Please cancel my order','Call me tomorrow','Can I attend?','Do not contact me'])('protects unrelated or sensitive text in an application · %#',async text=>{
  await staffReceipts(shortApplication.replace('Driving experience',text))
  expect(await sweep()).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
})
async function editedAnswer() {
  await setup('Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?',
    'Part time work. My driving licence is valid',attachmentHold)
  await pg.query("update whatsapp_messages set raw=$1 where id='prompt'",[localSend])
  await pg.exec(`update whatsapp_messages set id='answer',raw=jsonb_set(raw,'{id}','"answer"') where id='latest';
    update recruitment.turns set inbound_id='answer',reason=null where inbound_id='latest';
    insert into whatsapp_messages
    select phone_number_id,wa_id,'latest','in',null,created_at+interval '10 seconds',
      jsonb_build_object('type','edit','id','latest','from',wa_id,'timestamp',(extract(epoch from created_at)::int+10)::text,
      '_inbox',raw->'_inbox','edit',jsonb_build_object('original_message_id','answer',
      'message',jsonb_build_object('type','text','text',jsonb_build_object('body','Part time work. My driving license is valid')))),
      null,'edit',null,null from whatsapp_messages where id='answer'`)
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'whatsapp',id,$1,created_at,'[Attachment]',$2 from whatsapp_messages where id='latest'`,[id,attachmentHold])
}
it('asks for available hours once after a verified spelling correction',async()=>{
  await editedAnswer()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/Which days and times/))
  await unchanged()
})
it.each([
  "update whatsapp_messages set raw=jsonb_set(raw,'{edit,original_message_id}','\"request\"') where id='latest'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{edit,message,text,body}','\"Not interested\"') where id='latest'",
  "update whatsapp_messages set status='failed' where id='prompt'",
])('protects mismatched or changed edits · %#',async sql=>{
  await editedAnswer()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})

async function adPhoto(){
  await staffReceipts()
  await pg.exec(`delete from whatsapp_messages where direction='out';
    update whatsapp_messages set created_at=created_at+interval '570 seconds',
      raw=jsonb_set(raw,'{timestamp}',to_jsonb((extract(epoch from created_at)::int+570)::text)) where id='request';
    update recruitment.turns set received=received+interval '570 seconds' where inbound_id='request';
    update whatsapp_messages set type='image',media_id='file',body=null,
      raw=(raw-'text')||'{"type":"image","image":{"id":"file"}}' where id='latest'`)
  await pg.query("update recruitment.turns set reason=$1,body='[Attachment]' where inbound_id='latest'",[attachmentHold])
}
it('clarifies a captionless photo only after verifying the exact job ad, once',async()=>{
  await adPhoto()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/type your question about rider recruitment/))
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each([
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{image,caption}','\"Delivery problem\"') where id='latest'",
  "update whatsapp_messages set media_id=null where id='latest'",
  "update recruitment.applicants set owner_name='Agent'",
  "update whatsapp_messages set raw=raw||'{\"forwarded\":true}' where id='latest'",
])('protects unverified media, changed ads and takeovers · %#',async sql=>{
  await adPhoto()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})

async function photoLicenceReply(yes:string) {
  const question='Thanks for the photo. Could you confirm in text whether you have a valid driving licence? No licence photo is needed.'
  const ask='Do you have a valid driving licence, and are you looking for full-time or part-time delivery work?'
  await setup(ask,yes,attachmentHold)
  await pg.query("update whatsapp_messages set raw=$1 where id='prompt'",[localSend])
  const now=Math.floor(Date.now()/1000)
  const pref='Part time to start'
  const meta={contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}
  for(const [mid,body,age,type] of [['pref',pref,1100,'text'],['photo',null,1060,'image'],['sent',question,1000,'text']] as const) {
    const raw=mid==='sent'?localSend:{id:mid,type,from:contact,timestamp:String(now-age),_inbox:meta,
      ...(type==='image'?{image:{id:'file'}}:{text:{body}})}
    await pg.query('insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,null,$8,$9,$10)',
      [owner,contact,mid,mid==='sent'?'out':'in',body,new Date((now-age)*1000),raw,type,mid==='sent'?'read':null,type==='image'?'file':null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,coalesce(body,'[Attachment]') from whatsapp_messages where id in ('photo','pref')`,[id])
  await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id='sent',claimed=received+interval '58 seconds',
    sent_at=received+interval '62 seconds' where inbound_id='photo'`,[question])
}
it.each(['Yes I’ve','Yes, I have.','Yes I do', 'Yes'])('carries on from the licence clarification after a photo · %#',async yes=>{
  await photoLicenceReply(yes)
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/Which days and times/))
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
})
it.each(['Yes but it expired','No','Yes, can I change my order?', 'I have a learner licence', 'Stop'])('never infers a licence from a different answer · %#',async text=>{
  await photoLicenceReply(text)
  expect(await sweep()).toEqual([])
  await unchanged()
})
it.each([
  "update whatsapp_messages set raw=jsonb_set(raw,'{image,caption}','\"Stop\"') where id='photo'",
  "update whatsapp_messages set status='failed' where id='sent'",
  "update whatsapp_messages set body='different' where id='pref'",
  "update recruitment.applicants set owner_name='Agent'",
])('requires the original messages and ownership again for a licence clarification · %#',async sql=>{
  await photoLicenceReply('Yes I’ve')
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})
const experience='Previous Delivery Experience: '+('local deliveries '.repeat(7)).trim()
const longerForm=['Example Person','Example Village','51111111','Car licence','Own vehicle: Yes','Car',
  experience,'Not employed at the moment','Full time availability'].join('\n')
it.each(['Not employed at the moment','Currently working but not employed'])('allows a strict employment field after a quoted receipt · %#',async line=>{
  await staffReceipts(longerForm.replace('Not employed at the moment',line))
  await pg.query("update whatsapp_messages set raw=raw||$1::jsonb where id='receipt'",[{context:{from:contact,id:'latest'}}])
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('currently valid?'))
  await unchanged()
})
it.each(['Not interested','Currently working but not employed. Do not contact','Not employed at the moment\nNot available','Not applying'])('keeps other negations protected · %#',async line=>{
  await staffReceipts(longerForm.replace('Not employed at the moment',line))
  expect(await sweep()).toEqual([])
})
it('rejects a quote for a different turn even with a delivery receipt',async()=>{
  await staffReceipts(longerForm)
  await pg.query("update whatsapp_messages set raw=raw||$1::jsonb where id='receipt'",[{context:{from:contact,id:'request'}}])
  expect(await sweep()).toEqual([])
})

async function splitAvailability(){
  await setup('Thanks for the details. Which town or village do you live in? Do you have a valid driving licence?',
    'Am in the south Example Village',CHECKED)
  await pg.query("update whatsapp_messages set raw=$1 where id='prompt'",[localSend])
  const now=Math.floor(Date.now()/1000)
  const meta={contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}
  for (const [mid,body,age] of [['question','Can it be part time',1100],['licence','I do have a valid licence',1090],
      ['year','Since 2000',1050],['correction',null,1040]] as const) {
    const type=body?'text':'edit'
    const raw={id:mid,type,from:contact,timestamp:String(now-age),_inbox:meta,
      ...(body?{text:{body}}:{edit:{original_message_id:'year',message:{type:'text',text:{body:'Since 2001'}}}})}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,'in',$4,$5,$6,null,$7,null,null)",
      [owner,contact,mid,body,new Date((now-age)*1000),raw,type])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'whatsapp',id,$1,created_at,coalesce(body,'[Attachment]'),case when body is null then $2 end
    from whatsapp_messages where id in ('question','licence','year','correction')`,[id,attachmentHold])
}
it('answers a part-time question before a licence year correction and separate town',async()=>{
  await splitAvailability()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/apply for part-time.*days and times/))
  await unchanged()
})
it('a changed year edit is not reused for a split work question',async()=>{
  await splitAvailability()
  await queue()
  await pg.exec(`update whatsapp_messages set raw=jsonb_set(raw,'{edit,message,text,body}','"Cancel my order"') where id='correction'`)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})

async function interviewInterest(text:string) {
  const ask='Thanks for the details. Do you have a valid driving licence?'
  const question='Thanks for confirming your licence and availability. Would you like to attend an interview for the delivery role?'
  await setup(ask,text,CHECKED)
  await pg.query("update whatsapp_messages set raw=$1 where id='prompt'",[localSend])
  const now=Math.floor(Date.now()/1000)
  const slot={id:'eeeeeeee-1111-4111-8111-111111111112',start:new Date((now+86400)*1000).toISOString(),
    end:new Date((now+93600)*1000).toISOString(),capacity:1,booked:0,autoInvite:true,paused:false}
  await pg.query('insert into recruitment.slots(id,starts,capacity) values($1,$2,1)',[slot.id,slot.start])
  await pg.query('update recruitment.control set settings=settings||$1::jsonb',[
    {interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true}}}])
  const meta={contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}
  for(const [mid,body,age] of [['hours','I am free almost everyday as from 17 00',1100],['licence','Yessss',1060],['sent',question,1000]] as const) {
    const raw=mid==='sent'?localSend:{id:mid,type:'text',from:contact,timestamp:String(now-age),_inbox:meta,
      text:{body},...(mid==='licence'?{context:{from:'23050002222',id:'prompt'}}:{})}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,null,'text',$8,null)",
      [owner,contact,mid,mid==='sent'?'out':'in',body,new Date((now-age)*1000),raw,mid==='sent'?'read':null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages where id in ('hours','licence')`,[id])
  await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id='sent',claimed=received+interval '58 seconds',
    sent_at=received+interval '62 seconds' where inbound_id='licence'`,[question])
  return invitation(slot,'Test office','en')
}
it('a yes to interview interest only offers a specific live window, never books it',async()=>{
  const offer=await interviewInterest('Yes')
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,offer)
  await unchanged()
})
it('withdrawn window after a yes to interest prevents the invitation',async()=>{
  await interviewInterest('Yes')
  await queue()
  await pg.exec("update recruitment.slots set paused=true")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

it('carries the verified vehicle correction forward to the licence question only',async()=>{
  await editedAnswer()
  const clarify='Just to make sure I understood, would you use your own vehicle for deliveries?'
  await pg.query("update whatsapp_messages set body=$1 where id='prompt'",[prompt])
  await pg.query("update recruitment.turns set reply=$1 where inbound_id='request'",[prompt])
  await pg.exec(`update whatsapp_messages set body='Ted',raw=jsonb_set(raw,'{text,body}','"Ted"') where id='answer';
    update recruitment.turns set body='Ted' where inbound_id='answer';
    update whatsapp_messages set id='edit',raw=jsonb_set(jsonb_set(raw,'{id}','"edit"'),'{edit,message,text,body}','"Tes"') where id='latest'`)
  await pg.query(`update recruitment.turns set inbound_id='edit',status='sent',reason=null,reply=$1,outbound_id='clarify',
    claimed=received+interval '15 seconds',sent_at=received+interval '20 seconds' where inbound_id='latest'`,[clarify])
  await pg.query(`insert into whatsapp_messages select $1,$2,outbound_id,'out',reply,sent_at,$3,null,'text','read',null
    from recruitment.turns where inbound_id='edit'`,[owner,contact,localSend])
  await pg.exec(`insert into whatsapp_messages
    select phone_number_id,wa_id,'latest','in','Yes',created_at+interval '60 seconds',
      raw||jsonb_build_object('id','latest','text',jsonb_build_object('body','Yes'),
        'timestamp',(extract(epoch from created_at)::int+60)::text),null,'text',null,null from whatsapp_messages where id='answer'`)
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'whatsapp',id,$1,created_at,body,$2 from whatsapp_messages where id='latest'`,[id,CHECKED])
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/valid driving licence/))
  await unchanged()
})
async function verifiedRegionPrompt() {
  const offer=await staffReceipts(longerForm)
  const body='Yes do have a valid driving license\nFull time'
  await pg.query(`insert into whatsapp_messages
    select phone_number_id,wa_id,'valid','in',$1,created_at+interval '20 seconds',
      (raw-'referral')||jsonb_build_object('id','valid','text',jsonb_build_object('body',$1::text),
        'timestamp',(extract(epoch from created_at)::int+20)::text),null,'text',null,null from whatsapp_messages where id='request'`,[body])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages where id='valid'`,[id])
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/Which areas/))
  await pg.query(`insert into whatsapp_messages
    select $1,$2,outbound_id,'out',reply,sent_at,$3,null,'text','read',null
    from recruitment.turns where inbound_id='latest'`,[owner,contact,localSend])
  expect((await desk()).applicants[0].replyState).toBe('answered')
  await unchanged()
  return offer
}
it('avoids repeating a verified licence question and recognises the resulting reply',async()=>{
  await verifiedRegionPrompt()
})

async function regionReply(body:string) {
  const offer=await verifiedRegionPrompt()
  mocks.send.mockReset().mockResolvedValue({id:'invitation'})
  await pg.exec(`update recruitment.turns set inbound_id='details',claimed=now()-interval '400 seconds',
    sent_at=now()-interval '395 seconds' where inbound_id='latest';
    update whatsapp_messages set created_at=now()-interval '397 seconds' where id='accepted-outbound';
    update whatsapp_messages set id='details',raw=jsonb_set(raw,'{id}','"details"') where id='latest'`)
  await pg.query(`insert into whatsapp_messages
    select phone_number_id,wa_id,'latest','in',$1,date_trunc('second',now())-interval '300 seconds',
      (raw-'referral')||jsonb_build_object('id','latest','text',jsonb_build_object('body',$1::text),
        'timestamp',(extract(epoch from date_trunc('second',now()))::int-300)::text),
      null,'text',null,null from whatsapp_messages where id='request'`,[body])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'whatsapp',id,$1,created_at,body from whatsapp_messages where id='latest'`,[id])
  return offer
}
it.each(['Centre in preference','I prefer North and East'])('offers an open interview after a region preference without booking · %s', async body=>{
  const offer=await regionReply(body)
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,offer)
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  await unchanged()
})
it.each(['Centre?','Centre or West','I live in Centre','Yes','Centre but I have an order','Centre, stop'])('protects uncertain region preference · %s',async body=>{
  await regionReply(body)
  expect(await sweep()).toEqual([])
  await unchanged()
})
it.each(["update whatsapp_messages set body='Changed' where id='valid'",
  "update whatsapp_messages set status='failed' where id='receipt'",
  "delete from recruitment.slots",
  "update whatsapp_messages set body='Yes' where id='latest'"])('rechecks region preference before the invitation · %#',async sql=>{
  await regionReply('Centre in preference')
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

const writtenDetails=[
  'Full name: Example Applicant','Age: 30 years old','Residential area: Rose Belle',
  'Contact number: 50000000 / 50000001','Driving license: Car, Taxi, motorcycle (learner), bus (learner)',
  'Type of vehicle: Large family car Example','Previous delivery experience: Freelance driver (parcels)',
  'Employment status: unemployed but working as a freelancer','Availability: Both full time and part time',
  'Earliest starting date: 4th of January 2027',
].join('\n')

async function questionnairePhoto(photoFirst=false) {
  await staffReceipts(writtenDetails)
  await pg.exec("delete from whatsapp_messages where id in ('ack','receipt')")
  if (!photoFirst) {
    await pg.exec(`update whatsapp_messages set id='details',raw=jsonb_set(raw,'{id}','"details"') where id='latest';
      update recruitment.turns set inbound_id='details' where inbound_id='latest'`)
  }
  const mid=photoFirst?'photo':'latest'
  const mediaId='999888777'
  await pg.query(`insert into whatsapp_messages
    select phone_number_id,wa_id,$1,'in',null,created_at+($2::int * interval '1 second'),
      jsonb_build_object('id',$1::text,'type','image','from',wa_id,'_inbox',raw->'_inbox',
        'timestamp',(extract(epoch from created_at)::int+$2::int)::text,
        'image',jsonb_build_object('id',$3::text,'mime_type','image/jpeg')),
      null,'image',null,$3 from whatsapp_messages where id=$4`,
    [mid,photoFirst?-10:10,mediaId,photoFirst?'latest':'details'])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'whatsapp',id,$1,created_at,'[Attachment]',$2 from whatsapp_messages where id=$3`,[id,attachmentHold,mid])
}
it.each(['photo first','photo last','PDF last'])('clarifies only missing facts from the written questionnaire · %s',async order=>{
  await questionnairePhoto(order==='photo first')
  if (order==='PDF last') {
    await pg.exec(`update whatsapp_messages set type='document',body='synthetic-upload.pdf',
      raw=(raw-'image')||jsonb_build_object('type','document','document',
        jsonb_build_object('id',media_id,'filename','synthetic-upload.pdf','mime_type','application/pdf'))
      where id='latest';
      update recruitment.turns set body='synthetic-upload.pdf' where inbound_id='latest'`)
  }
  const applicant=(await desk()).applicants[0]
  expect(applicant.writtenApplication).toEqual({home:'Rose Belle',availability:'both',licence:null,vehicle:null})
  const file=applicant.messages.find(m=>m.eventKind==='file')
  expect(file?.text).toBe('[Attachment]')
  expect(file?.attachmentRef).toBeUndefined()
  expect(applicant).toMatchObject({replyState:'review',aiReview:'eligible'})
  await queue()
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,
    'Thanks for the details. Do you have your own vehicle? Do you have a valid driving licence?')
  expect(await current()).toMatchObject({status:'sent',outbound_id:'accepted-outbound',reason:null})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each([
  "update whatsapp_messages set raw=jsonb_set(raw,'{image,caption}','\"Stop\"') where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='details'",
  "update whatsapp_messages set status='failed' where id='form'",
  "update whatsapp_messages set media_id='998877' where id='latest'",
  "update recruitment.control set settings=settings||'{\"intake\":\"closed\"}'",
  "update recruitment.applicants set owner_name='Agent'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'staff','out','Staff replied',now(),'{}',null,'text','read',null from whatsapp_messages where id='latest'",
])('rechecks the written questionnaire and photo before sending · %#',async sql=>{
  await questionnairePhoto()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it('does not queue a written questionnaire and photo outside the reply window',async()=>{
  await questionnairePhoto()
  await pg.exec(`update recruitment.control set mode_since=now()-interval '2 days';
    update recruitment.turns set received=received-interval '25 hours';
    update whatsapp_messages set created_at=created_at-interval '25 hours',
      raw=jsonb_set(raw,'{timestamp}',to_jsonb(((raw->>'timestamp')::bigint-90000)::text))`)
  expect(await sweep()).toEqual([])
  expect(await transaction(pendingReplies)).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})

it('shows a long, linked WhatsApp form edit as text and does not reuse it as consent',async()=>{
  await editedAnswer()
  await pg.query("update whatsapp_messages set raw=jsonb_set(raw,'{edit,message,text,body}',to_jsonb($1::text)) where id='latest'",[writtenDetails])
  const user=await transaction(db=>readDesk(db,{id:'staff',name:'Admin',role:'admin'}),true)
  const applicant=user.applicants[0]
  expect(applicant.messages.at(-1)).toMatchObject({eventKind:'edit',text:writtenDetails})
  expect(applicant.messages.some(m=>m.attachmentRef)).toBe(false)
  expect(applicant.writtenApplication).toEqual({home:'Rose Belle',availability:'both',licence:null,vehicle:null})
  expect(await sweep()).toEqual([])
  await pg.exec(`update whatsapp_messages set raw=jsonb_set(raw,'{edit,original_message_id}','"missing"') where id='latest'`)
  const broken=(await desk()).applicants[0]
  expect(broken.messages.at(-1)).toMatchObject({eventKind:'edit',text:'Edited message unavailable'})
  expect(broken.writtenApplication).toBeUndefined()
  await unchanged()
})

it('exposes an opaque, message-specific reference only on an admin applicant card',async()=>{
  await questionnairePhoto()
  const user=await transaction(db=>readDesk(db,{id:'staff',name:'Admin',role:'admin'}),true)
  const msgs=user.applicants[0].messages
  expect(msgs.filter(m=>m.attachmentRef)).toHaveLength(1)
  expect(msgs.at(-1)?.attachmentRef).toMatch(/^[a-f0-9]{64}$/)
  expect((await desk()).applicants[0].messages.some(m=>m.attachmentRef)).toBe(false)
  await unchanged()
})

it('checks the exact Messenger page, typed answers and uncaptioned file together',async()=>{
  const page=ownerOf({channel:'messenger',business:'MBM'})
  await pg.exec("truncate recruitment.turns,whatsapp_messages; update recruitment.applicants set channel='messenger'")
  const now=Date.now()
  for (const [mid,body,age] of [
    ['request','I want to apply as a delivery rider',1500],['form',LEGACY_STAFF_FORM,1450],
    ['details',writtenDetails,990],['latest',null,980],
  ] as const) {
    const out=mid==='form',timestamp=now-age*1000
    const files=body?null:[{type:'file',payload:{url:'https://example.invalid/test.pdf'}}]
    const raw={sender:{id:out?page:contact},recipient:{id:out?contact:page},timestamp,
      message:{mid,...(out?{is_echo:true}:{}),...(body?{text:body}:{attachments:files})}}
    await pg.query('insert into messenger_messages values($1,$2,$3,$4,$5,$6,$7,$8)',
      [page,contact,mid,out?'out':'in',body,new Date(timestamp),raw,files?JSON.stringify(files):null])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'messenger',mid,$1,created_at,coalesce(body,'[Attachment]'),case when body is null then $2 end
    from messenger_messages where direction='in'`,[id,attachmentHold])
  expect((await desk()).applicants[0].aiReview).toBe('eligible')
  await queue()
  await pg.exec(`update messenger_messages set raw=jsonb_set(raw,'{recipient,id}','"other-page"') where mid='latest'`)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
  expect((await current()) as {status:unknown}).toMatchObject({status:null})
  await unchanged()
})

const classOnlyResponses=[
  ['Full Name: Example Candidate','Age: 30','Residential area: Sample Town','Contact number: 50000000',
    'Driving Licence: Both (Car & Motorcycle)','Own Vehicle: Yes','Type of Vehicle: Example Car, AB125 (motorcycle)',
    'Previous Delivery Experience: Local deliveries for two years','Currently Employed: Yes',
    'Availability Part-time','Earliest Starting Date: Available to start immediately.'],
  ['Example Candidate','30','Sample Town','Car','Yes','SUV','Example delivery team','Yes','Part time','Anytime'],
  ['Example Candidate','30','12 Sample Lane, Example Town','50000000','Car licence','Don’t have own vehicle',
    'Not employed at the moment','Full time availability'],
  ['Example Candidate','30 years','Sample Town','50000000','Private car license','Own vehicle','Private car',
    'Pizza delivery boy','Yes','Part time','January'],
].map(lines=>lines.join('\n'))

it.each([0,1,2,3])('asks once about licence validity after verified staff receipts and a typed class-only form · %i',async index=>{
  await staffReceipts(classOnlyResponses[index])
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible'})
  await queue()
  expect(await sweep()).toEqual([])
  await run()
  const intro=index===0?'We accept both full-time and part-time applications.':'Thanks for your application.'
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,intro+' Is your driving licence currently valid?')
  expect(await current()).toMatchObject({status:'sent',outbound_id:'accepted-outbound',reason:null})
  await pg.query(`insert into whatsapp_messages
    select $1,$2,outbound_id,'out',reply,sent_at,$3,null,'text','read',null
    from recruitment.turns where inbound_id='latest'`,[owner,contact,localSend])
  expect((await desk()).applicants[0].replyState).toBe('answered')
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each([
  "update whatsapp_messages set status='failed' where id='form'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='latest'",
  "update whatsapp_messages set status='failed' where id='ack'",
  "update whatsapp_messages set body='Will call tomorrow' where id='receipt'",
  "update recruitment.applicants set owner_name='Team'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'stop','in','Stop',now(),'{}',null,'text',null,null from whatsapp_messages where id='latest'",
])('holds a typed class-only form if the staff exchange changes before sending · %#',async sql=>{
  await staffReceipts(classOnlyResponses[1])
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each(['Stop','What is the pay?','Cancel my order','Licence expired'])('protects a mixed typed class-only form · %#',async extra=>{
  await staffReceipts(classOnlyResponses[2]+'\n'+extra)
  expect(await sweep()).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

async function vehicleThenFile(pdf=false){
  const filename=pdf?'example.pdf':'example.docx'
  const mime=pdf?'application/pdf':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  await staffReceipts(filename)
  await pg.exec("delete from whatsapp_messages where id in ('ack','receipt')")
  await pg.query(`update whatsapp_messages set type='document',media_id='888555999',
    raw=(raw-'text')||$1::jsonb where id='latest'`,
    [{type:'document',document:{id:'888555999',mime_type:mime,filename}}])
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='latest'",[attachmentHold])
  const {stamp}=(await pg.query<{stamp:number}>("select extract(epoch from created_at)::int as stamp from whatsapp_messages where id='request'")).rows[0]
  const intro='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
  for(const [mid,body,offset,prior] of [['intro',intro,20,'request'],['town','Yes I have, I live in Rose Belle',40,null],
    ['repeat',prompt,60,'town'],['answer','Yes I have',80,null]] as const){
    const raw=prior?localSend:{type:'text',from:contact,id:mid,timestamp:String(stamp+offset),text:{body},
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,null,'text',$8,null)",
      [owner,contact,mid,prior?'out':'in',body,new Date((stamp+offset)*1000),raw,prior?'read':null])
    if(prior)await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id=$2,
      claimed=received+interval '15 seconds',sent_at=received+interval '21 seconds' where inbound_id=$3`,[body,mid,prior])
    else await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
      select 'whatsapp',id,$1,created_at,body from whatsapp_messages where id=$2`,[id,mid])
  }
}
it.each([false,true])('asks only for licence and work pattern after a verified vehicle conversation and document · PDF %s',async pdf=>{
  await vehicleThenFile(pdf)
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible'})
  await queue()
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,
    'Please reply in text. Do you have a valid driving licence? Are you looking for full-time or part-time work? Please keep personal documents for the interview.')
  expect(await current()).toMatchObject({status:'sent',outbound_id:'accepted-outbound',reason:null})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each([
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'",
  "update whatsapp_messages set status='failed' where id='intro'",
  "update recruitment.turns set outbound_id='different' where inbound_id='town'",
  "update recruitment.turns set status='unknown' where inbound_id='request'",
  "update whatsapp_messages set body='Another prompt' where id='repeat'",
  "update whatsapp_messages set status='failed' where id='form'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{document,caption}','\"Stop\"') where id='latest'",
  "update whatsapp_messages set media_id='999888111' where id='latest'",
  "update recruitment.applicants set owner_name='Team'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'agent','out','Staff reply',now(),'{}',null,'text','read',null from whatsapp_messages where id='latest'",
])('rechecks the verified vehicle conversation and document before claiming · %#',async sql=>{
  await vehicleThenFile(true)
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})
it.each(['Yes I have, I live in Unknown Place','Yes I have, I live in Rose Belle or Curepipe','No','Stop','Yes I have, cancel my order'])(
  'protects an unclear or mixed vehicle conversation and document · %#',async text=>{
    await vehicleThenFile()
    await pg.query("update whatsapp_messages set body=$1,raw=jsonb_set(raw,'{text,body}',to_jsonb($1::text)) where id='town'",[text])
    await pg.query("update recruitment.turns set body=$1 where inbound_id='town'",[text])
    expect(await sweep()).toEqual([])
    expect(mocks.send).not.toHaveBeenCalled()
    await unchanged()
  })

async function questionAfterReceipt(body:string) {
  await staffReceipts()
  vi.stubEnv('BUILD_AT',new Date(Date.now()-600_000).toISOString())
  await pg.exec(`update whatsapp_messages set id='details',raw=jsonb_set(raw,'{id}','"details"') where id='latest';
    update recruitment.turns set inbound_id='details' where inbound_id='latest'`)
  const stamp=Math.floor(Date.now()/1000)-180
  const created_at=new Date(stamp*1000)
  const raw={type:'text',id:'latest',from:contact,text:{body},timestamp:String(stamp),
    _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
  await pg.query("insert into whatsapp_messages values ($1,$2,'latest','in',$3,$4,$5,null,'text',null,null)",
    [owner,contact,body,created_at,raw])
  const verify=()=>transaction(db=>staffEnquiry(db,{channel:'whatsapp',owner,contact,id:'latest',body,created_at,
    previous:'Will get back to you',previous_id:'receipt'}),true)
  const record=()=>pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    select 'whatsapp',id,$1,created_at,body,$2 from whatsapp_messages where id='latest'`,[id,CHECKED])
  return {verify,record}
}

it.each([
  ['Hi, I’m still interested in the rider job',/following up/],
  ['Can I have more details on the job?',/Riders deliver parcels/],
  ['Are there any interview slots available?',/interview calendar/],
] as const)('answers a fresh enquiry after staff receipts once without booking: %s',async(body,pattern)=>{
  const {verify,record}=await questionAfterReceipt(body)
  expect(await verify()).toBe(true)
  await record()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(pattern))
  expect(mocks.send.mock.calls[0][2]).toContain('Is your driving licence currently valid?')
  expect(mocks.send.mock.calls[0][2]).not.toMatch(/Alex|51111111|Toyota|Reply YES|interview is confirmed/)
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})

it.each(['Yes','Interested but cancel my order','More details? Stop','When is the interview? Can I buy one?'])(
  'rejects mixed, ambiguous and opt-out enquiries after staff receipts: %s',async body=>{
    const {verify}=await questionAfterReceipt(body)
    expect(await verify()).toBe(false)
  })

it('checks the build cutoff, original form and staff delivery before and after queueing',async()=>{
  const {verify,record}=await questionAfterReceipt('More details please')
  vi.stubEnv('BUILD_AT',new Date().toISOString())
  expect(await verify()).toBe(false)
  vi.stubEnv('BUILD_AT',new Date(Date.now()-600_000).toISOString())
  await pg.exec("update whatsapp_messages set status='failed' where id='ack'")
  expect(await verify()).toBe(false)
  await pg.exec("update whatsapp_messages set status='delivered' where id='ack'")
  expect(await verify()).toBe(true)
  await record()
  await queue()
  await pg.exec("update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='details'")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

it('ingests a new generic follow-up only with the exact staff receipt and registered recruitment exchange',async()=>{
  await questionAfterReceipt('More details please')
  await pg.exec(`create table messenger_conversations(page_id text,psid text,customer_name text,last_message_at timestamptz);
    create table inbox_ad_clicks(channel text,page_id text,customer_id text,ad_id text,ad_name text,clicked_at timestamptz);
    alter table whatsapp_conversations add column profile_name text,add column last_message_at timestamptz default now();
    alter table whatsapp_messages add column ad_headline text;
    update recruitment.control set installed_at=now()-interval '1 hour',last_scan=now()-interval '5 minutes';`)
  try {
    const scan=()=>transaction(db=>ingest(db))
    await pg.exec("update whatsapp_messages set status='failed' where id='ack'")
    expect(await scan()).toEqual([])
    await pg.exec("update whatsapp_messages set status='delivered' where id='ack'")
    expect(await scan()).toEqual([{id,inbound:'latest'}])
    await run()
    expect(mocks.send).not.toHaveBeenCalled()
    await queue()
    await run()
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('Riders deliver parcels'))
    expect(mocks.model).not.toHaveBeenCalled()
    await unchanged()
  } finally {
    await pg.exec(`drop table messenger_conversations,inbox_ad_clicks;
      alter table whatsapp_conversations drop column profile_name,drop column last_message_at;
      alter table whatsapp_messages drop column ad_headline;`)
  }
})

const partTimeHours='I don’t have confirmed working hours for full-time riders. Part-time availability can be for specific days or times, including weekends. Which days suit you? Would you prefer 8 am to noon or the afternoon?'
it.each([true,false])('recovers verified availability after a real work question once, already checked = %s',async checked=>{
  await setup(partTimeHours,'Sunday afternoon')
  if (!checked) await pg.exec("update recruitment.turns set reason=null where inbound_id='latest'")
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,'Thanks for sharing your availability. Do you have your own vehicle?')
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
})
it('rechecks the native work question at the final claim, even after the queue accepted the reply',async()=>{
  await setup(partTimeHours,'Saturday morning')
  await queue()
  await pg.exec("update whatsapp_messages set body='Can you attend on Tuesday?' where id='prompt'")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})

it.each([false,true])('requires all original weekend answers before proceeding, earlier message changed = %s',async changed=>{
  await setup(partTimeHours,'Sure')
  const now=Math.floor(Date.now()/1000)
  const pairs=[
    ['Part time after 6 pm and weekends free','Thanks for letting us know you’re free after 6 pm and on weekends. I can’t promise evening shifts. For part-time deliveries, which days suit you, Saturday, Sunday or both? Would you prefer 8 am to noon or the afternoon?'],
    ['Saturday','Would you prefer 8 am to noon or the afternoon for those deliveries?'],
    ['Morning','Thanks, I’ve noted your preferred days and times for part-time deliveries. These are preferences. Would you like to continue your rider application?'],
  ]
  for (const [i,[body,reply]] of pairs.entries()) {
    const at=now-1120+60*i, mid='choice-'+i, sent='ask-'+i
    const raw={type:'text',id:mid,from:contact,text:{body},timestamp:String(at),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query(`insert into whatsapp_messages values
      ($1,$2,$3,'in',$4,to_timestamp($5),$6,null,'text',null,null),
      ($1,$2,$7,'out',$8,to_timestamp($5+20),'{}',null,'text','delivered',null)`,
      [owner,contact,mid,body,at,raw,sent,reply])
    await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,status,reply,outbound_id,claimed,sent_at)
      values ('whatsapp',$1,$2,to_timestamp($3),$4,'sent',$5,$6,to_timestamp($3+17),to_timestamp($3+21))`,
      [mid,id,at,body,reply,sent])
  }
  await queue()
  if (changed) await pg.exec("update whatsapp_messages set body='Not available' where id='choice-1'")
  await run()
  if (changed) expect(mocks.send).not.toHaveBeenCalled()
  else expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,'Thanks for confirming. Do you have your own vehicle?')
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})

async function heldInboxFixture(){
  await pg.exec(`alter table whatsapp_conversations add column if not exists last_message_at timestamptz,
      add column if not exists last_inbound_at timestamptz;
    create table if not exists whatsapp_inbox_numbers(phone_number_id text,can_read boolean,can_send boolean);
    create table if not exists inbox_thread_stars(thread_key text);
    create table if not exists inbox_call_outcomes(thread_key text);
    create table if not exists inbox_autopilot_controls(channel text,owner_id text,customer_id text,paused boolean);
    create table if not exists inbox_thread_marks(thread_key text);
    create table if not exists inbox_reply_audits(thread_key text,created_at timestamptz);
    create table if not exists deliveries(status text,contact_1 text,contact_2 text);
    create or replace function normalize_mru_phone(text) returns text language sql as 'select $1';
    truncate whatsapp_inbox_numbers,inbox_ai_agent_thread_controls,inbox_ai_agent_presence,inbox_autopilot_controls,
      inbox_thread_marks,inbox_thread_stars,inbox_call_outcomes,inbox_reply_audits,inbox_ai_agent_actions,deliveries;
    insert into whatsapp_inbox_numbers select phone_number_id,true,true from whatsapp_conversations;
    update whatsapp_conversations set last_message_at=m.created_at,last_inbound_at=m.created_at
      from whatsapp_messages m where m.id='latest'`)
}
const startQuestion='Let me know if i can start as soon as possible'
const opinion={output:{language:'en',intent:'terms',labels:['question']}}
async function followReceipt(body=startQuestion,recorded=false) {
  const {record}=await questionAfterReceipt(body)
  await heldInboxFixture()
  await pg.exec(`insert into whatsapp_messages
    select phone_number_id,wa_id,'polite','in','Thanks youu',created_at-interval '45 seconds',
      raw||jsonb_build_object('id','polite','text',jsonb_build_object('body','Thanks youu'),
        'timestamp',extract(epoch from created_at-interval '45 seconds')::bigint::text),null,'text',null,null
    from whatsapp_messages where id='latest'`)
  if (recorded) await record()
  mocks.model.mockResolvedValue(opinion)
}
it.each([true,false])('second opinion checks the complete receipt exchange and only the latest question · recorded %s',async recorded=>{
  await followReceipt(startQuestion,recorded)
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  expect(await current()).toMatchObject({status:null,reason:HELD_REVIEW})
  expect(await transaction(pendingReplies)).toEqual([{id,inbound:'latest'}])
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.model.mock.calls[0][0].prompt).not.toMatch(/Alex|Toyota|51111111|Quatre|Thanks youu|Noted|application details/)
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('confirm when you can start'))
  await run()
  expect(await sweep()).toEqual([])
  expect(mocks.send).toHaveBeenCalledTimes(1)
  await unchanged()
})
it.each([['What are the working hours?','terms','working hours'],['How much do riders earn?','pay','Rs 75'],
  ['Working hours?','terms','working hours'],['Pay per delivery?','pay','Rs 75']])(
  'second opinion recovers a previously held tracked question once · %s',async(body,intent,expected)=>{
    await setup(prompt,body,PRIVATE_HELD)
    await heldInboxFixture()
    await pg.exec(`update whatsapp_messages set raw='{"localSend":true,"_inbox":{"contentSource":"send"}}' where direction='out'`)
    mocks.model.mockResolvedValue({output:{language:'en',intent,labels:['question']}})
    expect(await sweep()).toEqual([{id,inbound:'latest'}])
    await run()
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining(expected))
    expect(await sweep()).toEqual([])
    await unchanged()
  })
it.each(['Stop','I want my money back','Thanks and cancel my order','Yes','Can I start? I need a refund'])(
  'second opinion leaves dangerous or ambiguous native questions untouched · %s',async body=>{
    await followReceipt(body)
    expect(await sweep()).toEqual([])
    expect(await current()).toBeUndefined()
    expect(mocks.model).not.toHaveBeenCalled()
  })
it.each([
  "update whatsapp_messages set status='failed' where id='receipt'",
  "update whatsapp_messages set type='revoke' where id='polite'",
  "update whatsapp_inbox_numbers set can_send=false",
  "update whatsapp_conversations set last_message_at=now()",
  "insert into inbox_thread_stars select 'whatsapp:'||phone_number_id||':'||wa_id from whatsapp_conversations",
  "insert into inbox_call_outcomes select 'whatsapp:'||phone_number_id||':'||wa_id from whatsapp_conversations",
  "insert into inbox_ai_agent_thread_controls(thread_key,paused) select 'whatsapp:'||phone_number_id||':'||wa_id,true from whatsapp_conversations",
  "insert into inbox_ai_agent_presence select 'whatsapp:'||phone_number_id||':'||wa_id,gen_random_uuid(),now() from whatsapp_conversations",
  "insert into inbox_reply_audits select 'whatsapp:'||phone_number_id||':'||wa_id,now() from whatsapp_conversations",
  "insert into inbox_ai_agent_actions(thread_key,created_at,inbound_message_id,decision,business,channel) select 'whatsapp:'||phone_number_id||':'||wa_id,now(),'latest','pending','MBM','whatsapp' from whatsapp_conversations",
  "update whatsapp_messages set media_id='123' where id='latest'",
  "update recruitment.applicants set owner_name='Agent'",
  "update recruitment.control set settings=settings||'{\"intake\":\"closed\"}'",
  "update recruitment.turns set restricted=true where inbound_id='details'",
  "update recruitment.turns set status='unknown' where inbound_id='details'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'later','out','Answered',now(),'{}',null,'text','read',null from whatsapp_messages where id='receipt'",
  "update whatsapp_messages set body='Stop',raw=jsonb_set(raw,'{text,body}','\"Stop\"') where id='polite'",
  '',
])('second opinion consumes one attempt and checks for changes after the model · %#',async sql=>{
  await followReceipt()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  mocks.model.mockImplementation(async()=>{
    if (!sql) throw new Error('offline')
    await pg.exec(sql)
    return opinion
  })
  await run()
  expect(await current()).toMatchObject({reason:HELD_CHECKED,claimed:null,status:null})
  await run()
  expect(await sweep()).toEqual([])
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

it('second opinion is consumed before a concurrent worker can read the same question',async()=>{
  await followReceipt()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  mocks.model.mockImplementationOnce(async()=>{
    await run()
    return opinion
  })
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(await sweep()).toEqual([])
  await unchanged()
})

it('second opinion never uses a mismatched verdict and exposes the completed check',async()=>{
  await followReceipt()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  mocks.model.mockResolvedValueOnce({output:{...opinion.output,intent:'pay'}})
  await run()
  expect((await desk()).applicants[0]).toMatchObject({reviewedWithoutReply:true,replyState:'review'})
  expect(await sweep()).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
  await unchanged()
})

it.each(['Leave me alone','Dont text me','Do not message me','Remove me'])(
  'second opinion protects an opt-out even in a form field · %s',async refusal=>{
    await followReceipt()
    const body=application.replace('Alex Example',refusal)
    await pg.query("update whatsapp_messages set body=$1,raw=jsonb_set(raw,'{text,body}',to_jsonb($1::text)) where id='details'",[body])
    await pg.query("update recruitment.turns set body=$1 where inbound_id='details'",[body])
    expect(await sweep()).toEqual([])
    expect(await current()).toBeUndefined()
    expect(mocks.model).not.toHaveBeenCalled()
  })

it('shares the hourly private allowance with job comments across both businesses and counts uncertain attempts',async()=>{
  await setup()
  await queue()
  await pg.query(`insert into inbox_ai_agent_actions(business,channel,thread_key,inbound_message_id,decision,assist)
    select 'DBM','comment','comment:other:'||n,'public-'||n,case when n%2=0 then 'pending' else 'failed' end,
      '{"jobComment":true}'::jsonb from generate_series(1,$1::int) n`,[HOURLY_REPLY_LIMIT-1])
  try {
    expect((await desk()).capacity?.used).toBe(HOURLY_REPLY_LIMIT)
    await run()
    expect(mocks.send).not.toHaveBeenCalled()
    expect(await current()).toMatchObject({claimed:null,status:null})
    await pg.exec("update inbox_ai_agent_actions set assist='{}' where inbound_message_id='public-1'")
    await run()
    expect(mocks.send).toHaveBeenCalledTimes(1)
  } finally {await pg.exec('truncate inbox_ai_agent_actions')}
})

it('aborts a live reservation when the shared hourly ledger cannot be read',async()=>{
  await setup()
  await queue()
  await pg.exec('alter table inbox_ai_agent_actions rename to unavailable')
  try {
    await expect(run()).rejects.toThrow()
    expect(mocks.send).not.toHaveBeenCalled()
    expect(await current()).toMatchObject({claimed:null,status:null})
  } finally {await pg.exec('alter table unavailable rename to inbox_ai_agent_actions')}
})

const presenceSql=`insert into inbox_ai_agent_presence
  select 'whatsapp:'||phone_number_id||':'||wa_id,gen_random_uuid(),now() from whatsapp_conversations`
const expirePresence="update inbox_ai_agent_presence set seen_at=now()-interval '5 minutes'"
const pendingHold=async()=>{
  expect(await current()).toMatchObject({status:null,claimed:null,reply:null,reason:HELD_REVIEW})
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
}
it('defers the second opinion during staff presence and consumes the attempt once after they leave',async()=>{
  await followReceipt()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.exec(presenceSql)
  await run()
  await run()
  await pendingHold()
  expect((await desk()).applicants[0]).toMatchObject({replyState:'queued'})
  await pg.exec(expirePresence)
  expect(await transaction(pendingReplies)).toEqual([{id,inbound:'latest'}])
  await run()
  await run()
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(await sweep()).toEqual([])
  await unchanged()
})
it('rechecks the native thread after deferral and leaves a staff response alone',async()=>{
  await followReceipt()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.exec(presenceSql)
  await run()
  await pendingHold()
  await pg.exec(expirePresence+`;insert into whatsapp_messages
    select phone_number_id,wa_id,'later','out','Answered',now(),'{}',null,'text','read',null
    from whatsapp_messages where id='receipt'`)
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await transaction(pendingReplies)).toEqual([])
  expect(await sweep()).toEqual([])
  expect((await desk()).applicants[0].reviewedWithoutReply).toBeUndefined()
})
it('keeps a paused second opinion with staff without reporting a model attempt',async()=>{
  await followReceipt()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.exec(`insert into inbox_ai_agent_thread_controls(thread_key,paused)
    select 'whatsapp:'||phone_number_id||':'||wa_id,true from whatsapp_conversations`)
  await run()
  await pg.exec('truncate inbox_ai_agent_thread_controls')
  await run()
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(await transaction(pendingReplies)).toEqual([])
  expect(await sweep()).toEqual([])
  const applicant=(await desk()).applicants[0]
  expect(applicant.reason).toContain('could not start')
  expect(applicant.reviewedWithoutReply).toBeUndefined()
})
it('describes a verified background-only second opinion without enabling manual retries',async()=>{
  await followReceipt(startQuestion,true)
  const candidate=(await desk()).applicants[0]
  expect(candidate.reason).toContain('checked in the background')
  expect(candidate.aiReview).not.toBe('eligible')
  expect(mocks.model).not.toHaveBeenCalled()
  expect(mocks.send).not.toHaveBeenCalled()
})
const recentCommentClaims=()=>pg.query(`insert into inbox_ai_agent_actions
    (business,channel,thread_key,inbound_message_id,decision,assist,created_at,decided_at)
    select 'DBM','comment','older:'||n,'public-'||n,'pending','{"jobComment":true}'::jsonb,
      now()-interval '2 hours',now() from generate_series(1,$1::int) n`,[HOURLY_REPLY_LIMIT])
it('counts newly claimed old comments and defers before spending a second opinion at the shared limit',async()=>{
  await followReceipt()
  await recentCommentClaims()
  try {
    expect((await desk()).capacity?.used).toBe(HOURLY_REPLY_LIMIT)
    expect(await sweep()).toEqual([])
    await pg.exec("update inbox_ai_agent_actions set decided_at=created_at where inbound_message_id='public-1'")
    expect(await sweep()).toEqual([{id,inbound:'latest'}])
    await pg.exec("update inbox_ai_agent_actions set decided_at=now() where inbound_message_id='public-1'")
    await run()
    await pendingHold()
    await pg.exec("update inbox_ai_agent_actions set decided_at=created_at where inbound_message_id='public-1'")
    await run()
    await run()
    expect(mocks.model).toHaveBeenCalledTimes(1)
    expect(mocks.send).toHaveBeenCalledTimes(1)
    await unchanged()
  } finally {await pg.exec('truncate inbox_ai_agent_actions')}
})
it('does not retry a second opinion when the hourly limit fills after the model has started',async()=>{
  await followReceipt()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  mocks.model.mockImplementationOnce(async()=>{
    await recentCommentClaims()
    return opinion
  })
  try {
    await run()
    expect(await current()).toMatchObject({status:null,reason:HELD_CHECKED,claimed:null})
  } finally {await pg.exec('truncate inbox_ai_agent_actions')}
  await run()
  expect(await sweep()).toEqual([])
  expect(mocks.model).toHaveBeenCalledTimes(1)
  expect(mocks.send).not.toHaveBeenCalled()
})

const partTimePay='How much is paid for part time?'
const riderProducts='What type of product I need to deliver'
const pickupPoint='Do. I have to pick all the orders at La Marie If in case I get the job?'
const fullTimeChoice='Ok what about if choose full time'
async function riderFaq(body=partTimePay) {
  await setup(prompt,body)
  await pg.exec(`update recruitment.control set settings=settings||'{"rate":75}'::jsonb;
    update recruitment.turns set reason=null where inbound_id='latest'`)
  await heldInboxFixture()
}

it.each([
  [partTimePay,/own vehicle.*Rs 75 per successful customer delivery.*days and times.*weekends/],
  ['What are the details for both full time and part time',/both full-time and part-time.*Rs 75.*can’t promise.*days and times/],
  ['Also what would be conditions of the job and the commission per item?',/both full-time and part-time.*Rs 75 per successful customer delivery/],
  [pickupPoint,/confirm the collection point.*interview/],
  [riderProducts,/confirm the product details at the interview/],
  [fullTimeChoice,/full-time and part-time.*can’t promise/],
] as const)('verifies a standalone job question without collecting a preference or booking · %#',async(body,expected)=>{
  await riderFaq(body)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(expected))
  expect(await current()).toMatchObject({status:'sent',outbound_id:'accepted-outbound'})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})

it.each([
  "update recruitment.applicants set owner_name='Team'",
  "update recruitment.turns set status='unknown' where inbound_id='request'",
  "update recruitment.turns set restricted=true where inbound_id='request'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'::jsonb",
  "update recruitment.control set settings=settings||'{\"rate\":60}'::jsonb",
  "update whatsapp_messages set body='Different question' where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"forwarded\":true}' where id='latest'",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_inbox_numbers set can_send=false",
  "insert into inbox_thread_stars select 'whatsapp:'||phone_number_id||':'||wa_id from whatsapp_conversations",
  "insert into inbox_call_outcomes select 'whatsapp:'||phone_number_id||':'||wa_id from whatsapp_conversations",
  "insert into whatsapp_messages select phone_number_id,wa_id,'other','out','Team answered',now(),'{}',null,'text','read',null from whatsapp_messages where id='latest'",
])('rechecks native evidence, staff control and the rate before a private FAQ claim · %#',async sql=>{
  await riderFaq()
  await queue()
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
  await unchanged()
})

it('does not repeat an earlier availability question',async()=>{
  await riderFaq()
  await setup(workApplicationPrompt,partTimePay)
  await queue()
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.not.stringContaining('?'))
})
it('does not retry a private FAQ after an uncertain transmission',async()=>{
  await riderFaq()
  await queue()
  mocks.send.mockRejectedValueOnce(new Error('no confirmation'))
  await expect(run()).rejects.toThrow(/unconfirmed/)
  expect(await current()).toMatchObject({status:'unknown'})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
})

it.each([riderProducts+' and what is the price?',pickupPoint+' Stop',partTimePay+' YES',partTimePay+'\nI want 2',
  'How much is paid for part time if I start tomorrow?', 'Where is my order?', 'I choose full time'])
('does not recognize a mixed message, refusal or preference as a standalone job question · %#',body=>{
  expect(riderFaqTopic(body)).toBeNull()
})

it.each([false,true])('checks the same scheduled visit without changing its time · changed %s',async changed=>{
  const slot={id:'eeeeeeee-1111-4111-8111-111111111111',start:new Date(Date.now()+86400000).toISOString(),
    end:new Date(Date.now()+93600000).toISOString(),capacity:1,booked:1,autoInvite:true,paused:false}
  await riderFaq(riderProducts)
  await pg.query('insert into recruitment.slots(id,starts,capacity,paused) values($1,$2,1,false)',[slot.id,slot.start])
  await pg.query("update recruitment.control set settings=settings||$1::jsonb",[{interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true}}}])
  await pg.query("update recruitment.applicants set stage='scheduled',slot_id=$1",[slot.id])
  await setup(applicationReceipt(false,'en',slot,'Test office'),riderProducts)
  const at=Math.floor(Date.now()/1000)-1080
  const confirmed=withWorkRegionPrompt(interviewConfirmation(slot,'Test office','en'))
  const raw={type:'text',id:'accept',from:contact,text:{body:'Yes'},timestamp:String(at),
    _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
  await pg.query(`insert into whatsapp_messages values
    ($1,$2,'accept','in','Yes',to_timestamp($3),$4,null,'text',null,null),
    ($1,$2,'confirmation','out',$5,to_timestamp($3+20),'{}',null,'text','delivered',null)`,
    [owner,contact,at,raw,confirmed])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,status,reply,outbound_id,claimed,sent_at)
    values ('whatsapp','accept',$1,to_timestamp($2),'Yes','sent',$3,'confirmation',to_timestamp($2+17),to_timestamp($2+21))`,
    [id,at,confirmed])
  await queue()
  if (changed) await pg.exec("update recruitment.slots set starts=starts+interval '1 hour'")
  await run()
  if (changed) expect(mocks.send).not.toHaveBeenCalled()
  else expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('product details at the interview'))
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'scheduled',slot_id:slot.id}])
})

it('checks Messenger against the original sender, recipient and active thread without offering a booking',async()=>{
  await riderFaq(pickupPoint)
  const page=ownerOf({channel:'messenger',business:'MBM'})
  await pg.exec(`create table messenger_conversations(page_id text,psid text,last_message_at timestamptz,last_from_customer boolean,done_at timestamptz);
    update recruitment.applicants set channel='messenger';
    update recruitment.turns set channel='messenger'`)
  try {
    await pg.query(`insert into messenger_messages
      select $1::text,wa_id,id,direction,body,created_at,case when direction='out' then '{}'::jsonb
        else jsonb_build_object('sender',jsonb_build_object('id',wa_id),'recipient',jsonb_build_object('id',$1::text),
          'timestamp',floor(extract(epoch from created_at)*1000)::bigint,'message',jsonb_build_object('mid',id,'text',body)) end,null
        from whatsapp_messages`,[page])
    await pg.exec(`insert into messenger_conversations select page_id,psid,created_at,true,null
      from messenger_messages where mid='latest'`)
    await queue()
    const preview=()=>transaction(db=>previewRecovery(db,id,'latest'),true)
    expect(await preview()).toMatchObject({appointment:null,text:expect.stringContaining('collection point')})
    await pg.exec("update messenger_conversations set done_at=now()")
    expect(await preview()).toBeNull()
    await pg.exec(`update messenger_conversations set done_at=null;
      update messenger_messages set raw=jsonb_set(raw,'{recipient,id}','"other-page"') where mid='latest'`)
    expect(await preview()).toBeNull()
  } finally {
    await pg.exec('drop table messenger_conversations')
  }
})
