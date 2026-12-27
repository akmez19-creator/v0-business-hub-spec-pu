import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { RECHECK_QUOTE, attachmentHold } from './pending'
import { reviewStatus } from './review-status'
import { LEGACY_STAFF_FORM } from './staff-form'
import { channelHistory } from './channel-history'
import type { Control, RecordRow, Turn } from './store'

const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const {phoneNumberId}=AUTOPILOT_BUSINESSES.made_by_moris
const app='11111111-1111-4111-a111-111111111111', contact='23050000000'
const question='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const details='Residential area: Curepipe\nDriving licence: Car\nOwn vehicle: Yes\nAvailability: Part time'
const greeting='Hello! Can I get more info on this?'

beforeAll(async()=>{
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,body text,created_at timestamptz,raw jsonb);
    create table whatsapp_conversations(phone_number_id text,wa_id text,display_phone text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,
      created_at timestamptz,raw jsonb,type text,status text,ad_id text,media_id text,error text,ad_headline text);`)
  await pg.query("insert into whatsapp_conversations values($1,$2,'+230 5000 0001')",[phoneNumberId,contact])
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
},30000)
let now:number
beforeEach(async()=>{
  now=Math.floor(Date.now()/1000)
  await pg.exec(`update whatsapp_conversations set display_phone='+230 5000 0001';
    truncate recruitment.turns,recruitment.applicants,messenger_messages,whatsapp_messages;
    update recruitment.control set settings=settings||'{"adIds":["101"],"mode":"automatic"}'::jsonb`)
  await pg.query(`insert into recruitment.applicants(id,business,channel,contact,name) values($1,'MBM','whatsapp',$2,'Applicant')`,[app,contact])
})
afterAll(()=>pg.close())

const at=(age:number)=>new Date((now-age)*1000)
async function message(id:string,body:string,age:number,direction='in',type='text'){
  const created=at(age)
  const referral=id==='open'?{referral:{source_id:'101',source_type:'ad'}}:{}
  const merged=type==='unsupported'?{unsupported:{type:'unknown',raw_type:'unknown'},errors:[{code:131060}]}:{}
  const context=id==='answer'?{context:{id:'prompt',from:'23050000001'}}:{}
  const raw={...context,type:'text',id,from:contact,from_user_id:'sample',timestamp:String(+created/1000),text:{body},
    _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false},...referral,...merged}
  await pg.query(`insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,null,null)`,
    [phoneNumberId,contact,id,direction,body,created,JSON.stringify(raw),type,direction==='out'?'delivered':null,id==='open'?'101':null])
  if (direction==='in') await pg.query(`insert into recruitment.turns(channel,applicant_id,inbound_id,received,body,reason)
    values('whatsapp',$1,$2,$3,$4,$5)`,[app,id,created,body,id==='answer'?attachmentHold:null])
}
async function history(){
  const turns=(await pg.query(`select *,false as acknowledged from recruitment.turns order by received desc,inbound_id desc`)).rows as Turn[]
  await channelHistory(db,new Map([[app,turns]]))
  return turns
}
async function setup(prompt=question,body='I own a car and live in Curepipe.',initial='open'){
  await message(initial,initial==='open'?greeting:'I want to apply as a delivery rider',180)
  await message('prompt',prompt,120,'out')
  if (prompt!==LEGACY_STAFF_FORM) {
    await pg.query(`update recruitment.turns set status='sent',claimed=$1,sent_at=$2,outbound_id='prompt',reply=$3`,
      [at(125),at(119),prompt])
  }
  await message('answer',body,60)
}

async function eligibility(turns:Turn[],worker=false) {
  const a=(await pg.query<RecordRow>('select * from recruitment.applicants')).rows[0]
  const c=(await pg.query<Control>('select * from recruitment.control')).rows[0]
  return reviewStatus(a,turns,{...c,mode_since:at(500),settings:{...c.settings,collect:true,intake:'open'}},worker)
}
it.each([
  [question,'I own a car and live in Curepipe.','open'],
  ['Thanks for the details. Do you have a valid driving licence?','Yes','direct'],
  ['Merci pour ces précisions. Avez-vous votre propre véhicule ?','Oui','open'],
  ['Mersi pou sa bann detay-la. Dan ki landrwa ou reste?','Curepipe','open'],
  [LEGACY_STAFF_FORM,details,'open'],
])('verifies the exact prompt and sender again under the quote marker (%s)',async(prompt,body,source)=>{
  await setup(prompt,body,source)
  const [first]=await history()
  expect(first.verifiedIntakeQuote).toBe(true)
  expect(first.reviewProof).toBe(source==='open'?'registered':'direct')
  expect(first.reason).toBe(attachmentHold)
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='answer'",[RECHECK_QUOTE])
  const [queued]=await history()
  expect(queued.verifiedIntakeQuote).toBe(true)
  expect(queued.reason).toBe(RECHECK_QUOTE)
  expect(queued.reply).toBeNull()
})
it('only restores review eligibility, leaving the actual decision to the worker',async()=>{
  await setup()
  expect(await eligibility(await history())).toBe('eligible')
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='answer'",[RECHECK_QUOTE])
  expect(await eligibility(await history(),true)).toBe('eligible')
})
it('keeps a staff questionnaire response eligible only for a verified application list',async()=>{
  await setup(LEGACY_STAFF_FORM,details)
  expect(await eligibility(await history())).toBe('eligible')
})
it('rebuilds proof and rejects a quote stripped from a queued message',async()=>{
  await setup()
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='answer'",[RECHECK_QUOTE])
  const turns=await history()
  expect(turns[0].verifiedIntakeQuote).toBe(true)
  await pg.exec("update whatsapp_messages set raw=raw-'context' where id='answer'")
  await channelHistory(db,new Map([[app,turns]]))
  expect(turns[0].verifiedIntakeQuote).toBeUndefined()
  expect(turns[0].reviewProof).toBeUndefined()
  expect(await eligibility(turns,true)).not.toBe('eligible')
})
it.each(['Yes','Cancel my order','Can I book tomorrow?'])('does not treat an unrelated answer as a completed staff form (%s)',async answer=>{
  await setup(LEGACY_STAFF_FORM,answer)
  expect((await history())[0].verifiedIntakeQuote).toBeUndefined()
})
it.each(['Can you attend on Monday? Reply YES to confirm.','Do you need to buy anything? Which town or village do you live in?',
  'Thanks for the details. Do you have your own vehicle? Do you have a valid driving licence?', 'Thanks for sending your rider application details. Reply YES to book.'])('excludes non-intake prompts (%s)',async prompt=>{
  await setup(prompt,'Yes')
  expect((await history())[0].verifiedIntakeQuote).toBeUndefined()
})
it.each(['Stop contacting me','I want to cancel my order','What is the price of the fan?','I want 2','Send me to an agent'])('keeps protected requests out of the worker (%s)',async text=>{
  await setup(question,text)
  expect(await eligibility(await history())).not.toBe('eligible')
})
it.each([
  "update whatsapp_conversations set display_phone='23050000002'",
  "update recruitment.applicants set owner_name='Agent'",
  "update recruitment.applicants set details='Call first'",
  "update recruitment.applicants set stage='withdrawn'",
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'",
  "update recruitment.turns set reason='Check with team' where inbound_id='open'",
  "update recruitment.turns set restricted=true where inbound_id='answer'",
  "update recruitment.turns set resolved=true where inbound_id='open'",
  "update recruitment.turns set status='unknown' where inbound_id='open'",
  "update recruitment.turns set claimed=now() where inbound_id='answer'",
  "update recruitment.turns set sent_at=now() where inbound_id='open'",
  "update whatsapp_messages set phone_number_id='other' where id='prompt'",
  "update whatsapp_messages set wa_id='other' where id='answer'",
  "update whatsapp_messages set ad_id='102' where id='open'",
  "update whatsapp_messages set ad_headline='Another ad' where id='open'",
  "update whatsapp_messages set media_id='image' where id='answer'",
  "update whatsapp_messages set type='unsupported' where id='answer'",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set status=null where id='prompt'",
  "update whatsapp_messages set error='failed' where id='prompt'",
  "update whatsapp_messages set raw=raw||'{\"reaction\":{}}' where id='answer'",
  "update whatsapp_messages set raw=raw||'{\"referral\":{\"source_type\":\"ad\",\"source_id\":\"101\"}}' where id='answer'",
  "update whatsapp_messages set raw=raw||'{\"document\":{}}' where id='prompt'",
  "update whatsapp_messages set raw=raw||'{\"unknown\":true}' where id='answer'",
  "update whatsapp_messages set raw=raw||'{\"imported\":true}' where id='open'",
  "update whatsapp_messages set raw=raw||'{\"timestamp\":\"123\"}' where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"other\"') where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,forwarded}','true') where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{text,body}','\"Other\"') where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{_inbox,provisionalTimestamp}','true') where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{_inbox,receiptOnly}','true') where id='answer'",
  "update whatsapp_messages set created_at=(select created_at from whatsapp_messages where id='answer') where id='prompt'",
  "update whatsapp_messages set body='Changed' where id='prompt'",
])('never reuses a quote after a change to the original exchange (%s)',async sql=>{
  await setup()
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='answer'",[RECHECK_QUOTE])
  await pg.exec(sql)
  const turns=await history()
  expect(turns[0].verifiedIntakeQuote).toBeUndefined()
  expect(await eligibility(turns,true)).not.toBe('eligible')
})
it.each([121,120,90,60,45])('rejects an extra staff message or time ambiguity (%s)',async gap=>{
  await setup()
  await message('staff','Let me check',gap,'out')
  expect((await history())[0].verifiedIntakeQuote).toBeUndefined()
})
it('rechecks the business sender on earlier quoted answers in the same exchange',async()=>{
  await setup()
  const prompt='Thanks for the details. Do you have a valid driving licence?'
  await message('licence',prompt,40,'out')
  await pg.query(`update recruitment.turns set reason=null,status='sent',claimed=$1,sent_at=$2,outbound_id='licence',reply=$3
    where inbound_id='answer'`,[at(45),at(39),prompt])
  await message('latest','Yes',20)
  await pg.exec(`update whatsapp_messages set raw=raw||'{"context":{"id":"licence","from":"23050000001"}}' where id='latest'`)
  expect((await history())[0].verifiedIntakeQuote).toBe(true)
  await pg.exec(`update whatsapp_messages set raw=jsonb_set(raw,'{context,from}','"23050000002"') where id='answer'`)
  expect((await history())[0].verifiedIntakeQuote).toBeUndefined()
})
