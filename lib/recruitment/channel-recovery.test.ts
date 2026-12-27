import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { WAITING } from './pending'
import { LEGACY_STAFF_FORM } from './staff-form'
import { channelHistory } from './channel-history'
import type { Turn } from './store'

const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const {phoneNumberId}=AUTOPILOT_BUSINESSES.made_by_moris
const app='11111111-1111-4111-a111-111111111111', contact='23050000000'
const attachment='Check the original message and any attachments.'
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
  await pg.exec(`truncate recruitment.turns,recruitment.applicants,messenger_messages,whatsapp_messages;
    update recruitment.control set settings=settings||'{"adIds":["101"],"mode":"automatic"}'::jsonb`)
  await pg.query(`insert into recruitment.applicants(id,business,channel,contact,name) values($1,'MBM','whatsapp',$2,'Applicant')`,[app,contact])
})
afterAll(()=>pg.close())

const at=(age:number)=>new Date((now-age)*1000)
async function message(id:string,body:string,age:number,direction='in',type='text'){
  const created=at(age)
  const referral=id==='open'?{referral:{source_id:'101',source_type:'ad'}}:{}
  const merged=type==='unsupported'?{unsupported:{type:'unknown',raw_type:'unknown'},errors:[{code:131060}]}:{}
  const raw={type:'text',id,from:contact,from_user_id:'sample',timestamp:String(+created/1000),text:{body},
    _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false},...referral,...merged}
  await pg.query(`insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,null,null)`,
    [phoneNumberId,contact,id,direction,body,created,JSON.stringify(raw),type,direction==='out'?'delivered':null,id==='open'?'101':null])
  if (direction==='in') await pg.query(`insert into recruitment.turns(channel,applicant_id,inbound_id,received,body,reason)
    values('whatsapp',$1,$2,$3,$4,$5)`,[app,id,created,body,type==='unsupported'?attachment:null])
}
async function history(){
  const turns=(await pg.query(`select *,false as acknowledged from recruitment.turns order by received desc,inbound_id desc`)).rows as Turn[]
  await channelHistory(db,new Map([[app,turns]]))
  return turns
}
async function start(body='Hello',gap=15,initial='unsupported'){
  await message('open',greeting,10+gap,'in',initial)
  await message('next',body,10,'in','unsupported')
}
it.each(['Hello','What are your shifts?','I have my own vehicle ,can I have an appointment, thanks.'])('recovers only verified first-contact text for %s',async text=>{
  await start(text)
  const turns=await history()
  expect(turns.map(t=>t.reason)).toEqual([null,null])
  expect(turns.map(t=>t.verifiedJobSource)).toEqual([undefined,true])
  expect((await pg.query("select reason from recruitment.turns where inbound_id='next'")).rows).toEqual([{reason:attachment}])
})
it('also checks a standard registered opening at the minute boundary',async()=>{
  await start('Hello',60,'text')
  expect((await history())[0].reason).toBeNull()
})
it.each(['hello','Hello ','Hello, I want this','Yes','What are your shifts? Book me please'])('preserves the hold on different content %s',async body=>{
  await start(body)
  expect((await history())[0].reason).toBe(attachment)
})
it.each([0,61])('requires distinct timestamps within the minute (%s s)',async gap=>{
  await start('Hello',gap)
  expect((await history()).find(t=>t.inbound_id==='next')?.reason).toBe(attachment)
})
it.each([
  "update recruitment.applicants set owner_id=id",
  "update recruitment.applicants set details='check with staff'",
  "update recruitment.applicants set stage='withdrawn'",
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'::jsonb",
  "update recruitment.turns set status='failed' where inbound_id='open'",
  "update recruitment.turns set claimed=now() where inbound_id='next'",
  "update recruitment.turns set restricted=true where inbound_id='open'",
  "update recruitment.turns set resolved=true where inbound_id='next'",
  "update recruitment.turns set body='changed' where inbound_id='next'",
  "update recruitment.turns set received=received-interval '1 second' where inbound_id='open'",
  "update whatsapp_messages set ad_id='002' where id='open'",
  "update whatsapp_messages set ad_id='101' where id='next'",
  "update whatsapp_messages set media_id='photo' where id='next'",
  "update whatsapp_messages set error='failed' where id='next'",
  "update whatsapp_messages set wa_id='other' where id='open'",
  "update whatsapp_messages set phone_number_id='other' where id='next'",
  "update whatsapp_messages set status='failed' where id='open'",
  "update whatsapp_messages set raw=raw-'errors' where id='next'",
  "update whatsapp_messages set raw=raw-'unsupported' where id='next'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{unsupported,type}','\"image\"') where id='next'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{_inbox,receiptOnly}','true') where id='next'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{_inbox,edited}','true') where id='next'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{errors,0,code}','131051') where id='next'",
  "update whatsapp_messages set raw=raw||'{\"id\":\"other\"}' where id='next'",
  "update whatsapp_messages set raw=raw||'{\"timestamp\":\"0\"}' where id='next'",
  "update whatsapp_messages set raw=raw||'{\"from\":\"other\"}' where id='open'",
  "update whatsapp_messages set raw=raw||'{\"text\":{\"body\":\"other\"}}' where id='next'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"id\":\"quote\"}}' where id='next'",
  "update whatsapp_messages set raw=raw||'{\"referral\":{\"source_id\":\"101\"}}' where id='next'",
  "update whatsapp_messages set raw=raw||'{\"reaction\":{}}' where id='next'",
  "update whatsapp_messages set raw=raw||'{\"image\":{}}' where id='next'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='next'",
  "update whatsapp_messages set raw=raw||'{\"imported\":true}' where id='open'",
])('keeps the attachment hold on changed ad evidence %#',async sql=>{
  await start()
  await pg.exec(sql)
  const turns=await history()
  expect(turns[0].reason).toBe(attachment)
  expect(turns.some(t=>t.verifiedJobSource)).toBe(false)
})
it.each([100,20,5])('does not cross other channel events (%s s ago)',async age=>{
  await start()
  await message('staff','Check with me',age,'out')
  expect((await history())[0].reason).toBe(attachment)
})

