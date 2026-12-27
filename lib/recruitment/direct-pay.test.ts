import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'
import type {Client} from 'pg'
import {afterAll,beforeAll,beforeEach,expect,it,vi} from 'vitest'
import {AUTOPILOT_BUSINESSES} from '../inbox-autopilot/contract'
import {reserve, previewRecovery} from './delivery'
import {ingest,verifiedRiderPayQuestions} from './ingest'
import {withRecruitmentOwnership} from './lead-ownership'
import {LEGACY_STAFF_FORM} from './staff-form'
import {roleQuestion} from './role-questions'
import {WAITING,maxWait} from './pending'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))
const pg=new PGlite()
const db={query:(sql:string,args?:unknown[])=>pg.query(sql,args)} as unknown as Client
const owner=AUTOPILOT_BUSINESSES.made_by_moris.phoneNumberId
const applicant='11111111-1111-4111-a111-111111111111',contact='23050000001',businessPhone='23050000002'
const pairs=[
  {prompt:'I’m sorry you had to ask twice. Working hours and the number of days per week haven’t been confirmed yet. Which days and hours would work for you?',
    first:'From 17h to 21h monday to friday?',body:'Rs 75 per colis delivered? Or Rs 75 for all colis received to deliver per day'},
  {prompt:'Thanks. I’ve noted your own transport and Nouvelle France. Do you have a valid driving licence, and are you looking for full-time or part-time work?',
    first:'Yes driving licence ok',body:'Provide me the details and price, i’ll confirm whether full time or part time'},
]
const settings={mode:'automatic' as const,intake:'open' as const,collect:true,faq:true,invite:false,rate:75,location:'',adIds:[]}
const facts={home:'Curepipe',vehicle:'own' as const,licence:null,availability:null}
beforeAll(async()=>{
  await pg.exec('create role anon;create role authenticated;'+
    'create table messenger_conversations(page_id text,psid text,customer_name text,last_message_at timestamptz);'+
    'create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);'+
    'create table inbox_ad_clicks(channel text,page_id text,customer_id text,ad_id text,ad_name text,clicked_at timestamptz);'+
    'create table whatsapp_conversations(phone_number_id text,wa_id text,profile_name text,last_message_at timestamptz,display_phone text);'+
    'create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,created_at timestamptz,raw jsonb,type text,status text,ad_id text,ad_headline text,media_id text,error text);')
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  await pg.query("insert into whatsapp_conversations values($1,$2,'Applicant',now(),$3)",[owner,contact,'+'+businessPhone])
},30000)
afterAll(()=>pg.close())
beforeEach(async()=>{
  await pg.exec('truncate recruitment.turns,recruitment.applicants,whatsapp_messages')
  await pg.query("insert into recruitment.applicants(id,business,channel,contact,name) values($1,'MBM','whatsapp',$2,'Applicant')",[applicant,contact])
  await pg.query("update recruitment.control set mode_since=now()-interval '1 hour',installed_at=now()-interval '1 hour',last_scan=now()-interval '15 min',settings=$1",[settings])
})
const when=(age:number)=>new Date((Math.floor(Date.now()/1000)-age)*1000)
async function message(id:string,body:string,age:number,out=false,quote=false) {
  const created_at=when(age)
  const raw=out ? {} : {id,type:'text',text:{body},from:contact,timestamp:String(+created_at/1000),_inbox:{contentSource:'webhook'},
    ...(quote ? {context:{from:businessPhone,id:'form'}} : {})}
  await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,'text',$8)",[owner,contact,id,out?'out':'in',body,created_at,raw,out?'delivered':null])
  return {owner,contact,id,body,created_at}
}
async function setup(i=0,quote=i===0,gap=10,age=15) {
  const {prompt,first,body}=pairs[i]
  await message('form',LEGACY_STAFF_FORM,age+200,true)
  const source=await message('source','I have my own car',age+180)
  const sent=await message('prompt',prompt,age+120,true)
  await pg.query("insert into recruitment.turns(channel,applicant_id,inbound_id,received,body,claimed,sent_at,status,reply,outbound_id) values('whatsapp',$1,'source',$2,$3,$4,$4,'sent',$5,'prompt')",
    [applicant,source.created_at,source.body,sent.created_at,prompt])
  await message('first',first,age+gap)
  return message('pay',body,age,false,quote)
}
async function hint(row:{body:string,created_at:Date},incoming=true){
  return (await withRecruitmentOwnership('whatsapp',[{phoneNumberId:owner,waId:contact,lastFromCustomer:incoming,
    lastMessageAt:row.created_at.toISOString(),lastSnippet:row.body.slice(0,200)}],db))[0]
}
it.each([[0,true],[0,false],[1,false]] as const)('verifies the full native pair before ownership and after sending (%i, quoted %s)',async(i,quote)=>{
  const pay=await setup(i,quote)
  expect((await hint(pay)).recruitment).toBeUndefined()
  expect(await ingest(db)).toEqual([{id:applicant,inbound:'pay'}])
  expect((await pg.query("select reason from recruitment.turns where inbound_id='pay'")).rows).toEqual([{reason:null}])
  expect((await verifiedRiderPayQuestions(db,[pay],'reserve')).has('pay')).toBe(true)
  expect((await hint(pay))).toMatchObject({recruitment:true})
  expect((await hint(pay)).recruitmentAnswered).toBeUndefined()
  expect(await ingest(db)).toEqual([])
  const {first,body,prompt}=pairs[i]
  const answer=roleQuestion(first+'\n'+body,prompt,facts,settings)!
  expect(answer).toContain('Rs 75 per successful customer delivery')
  expect(answer).not.toMatch(/Reply YES|appointment|booked|confirmed your|\?/)
  const sent=await message('sent',answer,2,true)
  await pg.query("update recruitment.turns set claimed=$1,status='sent',sent_at=$1,reply=$2,outbound_id='sent' where inbound_id='pay'",[sent.created_at,answer])
  expect((await verifiedRiderPayQuestions(db,[pay],'reserve')).size).toBe(0)
  expect(await hint(sent,false)).toMatchObject({recruitment:true,recruitmentAnswered:true})
  await pg.exec("update whatsapp_messages set status='failed' where id='sent'")
  expect((await hint(pay)).recruitmentAnswered).toBeUndefined()
  const customer=await message('order','I want to buy a fan',1)
  expect((await hint(customer)).recruitment).toBeUndefined()
})
it.each([
  "update recruitment.applicants set owner_id=id",
  "update recruitment.applicants set details='Handle personally'",
  "update recruitment.applicants set stage='withdrawn'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'",
  "update recruitment.turns set status='unknown'",
  "update recruitment.turns set status='sending'",
  "update recruitment.turns set status='failed'",
  "update recruitment.turns set reason='Hold for staff'",
  "update recruitment.turns set resolved=true",
  "update recruitment.turns set restricted=true",
  "update recruitment.turns set reply='Other question'",
  "update whatsapp_messages set status='failed' where id='prompt'",
  "update whatsapp_messages set ad_id='ad' where id='pay'",
  "update whatsapp_messages set ad_headline='ad' where id='first'",
  "update whatsapp_messages set error='delivery issue' where id='pay'",
  "update whatsapp_messages set media_id='photo' where id='pay'",
  "update whatsapp_messages set raw=raw||'{\"image\":{}}' where id='pay'",
  "update whatsapp_messages set raw=raw||'{\"referral\":{}}' where id='first'",
  "update whatsapp_messages set raw=raw||'{\"imported\":true}' where id='pay'",
  "update whatsapp_messages set body=body||' cancel my order' where id='pay'",
  "update whatsapp_messages set body='What is the price of a fan?' where id='first'",
  "update whatsapp_messages set body='A different form' where id='form'",
  "update whatsapp_messages set status='failed' where id='form'",
  "update whatsapp_messages set wa_id='other' where id='form'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,from}','\"000000\"') where id='pay'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,forwarded}','true') where id='pay'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'other','in','Help',created_at,'{}','text' from whatsapp_messages where id='first'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'manual','out','Answered',now(),'{}','text','sent' from whatsapp_messages where id='pay'",
])('does not claim customer or unverified traffic %#',async sql=>{
  const pay=await setup()
  await pg.exec(sql)
  await ingest(db)
  expect((await pg.query("select from recruitment.turns where inbound_id='pay'")).rows).toHaveLength(0)
  expect((await hint(pay)).recruitment).toBeUndefined()
})
it.each([[1,true,10,15],[0,true,61,15],[0,true,10,660]])('rejects mismatched quotes and stale messages %#',async(i,quote,gap,age)=>{
  await setup(Number(i),Boolean(quote),Number(gap),Number(age))
  await ingest(db)
  expect((await pg.query("select from recruitment.turns where inbound_id='pay'")).rows).toHaveLength(0)
})
it('rechecks an incoming change after scanning and before reservation',async()=>{
  const pay=await setup(1)
  await ingest(db)
  expect((await verifiedRiderPayQuestions(db,[pay],'reserve')).has('pay')).toBe(true)
  await pg.exec("update recruitment.turns set claimed=now() where inbound_id='first'")
  expect((await verifiedRiderPayQuestions(db,[pay],'reserve')).size).toBe(0)
  expect((await hint(pay)).recruitment).toBeUndefined()
})
it.each([[12*60,true],[Math.floor(maxWait/1000)-10,true],[Math.floor(maxWait/1000)+10,false]] as const)('allows only a verified unsent queue entry at %i s',async(age,expected)=>{
  await pg.exec("update recruitment.control set installed_at=now()-interval '2 days',mode_since=now()-interval '2 days'")
  const pay=await setup(1,false,10,age)
  await pg.query("insert into recruitment.turns(channel,applicant_id,inbound_id,received,body) select 'whatsapp',$1,id,created_at,body from whatsapp_messages where id in ('first','pay')",[applicant])
  const allowed=async()=>(await verifiedRiderPayQuestions(db,[pay],'reserve')).has('pay')
  expect(await allowed()).toBe(false)
  await pg.query("update recruitment.turns set reason=$1,reply='queued draft' where inbound_id='pay'",[WAITING])
  expect(await allowed()).toBe(expected)
  // The minute worker may defer before it has calculated a draft.
  await pg.exec("update recruitment.turns set reply=null where inbound_id='pay'")
  expect(await allowed()).toBe(expected)
  await pg.exec("update recruitment.turns set claimed=now() where inbound_id='pay'")
  expect(await allowed()).toBe(false)
})

it.each([0,1])('uses one sender and checks the current rate before claiming the pair %i',async i=>{
  await setup(i)
  await ingest(db)
  const draft=await previewRecovery(db,applicant,'pay')
  expect(draft?.appointment).toBeNull()
  expect(draft?.text).toContain('Rs 75 per successful customer delivery')
  await pg.query("update recruitment.control set settings=settings||'{\"rate\":83}'")
  const claim=await reserve(db,applicant,{inbound:'pay'})
  expect(claim?.text).toContain('Rs 83 per successful customer delivery')
  expect(await reserve(db,applicant,{inbound:'pay'})).toBeNull()
  expect((await pg.query("select stage,slot_id from recruitment.applicants")).rows).toEqual([{stage:'new',slot_id:null}])
})
