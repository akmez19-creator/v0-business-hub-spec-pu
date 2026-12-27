import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'
import type {Client} from 'pg'
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest'
import {AUTOPILOT_BUSINESSES} from '../inbox-autopilot/contract'
import type {Settings,Slot} from './contract'
import {plan,type RecordRow,type Turn} from './store'
import {applicationReceipt} from './application'
import {acceptedWindow,invitation,offeredInterview} from './invitations'
import {contextForReading,reserve,settle} from './delivery'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))
const monday:Slot={id:'11111111-1111-4111-8111-111111111111',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',paused:false,booked:1,capacity:1,autoInvite:true}
const tuesday={...monday,id:'22222222-2222-4222-8222-222222222222',start:'2099-12-29T06:00:00Z',end:'2099-12-29T08:00:00Z'}
const wednesday={...monday,id:'33333333-3333-4333-8333-333333333333',start:'2099-12-30T06:00:00Z',end:'2099-12-30T08:00:00Z'}
const place='Office, La Marie'
const settings:Settings={mode:'automatic',collect:true,faq:true,location:place,adIds:[],intake:'open',invite:false,rate:75}
const contact='23050000000',owner=AUTOPILOT_BUSINESSES.made_by_moris.phoneNumberId
const id='44444444-4444-4444-8444-444444444444'
const applicant:RecordRow={id,stage:'new',contact,channel:'whatsapp',business:'MBM',name:'Example',slot_id:null,
  owner_id:null,owner_name:null,details:'',updated_at:new Date()}
const offer=applicationReceipt(true,'en',monday,place)
function turn(body:string,seconds:number,reply?:string):Turn {
  return {body,inbound_id:'in-'+seconds,received:new Date(Date.now()-seconds*1000),acknowledged:true,restricted:false,
    reason:null,resolved:false,reply:reply??null,status:reply?'sent':null,claimed:reply?new Date(Date.now()-(seconds-1)*1000):null,
    sent_at:reply?new Date(Date.now()-(seconds-2)*1000):null,outbound_id:reply?'out-'+seconds:null}
}
const exchange=(...texts:string[])=>[...texts.map((text,i)=>turn(text,25-i*10)).reverse(),turn('Part time',70,offer)]
const diary=[wednesday,tuesday,monday]
const offerFor=(turns:Turn[],calendar=diary)=>plan(applicant,turns,settings,calendar).draft
const noTarget=(reply:string|null)=>expect(acceptedWindow('Yes',reply,diary,place)).toBeNull()
const split=['No sorry not tomorrow','Too short notice']
afterEach(()=>vi.useRealTimers())
it.each(['On Monday am not free, have to take my group for their meeting .','I am not free on Monday','Nn I cnt',
  'Tuesday if possible?','No I can’t this Monday.','No i cant this monday','I’m not free','Ohhh unfortunately am not free',
  'Je ne suis pas disponible lundi','Désolé, je ne peux pas venir lundi','Mo pa pou kapav vini lindi','Mo pa libre'])('offers the next open date once for %s',text=>{
  const answer=plan(applicant,exchange(text),settings,diary)
  expect(answer).toMatchObject({automatic:true,routine:true,verifyVisitOrigin:true})
  expect(answer.draft).toContain(invitation(tuesday,place,'en'))
  expect(answer.draft).not.toMatch(/Monday|Wednesday|group|meeting|booked|is confirmed/)
  expect(answer.draft?.match(/Reply YES/g)).toHaveLength(1)
  expect(acceptedWindow(text,offer,diary,place)).toBeNull()
  expect(acceptedWindow('Yes',answer.draft,diary,place)?.slot.id).toBe(tuesday.id)
})
it('anchors tomorrow to the actual Mauritius day and requires both bubbles before midnight',()=>{
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2099-12-27T19:59:55Z'))
  for (const text of ['I will not available tomorrow at that time','Je ne suis pas libre demain','Mo pa kapav vini demin'])
    expect(offerFor(exchange(text))).toContain(invitation(tuesday,place,'en'))
  const turns=exchange(...split)
  expect(offerFor(turns)).toContain(invitation(tuesday,place,'en'))
  vi.setSystemTime(new Date('2099-12-27T20:00:05Z'))
  noTarget(offerFor(turns))
  noTarget(offerFor(exchange(...split)))
  vi.setSystemTime(new Date('2099-12-27T21:00:00Z'))
  noTarget(offerFor(exchange(...split)))
})
it('a literal yes to a paused window only gives a new invitation',()=>{
  const paused=[{...monday,paused:true},tuesday]
  expect(acceptedWindow('Yes',offer,paused,place)).toBeNull()
  for (const yes of ['OUI','WI','Wiiii!','YES.'])
    expect(offerFor(exchange(yes),paused)).toContain(invitation(tuesday,place,'en'))
  const reply=offerFor(exchange('Yes'),paused)
  expect(reply).toContain('no longer available')
  expect(offeredInterview(reply!,paused,place)?.slot.id).toBe(tuesday.id)
  expect(acceptedWindow('Yes',reply,paused,place)?.slot.id).toBe(tuesday.id)
  noTarget(offerFor(exchange('Yes')))
  for (const other of ['Yes?','Yes I confirm','Yes thanks','Ok','No','Yes if possible','I will be there'])
    noTarget(offerFor(exchange(other),paused))
})
it.each(['I am not free on Wednesday','Nn I cnt. Cancel my order','No sorry not tomorrow',
  'Tuesday if possible? I want a fan','Stop','Unsubscribe','Cancel my application','What is the price?',
  'I am not free on Monday, no longer interested','I am not free on Monday?','I am not free on Monday but maybe',
  'Friday if possible?','Someone else is not free on Monday','Je ne suis pas libre mardi','Mo pa kapav vini mardi',
  'I’m not free, stop','I am not free, change my order','I can’t come if it rains','I am not free but can I come later?',
  'On Monday am not free, have to take my order for a refund','No sorry, I want to withdraw','Mo pa interese'])('does not issue a new invitation for %s',text=>{
  noTarget(offerFor(exchange(text)))
})
it('requires the exact invitation, fresh order, enabled window and clean exchange',()=>{
  const turns=exchange('Nn I cnt')
  for (const patch of [{reply:'Monday morning?'},{reply:offer.replace(/\n/g,' ')},{reply:offer+' changed'},
    {status:'failed' as const},{status:'unknown' as const},{outbound_id:null},{sent_at:null},{sent_at:turns[0].received},
    {reason:'Review'},{restricted:true},{resolved:true}])
    noTarget(offerFor([turns[0],{...turns[1],...patch}]))
  for (const patch of [{owner_id:'taken'},{details:'Hold'},{slot_id:monday.id,stage:'scheduled' as const}])
    noTarget(plan({...applicant,...patch},turns,settings,diary).draft)
  for (const patch of [{mode:'paused' as const},{collect:false},{faq:false},{intake:'closed' as const},{location:'Elsewhere'}])
    noTarget(plan(applicant,turns,{...settings,...patch},diary).draft)
  for(const calendar of [[tuesday],[monday],[monday,{...tuesday,paused:true}],[monday,{...tuesday,autoInvite:false}],
    [monday,{...tuesday,end:undefined}],[monday,{...tuesday,start:monday.start,end:monday.end}],
    [monday,{...tuesday,end:tuesday.start}],[monday,{...tuesday,end:wednesday.end}]])
    noTarget(offerFor(turns,calendar))
  noTarget(offerFor([...turns,turn('Other date',100,applicationReceipt(false,'en',tuesday,place))]))
  noTarget(offerFor(exchange('Tuesday if possible?','Yes')))
  noTarget(offerFor(exchange('Yes','Nn I cnt')))
  noTarget(offerFor([turns[0],turn('Earlier message',86470,offer)]))
  vi.useFakeTimers()
  vi.setSystemTime(new Date(monday.end!))
  noTarget(offerFor(exchange('I am not free on Monday')))
})

// Local database only. Reserve and settle with synthetic provider IDs, never transmit.
const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
beforeAll(async()=>{
  await pg.exec('create role anon;create role authenticated;'+
    'create table messenger_messages(page_id text,psid text,mid text,direction text,body text,created_at timestamptz,raw jsonb);'+
    'create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,direction text,body text,created_at timestamptz,raw jsonb,type text,status text,ad_id text);')
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  const interviewWindows=Object.fromEntries([monday,tuesday].map(s=>[s.id,{end:s.end,autoInvite:true}]))
  await pg.query("update recruitment.control set mode_since=now()-interval '1 hour',settings=$1",[{...settings,interviewWindows}])
},30000)
afterAll(()=>pg.close())
async function native(mid:string,body:string,at:Date,out=false) {
  const raw=out?{}:{type:'text',id:mid,from:contact,text:{body},_inbox:{contentSource:'webhook'}}
  await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,'text',$8)",[owner,contact,mid,out?'out':'in',body,at,raw,out?'delivered':null])
  if (!out) await pg.query("insert into recruitment.turns(applicant_id,channel,inbound_id,body,received) values($1,'whatsapp',$2,$3,$4)",[id,mid,body,at])
}
async function setup(paused:boolean) {
  await pg.exec('truncate recruitment.turns,recruitment.applicants,recruitment.slots,whatsapp_messages')
  await pg.query("insert into recruitment.applicants(id,channel,business,contact,name) values($1,'whatsapp','MBM',$2,'Sample')",[id,contact])
  for(const s of [monday,tuesday]) await pg.query('insert into recruitment.slots(id,starts,capacity,paused) values($1,$2,1,$3)',[s.id,s.start,paused&&s===monday])
  const at=new Date(Date.now()-50000)
  await native('details','Part time',new Date(Date.now()-61000))
  await native('offer',offer,at,true)
  await pg.query("update recruitment.turns set reply=$1,status='sent',sent_at=$2,outbound_id='offer' where inbound_id='details'",[offer,at])
  await native('answer',paused?'Yes':'I am not free on Monday',new Date(Date.now()-15000))
}
const state=async()=> (await pg.query('select stage,slot_id from recruitment.applicants')).rows
it.each([true,false])('keeps the old answer separate from fresh consent under the lock, paused %s',async paused=>{
  await setup(paused)
  expect(await contextForReading(db,id,'answer')).toBeNull()
  const claim=await reserve(db,id,{inbound:'answer'})
  expect(claim?.text).toContain(invitation(tuesday,place,'en'))
  expect(await state()).toEqual([{stage:'new',slot_id:null}])
  expect(await reserve(db,id,{inbound:'answer'})).toBeNull()
  await settle(db,claim!,'new-offer')
  await native('new-offer',claim!.text,new Date(Date.now()-8000),true)
  await native('accept','YES',new Date())
  const confirmation=await reserve(db,id,{inbound:'accept'})
  expect(confirmation?.text).toMatch(/confirmed for Tuesday/)
  expect(await state()).toEqual([{stage:'scheduled',slot_id:tuesday.id}])
  expect(await reserve(db,id,{inbound:'accept'})).toBeNull()
})
it.each(['native edit','failed','takeover','new message','booked','referral','quote','ad','attachment'])('drops the proposed offer after %s',async change=>{
  await setup(true)
  if (change==='ad') await pg.exec("update whatsapp_messages set ad_id='advert' where id='answer'")
  if (change==='referral' || change==='quote' || change==='attachment') {
    const extra=change==='referral'?{referral:{source_id:'ad'}}:change==='quote'?{context:{id:'other'}}:{image:{id:'attachment'}}
    await pg.query("update whatsapp_messages set raw=raw||$1::jsonb where id='answer'",[extra])
  }
  if (change==='native edit') await pg.exec("update whatsapp_messages set body='Edited' where id='offer'")
  if (change==='failed') await pg.exec("update whatsapp_messages set status='failed' where id='offer'")
  if (change==='takeover') await pg.exec('update recruitment.applicants set owner_id=id')
  if (change==='new message') await native('other','Staff',new Date(),true)
  if (change==='booked') await pg.query("update recruitment.applicants set stage='scheduled',slot_id=$1",[monday.id])
  expect(await reserve(db,id,{inbound:'answer'})).toBeNull()
  expect(await state()).toEqual([change==='booked'?{stage:'scheduled',slot_id:monday.id}:{stage:'new',slot_id:null}])
})