const replyReview='Reply sent. Check the requested terms or details with the applicant in the original conversation.'
const termsReview='Confirm the working terms with the applicant in the original conversation. Their question has been acknowledged.'
const cases=[
  ['When can I start?','You can apply here in this chat. Thanks for letting us know you’re available now. Our recruitment team has to confirm any start date. Which town do you live in, Vacoas or Quatre Bornes?',replyReview],
  ['Which shifts are available?','Thanks for explaining your schedule. I’ve noted your availability for our recruitment team to review. They’ll need to confirm which hours can work around it.',replyReview],
  ['Concernig fuel','Thanks for asking about fuel. Our recruitment team needs to confirm this with you.',termsReview],
]
const form='Residential area: Curepipe\nDriving licence: Car\nOwn vehicle: Yes\nAvailability: Part time'
async function terms([question,reply,reason]=cases[0],details='Both'){
  if (reason===termsReview) await message('form',LEGACY_STAFF_FORM,130,'out')
  await message('start',question,110)
  await message('reply',reply,90,'out')
  if (reply===cases[1][1]) {
    await message('thanks','Ok thanks',80)
    await message('details','But now till 10 january im on holiday so im at st pierre from morning till night',40)
  } else await message('details',reason===termsReview?form:details,40)
  await pg.query(`update recruitment.turns set reason=$1,status='sent',claimed=$2,sent_at=$3,outbound_id='reply',reply=$4
    where inbound_id='start'`,[reason,at(91),at(89),reply])
}
it.each(cases)('supersedes only an exact historical note after a verified response to %s',async(question,reply,reason)=>{
  await terms([question,reply,reason])
  expect((await history()).find(t=>t.inbound_id==='start')?.reason).toBeNull()
  expect((await pg.query("select reason from recruitment.turns where inbound_id='start'")).rows).toEqual([{reason}])
})
it('keeps the application open after a successful later reply without crossing new staff activity',async()=>{
  await terms()
  await message('next','Thanks for the details. Do you have a valid driving licence?',30,'out')
  await pg.query(`update recruitment.turns set status='sent',claimed=$1,sent_at=$2,outbound_id='next',
    reply=(select body from whatsapp_messages where id='next') where inbound_id='details'`,[at(31),at(29)])
  await message('yes','Yes',10)
  expect((await history())[2].reason).toBeNull()
  await message('staff','Please contact us.',20,'out')
  expect((await history())[2].reason).toBe(replyReview)
})
it.each(['Yes','No','Cancel my order','Both but cancel','Both?'])('preserves other replies to the area question %s',async body=>{
  await terms(cases[0],body)
  expect((await history())[1].reason).toBe(replyReview)
})
it.each([
  "update recruitment.applicants set owner_id=id",
  "update recruitment.applicants set details='Review application'",
  "update recruitment.applicants set stage='scheduled'",
  "update recruitment.turns set resolved=true where inbound_id='start'",
  "update recruitment.turns set restricted=true where inbound_id='details'",
  "update recruitment.turns set claimed=now() where inbound_id='details'",
  "update recruitment.turns set reason='Staff' where inbound_id='details'",
  "update recruitment.turns set status='failed' where inbound_id='start'",
  "update recruitment.turns set status='unknown' where inbound_id='start'",
  "update recruitment.turns set sent_at=now() where inbound_id='start'",
  "update recruitment.turns set outbound_id='another' where inbound_id='start'",
  "update recruitment.turns set body='different' where inbound_id='details'",
  "update recruitment.turns set channel='messenger' where inbound_id='start'",
  "update whatsapp_messages set status='failed' where id='reply'",
  "update whatsapp_messages set body='different' where id='reply'",
  "update whatsapp_messages set phone_number_id='different' where id='reply'",
  "update whatsapp_messages set raw=raw||'{\"imported\":true}' where id='details'",
  "update whatsapp_messages set created_at=(select created_at from whatsapp_messages where id='details') where id='reply'",
  "delete from whatsapp_messages where id='reply'",
  "delete from whatsapp_messages where id='start'",
])('keeps the earlier review when staff ownership, terms, or application evidence changes %#',async sql=>{
  await terms()
  await pg.exec(sql)
  expect((await history())[1].reason).toBe(replyReview)
})
it('keeps unknown wording and retained staff holds intact',async()=>{
  await terms([cases[0][0],cases[0][1]+' Phone our office.',replyReview])
  expect((await history())[1].reason).toBe(replyReview)
  await pg.exec("update recruitment.turns set reason='Hold for agent' where inbound_id='start'")
  expect((await history())[1].reason).toBe('Hold for agent')
})
it.each([
  "update whatsapp_messages set status='failed' where id='form'",
  "update whatsapp_messages set body='changed' where id='form'",
  "delete from whatsapp_messages where id='form'",
  "update whatsapp_messages set created_at=now() where id='form'",
  "update whatsapp_messages set status='failed' where id='reply'",
])('requires an earlier successful questionnaire for the fuel case %#',async sql=>{
  await terms(cases[2])
  await pg.exec(sql)
  expect((await history())[1].reason).toBe(termsReview)
})
it('does not step over an acknowledgement with an additional request',async()=>{
  await terms(cases[1])
  await pg.exec("update recruitment.turns set body='Ok thanks, what is the pay?' where inbound_id='thanks'")
  expect((await history())[2].reason).toBe(replyReview)
})

async function queue(id:string) {
  await pg.query(`update recruitment.turns set reason=$1,reply='Proposed reply' where inbound_id=$2`,[WAITING,id])
}
it('rechecks a deferred ad continuation without changing the queue marker or draft',async()=>{
  await start()
  await queue('next')
  const turns=await history()
  expect(turns[0]).toMatchObject({reason:WAITING,reply:'Proposed reply'})
  expect(turns[1].verifiedJobSource).toBe(true)
  await pg.exec("update whatsapp_messages set raw=raw-'text' where id='next'")
  const changed=await history()
  expect(changed[1].verifiedJobSource).toBeUndefined()
  expect(changed[0]).toMatchObject({reason:WAITING,reply:'Proposed reply'})
})
it.each(cases)('rechecks the terms evidence and preserves a queue entry after %s',async(question,reply,reason)=>{
  await terms([question,reply,reason])
  await queue('details')
  const turns=await history()
  expect(turns[0]).toMatchObject({reason:WAITING,reply:'Proposed reply'})
  expect(turns.at(-1)?.reason).toBeNull()
  await pg.exec("update whatsapp_messages set status='failed' where id='reply'")
  const changed=await history()
  expect(changed.at(-1)?.reason).toBe(reason)
  expect(changed[0]).toMatchObject({reason:WAITING,reply:'Proposed reply'})
})

const receipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
const licencePrompt='Thanks for your part-time application. I’ve noted that you have your own car. Do you currently have a valid driving licence?'
const licenceAnswer='Yes i do hold a valid one'
async function licenceExchange() {
  await message('source','I want to apply as a rider',300)
  await message('form',LEGACY_STAFF_FORM,240,'out')
  await message('details',form,200)
  await message('receipt',receipt,180,'out')
  await message('thanks','Okay thanks',140)
  await message('prompt',licencePrompt,120,'out')
  await message('answer',licenceAnswer,60)
  await pg.exec(`update whatsapp_messages set raw=raw||'{"context":{"id":"prompt","from":"23050000001"}}' where id='answer'`)
  await pg.query(`update recruitment.turns set reason=$1 where inbound_id='answer'`,[attachment])
  for (const [id,out,age,reply] of [['details','receipt',180,receipt],['thanks','prompt',120,licencePrompt]] as const) {
    await pg.query(`update recruitment.turns set status='sent',claimed=$1,sent_at=$2,outbound_id=$3,reply=$4
      where inbound_id=$5`,[at(age+1),at(age-1),out,reply,id])
  }
}
it('verifies the exact quoted licence question after a receipt in memory only',async()=>{
  await licenceExchange()
  const turns=await history()
  expect(turns[0]).toMatchObject({verifiedLicenceQuote:true,reason:null,body:licenceAnswer,status:null,reply:null})
  expect(turns.slice(1).every(t=>!t.verifiedLicenceQuote)).toBe(true)
  expect(turns[3].team).toMatchObject({form:true,delivered:true,id:'form'})
  expect((await pg.query("select reason from recruitment.turns where inbound_id='answer'")).rows).toEqual([{reason:attachment}])
  await pg.exec(`update whatsapp_messages set raw=raw||'{"context":{"id":"form","from":"23050000001"}}' where id='details'`)
  expect((await history())[0].verifiedLicenceQuote).toBe(true)
})
it('preserves the waiting marker and rechecks the exact quote on reservation',async()=>{
  await licenceExchange()
  await queue('answer')
  expect((await history())[0]).toMatchObject({verifiedLicenceQuote:true,reason:WAITING,reply:'Proposed reply'})
  await pg.exec("update whatsapp_messages set status='failed' where id='prompt'")
  const [last]=await history()
  expect(last.verifiedLicenceQuote).toBeUndefined()
  expect(last).toMatchObject({reason:WAITING,reply:'Proposed reply'})
})
it.each([
  "update recruitment.applicants set owner_id=id",
  "update recruitment.applicants set details='Review'",
  "update recruitment.applicants set stage='withdrawn'",
  "update recruitment.turns set restricted=true where inbound_id='thanks'",
  "update recruitment.turns set resolved=true where inbound_id='details'",
  "update recruitment.turns set reason='Staff' where inbound_id='source'",
  "update recruitment.turns set claimed=now() where inbound_id='answer'",
  "update recruitment.turns set status='unknown' where inbound_id='thanks'",
  "update recruitment.turns set reply='Other question' where inbound_id='thanks'",
  "update recruitment.turns set sent_at=now() where inbound_id='thanks'",
  "update recruitment.turns set outbound_id='other' where inbound_id='details'",
  "update whatsapp_messages set status='failed' where id='receipt'",
  "update whatsapp_messages set status='pending' where id='prompt'",
  "update whatsapp_messages set body='different' where id='prompt'",
  "update whatsapp_messages set body='different' where id='form'",
  "update whatsapp_messages set phone_number_id='other' where id='receipt'",
  "update whatsapp_messages set wa_id='other' where id='prompt'",
  "update whatsapp_messages set created_at=(select created_at from whatsapp_messages where id='answer') where id='prompt'",
  "update whatsapp_messages set raw=raw-'context' where id='answer'",
  "update whatsapp_messages set raw=raw||'{\"reaction\":{}}' where id='answer'",
  "update whatsapp_messages set raw=raw||'{\"edit\":{}}' where id='thanks'",
  "update whatsapp_messages set raw=raw||'{\"context\":{\"id\":\"receipt\",\"from\":\"23050000001\"}}' where id='thanks'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"receipt\"') where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,from}','\"23050000002\"') where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,forwarded}','true') where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{_inbox,edited}','true') where id='answer'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{text,body}','\"Yes\"') where id='answer'",
  "update whatsapp_messages set media_id='image' where id='answer'",
  "update whatsapp_messages set ad_id='101' where id='details'",
  "delete from whatsapp_messages where id='form'",
])('leaves the licence quote on hold when any original evidence changes %#',async sql=>{
  await licenceExchange()
  await pg.exec(sql)
  const [last]=await history()
  expect(last.verifiedLicenceQuote).toBeUndefined()
  expect(last.reason).toBe(attachment)
})
it.each([210,160,90,40])('does not step over staff activity %s seconds ago',async age=>{
  await licenceExchange()
  await message('staff','Check with us',age,'out')
  const [last]=await history()
  expect(last.verifiedLicenceQuote).toBeUndefined()
  expect(last.reason).toBe(attachment)
})
