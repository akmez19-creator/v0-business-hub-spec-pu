import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { beforeAll, afterAll, beforeEach, it, expect, vi } from 'vitest'
import { actorFor, change, control, readDesk, type Actor } from './store'
import { ingest } from './ingest'
import { contextForReading, reserve, settle } from './delivery'
import { recruitmentSignal } from './lookup'
import { parseCommand } from './validation'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import type { Action } from './contract'
vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))
const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const admin={id:'11111111-1111-4111-a111-111111111111',role:'admin',name:'A'} as const
const store={id:'22222222-2222-4222-a222-222222222222',role:'storekeeper',name:'S'} as const
const page='308584892331429', number='1090043534186338', person='23050000000'
const desk=()=>readDesk(db,admin)
async function save(action:Exclude<Action,{type:'reply'|'continueAI'}>,user:Actor=admin){
  return change(db,user,{...action,revision:(await control(db)).revision})
}
async function message(mid:string,body:string,seconds=15,dir='in',contact=person,owner=page){
  await pg.query(`insert into messenger_conversations values($1,$2,'Example',now()) on conflict do nothing`,[owner,contact])
  await pg.query(`insert into messenger_messages values($1,$2,$3,$4,$5,now()-$6*interval '1 second',$7::jsonb)`,
    [owner,contact,mid,dir,body,seconds,JSON.stringify({message:{mid,text:body},sender:{id:contact}})])
}
beforeAll(async()=>{
  await pg.exec(`create role anon;create role authenticated;
    create table profiles(id uuid,role text,approved boolean,name text);
    insert into profiles values('${admin.id}','admin',true,'A'),('${store.id}','storekeeper',true,'S');
    create table messenger_conversations(page_id text,psid text,customer_name text,last_message_at timestamptz,primary key(page_id,psid));
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,body text,created_at timestamptz,raw jsonb);
    create table inbox_ad_clicks(channel text,page_id text,customer_id text,ad_id text,ad_name text,clicked_at timestamptz);
    create table whatsapp_conversations(phone_number_id text,wa_id text,profile_name text,last_message_at timestamptz);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text,direction text,body text,created_at timestamptz,raw jsonb,ad_id text,ad_headline text,type text,status text);`)
  const migration=readFileSync('scripts/sql/20261225_recruitment.sql','utf8')
  await pg.exec(migration)
  await pg.exec(migration)
  await pg.exec('create temp table defaults as select settings from recruitment.control')
},30000)
beforeEach(async()=>{
  await pg.exec(`truncate recruitment.applicants,recruitment.turns,recruitment.slots,recruitment.activity,messenger_messages,
    messenger_conversations,whatsapp_conversations,whatsapp_messages,inbox_ad_clicks;
    update recruitment.control set revision=0,installed_at=now()-interval '1 hour',last_scan=now()-interval '5 minutes',
      settings=(select settings from defaults),mode_since=now()-interval '1 hour';`)
})
afterAll(()=>pg.close())
it('starts paused with no direct grants and no order, payroll or stock tables',async()=>{
  expect((await desk()).settings.mode).toBe('paused')
  expect((await pg.query("select has_schema_privilege('authenticated','recruitment','USAGE') as allowed")).rows).toEqual([{allowed:false}])
  expect((await pg.query("select count(*)::int n from pg_class where relnamespace='recruitment'::regnamespace and relrowsecurity")).rows).toEqual([{n:5}])
  expect(()=>parseCommand({type:'take',revision:0,id:admin.id,role:'admin'})).toThrow()
  expect(()=>parseCommand({type:'reply',revision:0,id:admin.id,recipient:'any',text:'Hi'})).toThrow()
})
it('checks approved roles and restricts global automation settings and pause to admins',async()=>{
  for (const [i,role] of ['rider','contractor','marketing_agent','manager','storekeeper','admin'].entries()) {
    const id='33333333-3333-4333-a333-33333333333'+i
    await pg.query('insert into profiles values($1,$2,$3,$4)',[id,role,i<4,'Other'])
    await expect(actorFor(db,id)).rejects.toMatchObject({status:403})
  }
  expect(await actorFor(db,store.id)).toEqual(store)
  const settings={...(await desk()).settings,mode:'automatic' as const}
  await expect(save({type:'settings',settings},store)).rejects.toMatchObject({status:403})
  await save({type:'settings',settings})
  await expect(change(db,store,{type:'pause',revision:0})).rejects.toMatchObject({status:403})
  expect((await desk()).settings.mode).toBe('automatic')
  await change(db,admin,{type:'pause',revision:0})
  expect((await desk()).settings.mode).toBe('paused')
  await expect(change(db,admin,{type:'settings',settings,revision:1})).rejects.toMatchObject({status:409})
})
it('keeps appointments on closure, locks capacity, protects moves and verifies attendance',async()=>{
  for (const name of ['One','Two']) await save({type:'add',name,details:'',business:'MBM'},store)
  for (const d of [1,2]) await save({type:'createSlot',capacity:1,start:new Date(Date.now()+d*86400000).toISOString()},store)
  const {applicants:[one,two],slots:[s,t],settings}=await desk()
  await save({type:'book',id:one.id,slotId:s.id},store)
  await save({type:'settings',settings:{...settings,intake:'closed'}})
  await expect(save({type:'book',id:two.id,slotId:s.id},store)).rejects.toThrow(/free place/)
  await save({type:'slot',id:t.id,paused:true,capacity:2})
  await expect(save({type:'book',id:one.id,slotId:t.id},store)).rejects.toThrow(/free place/)
  expect((await desk()).slots[0].booked).toBe(1)
  await save({type:'slot',id:t.id,paused:false,capacity:2})
  await save({type:'book',id:one.id,slotId:t.id},store)
  expect((await desk()).slots.map(x=>x.booked)).toEqual([0,1])
  await expect(save({type:'stage',stage:'attended',id:one.id},store)).rejects.toThrow(/starts/)
  await pg.query('update recruitment.slots set starts=now()-interval \'1 hour\' where id=$1',[t.id])
  await save({type:'stage',stage:'attended',id:one.id},store)
  await expect(save({type:'stage',stage:'hired',id:one.id},store)).rejects.toMatchObject({status:403})
  await save({type:'stage',stage:'hired',id:one.id})
  expect((await desk()).activity[0].action).toContain('hired')
})
it('separates a job RSVP from an old sales ad and a later real purchase, ignores repeats and protects manual takeover',async()=>{
  await message('old','This humidifier is Rs 999',60,'out')
  await message('invite','Please attend a recruitment interview on Monday',50,'out')
  await message('accept','I will be present',40)
  await message('buy','I want to buy two portable fans',20)
  await message('other','Where is my delivery rider?',10,'in','23050000001')
  expect(await ingest(db)).toEqual([])
  expect(await ingest(db)).toEqual([])
  const {applicants}=await desk()
  expect(applicants).toHaveLength(1)
  expect(applicants[0].messages.map(m=>m.text)).toEqual(['I will be present'])
  const id=applicants[0].id
  await save({type:'take',id},store)
  await expect(save({type:'edit',name:'X',details:'',id})).rejects.toMatchObject({status:409})
  await expect(reserve(db,id,{revision:(await control(db)).revision,user:store.id,text:'Hello'})).rejects.toThrow(/conversation has changed/)
  expect(await recruitmentSignal({db,channel:'messenger',inboundId:'accept'})).toBe(true)
  expect(await recruitmentSignal({db,channel:'messenger',inboundId:'buy'})).toBe(false)
})
it('supports a fresh recruitment ad before the watcher and never replays a backlog on activation',async()=>{
  await pg.query("insert into inbox_ad_clicks values('messenger',$1,$2,'1212','MBM - Delivery Rider - 1',now()-interval '40 seconds')",[page,person])
  await message('lead','Interested')
  expect(await recruitmentSignal({db,channel:'messenger',inboundId:'lead'})).toBe(true)
  await ingest(db)
  const {applicants:[a],settings}=await desk()
  expect(a.draft).toBeNull()
  await save({type:'settings',settings:{...settings,intake:'open',mode:'automatic'}})
  expect(await reserve(db,a.id,{inbound:'lead'})).toBeNull()
  expect(await ingest(db)).toEqual([])
})
it('keeps a repeated delivery contractor request separate from a Messenger product ad and sales reply',async()=>{
  const request='Hello wanted to be your contractor for delivery'
  await pg.query("insert into inbox_ad_clicks values('messenger',$1,$2,'8282','MBM - Nail Free Glue - 1',now()-interval '100 seconds')",[page,person])
  await message('original',request,90)
  await message('sales','Nail Free Glue is Rs 475. Would you like to order?',60,'out')
  expect(await ingest(db)).toEqual([])
  const {applicants,settings}=await desk()
  expect(applicants).toHaveLength(1)
  const id=applicants[0].id
  expect(applicants[0].draft).toBeNull()
  await save({type:'settings',settings:{...settings,mode:'automatic',intake:'open'}})
  await pg.exec("update recruitment.control set mode_since=now()-interval '30 seconds'")
  expect(await reserve(db,id,{inbound:'original'})).toBeNull()
  await message('repeated',request,15)
  expect(await ingest(db)).toEqual([{id,inbound:'repeated'}])
  const current=(await desk()).applicants
  expect(current).toHaveLength(1)
  expect(current[0].messages.map(m=>m.text)).toEqual([request,request])
  expect(current[0].draft).toMatch(/rider recruitment/i)
  expect(JSON.stringify(current[0])).not.toMatch(/nail free glue|rs 475|would you like to order/i)
  expect(await reserve(db,id,{inbound:'original'})).toBeNull()
  const claim=await reserve(db,id,{inbound:'repeated'})
  expect(claim).toMatchObject({inbound:'repeated',text:current[0].draft})
  expect(await reserve(db,id,{inbound:'repeated'})).toBeNull()
  expect(await ingest(db)).toEqual([])
})
it('answers a contractor application once, then keeps the next purchase in sales',async()=>{
  await pg.exec("update recruitment.control set settings=settings||'{\"mode\":\"automatic\",\"intake\":\"open\"}'::jsonb")
  await pg.query("insert into inbox_ad_clicks values('messenger',$1,$2,'8282','MBM - Nail Free Glue - 1',now()-interval '100 seconds')",[page,person])
  await message('initial','Interested for contractor',90)
  const [opening]=await ingest(db)
  const first=await reserve(db,opening.id,opening)
  expect(first?.text).toMatch(/rider recruitment.*own vehicle/)
  await settle(db,first!,'greeting')
  await message('greeting',first!.text,80,'out')
  await message('how','Yes how to apply',45)
  await message('apply','Need to apply for contractor',12)
  expect(await ingest(db)).toEqual([{id:opening.id,inbound:'apply'}])
  const response=await reserve(db,opening.id,{inbound:'apply'})
  expect(response?.text).toMatch(/apply right here.*own vehicle/)
  expect(await reserve(db,opening.id,{inbound:'apply'})).toBeNull()
  await settle(db,response!,'how-to')
  await message('how-to',response!.text,8,'out')
  await message('product','Yes how to apply the nail free glue?',4)
  expect(await ingest(db)).toEqual([])
  expect((await desk()).applicants).toHaveLength(1)
})
it('continues a Messenger application after an AK 12 March vehicle answer and keeps a real order separate',async()=>{
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open"}'::jsonb`)
  await pg.query("insert into inbox_ad_clicks values('messenger',$1,$2,'8282','MBM - Nail Free Glue - 1',now()-interval '100 seconds')",[page,person])
  await message('new','Hello wanted to be your contractor for delivery',90)
  const [first]=await ingest(db)
  const opening=await reserve(db,first.id,first)
  expect(opening?.text).toMatch(/own vehicle.*town or village/i)
  await settle(db,opening!,'ask-vehicle')
  await message('ask-vehicle',opening!.text,65,'out')
  const details='Yes i have an ak 12 march i live in curepipe'
  await message('vehicle',details,40)
  expect(await ingest(db)).toEqual([{id:first.id,inbound:'vehicle'}])
  const {applicants}=await desk()
  expect(applicants).toHaveLength(1)
  expect(applicants[0].id).toBe(first.id)
  expect(applicants[0].messages.at(-1)?.text).toBe(details)
  const next=await reserve(db,first.id,{inbound:'vehicle'})
  expect(next?.text).toMatch(/driving licence.*full-time or part-time/i)
  expect(next?.text).not.toMatch(/vehicle|town|village|glue|order/i)
  expect(next?.text.match(/\?/g)).toHaveLength(2)
  await settle(db,next!,'ask-licence')
  await message('ask-licence',next!.text,25,'out')
  expect(await reserve(db,first.id,{inbound:'vehicle'})).toBeNull()
  expect(await ingest(db)).toEqual([])
  await message('purchase','I want to buy Nail Free Glue with my order AK-1023456',10)
  expect(await ingest(db)).toEqual([])
  expect(await recruitmentSignal({db,channel:'messenger',inboundId:'purchase'})).toBe(false)
  expect((await desk()).applicants[0].messages.map(m=>m.text)).toEqual([
    'Hello wanted to be your contractor for delivery',opening!.text,details,next!.text,
  ])
})
it('clarifies the Destockage district after separate Yes and Grand port ? messages without inferring agreement',async()=>{
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open"}'::jsonb`)
  const dbm=(id:string,body:string,age:number,dir='in')=>message(id,body,age,dir,person,AUTOPILOT_BUSINESSES.destockage.pageId)
  await dbm('recruiting','Hello are you recruiting ?',95)
  const [first]=await ingest(db)
  const opening=await reserve(db,first.id,first)
  expect(opening?.text).toMatch(/own vehicle.*town or village/i)
  await settle(db,opening!,'questions')
  await dbm('questions',opening!.text,80,'out')
  await dbm('yes','Yes',54)
  await dbm('district','Grand port ?',43)
  expect(await ingest(db)).toEqual([{id:first.id,inbound:'district'}])
  expect(await reserve(db,first.id,{inbound:'yes'})).toBeNull()
  expect(await contextForReading(db,first.id,'district')).toBeNull()
  const clarification=await reserve(db,first.id,{inbound:'district'})
  expect(clarification?.text).toMatch(/live.*Grand Port.*work.*town or village/i)
  expect(clarification?.text).not.toMatch(/confirmed|booked|licence|interview|order/i)
  await settle(db,clarification!,'clarified')
  await dbm('clarified',clarification!.text,33,'out')
  expect(await reserve(db,first.id,{inbound:'district'})).toBeNull()
  expect(await ingest(db)).toEqual([])
  expect((await desk()).applicants).toMatchObject([{business:'DBM',stage:'new',slotId:null,sendStatus:'sent'}])
})

async function messengerClarification(){
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open"}'::jsonb`)
  await pg.query("insert into inbox_ad_clicks values('messenger',$1,$2,'8282','MBM - Nail Free Glue - 1',now()-interval '120 seconds')",[page,person])
  let applicantId:string|undefined
  async function exchange(inbound:string,body:string,seconds:number){
    await message(inbound,body,seconds)
    const pending=await ingest(db)
    expect(pending).toHaveLength(1)
    applicantId??=pending[0].id
    expect(pending[0]).toEqual({id:applicantId,inbound})
    const claim=await reserve(db,applicantId,{inbound})
    expect(claim,`Expected a recruitment reply to ${inbound}`).toBeTruthy()
    await settle(db,claim!,'reply-'+inbound)
    await message('reply-'+inbound,claim!.text,seconds-10,'out')
    expect(await reserve(db,applicantId,{inbound})).toBeNull()
    return claim!.text
  }
  expect(await exchange('new','Hello wanted to be your contractor for delivery',110)).toMatch(/own vehicle.*town or village/i)
  expect(await exchange('vehicle','Yes i have an ak 12 march i live in curepipe',85)).toMatch(/driving licence.*full-time or part-time/i)
  const clarification=await exchange('licence','Yes i have a driving licence fill time',60)
  expect(clarification).toMatch(/did you mean.*full-time.*\?/i)
  expect(clarification.match(/\?/g)).toHaveLength(1)
  expect(clarification).not.toMatch(/licence|part-time|vehicle|town|village/i)
  return {applicantId:applicantId!,exchange,clarification}
}
it('does not treat a bare yes to a later native staff question as confirmation of full-time work',async()=>{
  const {applicantId}=await messengerClarification()
  await message('native-staff','Have you applied for this rider job before?',40,'out')
  await message('answer-staff','Yes',25)
  await ingest(db)
  expect(await reserve(db,applicantId,{inbound:'answer-staff'})).toBeNull()
  const {applicants}=await desk()
  expect(applicants).toHaveLength(1)
  expect(applicants[0]).toMatchObject({id:applicantId,stage:'new',slotId:null})
  expect(applicants[0].messages.at(-1)).toMatchObject({direction:'in',text:'Yes'})
  expect(applicants[0].messages.filter(m=>m.direction==='out')).toHaveLength(3)
})
it.each(['Yes','Full time'])('clarifies “fill time” once and acknowledges the same Messenger applicant once after “%s”',async answer=>{
  const {applicantId,exchange,clarification}=await messengerClarification()
  const acknowledgement=await exchange('availability',answer,35)
  expect(acknowledgement).toMatch(/received/i)
  expect(acknowledgement).not.toMatch(/hir(?:e|ing)|shortlist|book|scheduled|accepted|\?/i)
  await message('repeat',answer,10)
  await ingest(db)
  expect(await reserve(db,applicantId,{inbound:'repeat'})).toBeNull()
  expect(await ingest(db)).toEqual([])
  const {applicants}=await desk()
  expect(applicants).toHaveLength(1)
  expect(applicants[0]).toMatchObject({id:applicantId,stage:'new',slotId:null})
  expect(applicants[0].messages).toHaveLength(9)
  expect(applicants[0].messages.at(-1)).toMatchObject({direction:'in',text:answer})
  const sent=applicants[0].messages.filter(m=>m.direction==='out').map(m=>m.text)
  expect(sent).toHaveLength(4)
  expect(sent.filter(text=>/did you mean/i.test(text))).toEqual([clarification])
  expect(sent.filter(text=>/received/i.test(text))).toEqual([acknowledgement])
  expect(sent.join(' ')).not.toMatch(/glue|order|Rs \d/i)
})
it.each(['Yes','Yes, that’s right'])('answers the application question and remembers “%s” nine seconds earlier in the same scan',async answer=>{
  const {applicantId,exchange}=await messengerClarification()
  await message('confirm-full',answer,43)
  await message('how','How to apply ?',34)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'how'}])
  expect(await reserve(db,applicantId,{inbound:'confirm-full'})).toBeNull()
  const claim=await reserve(db,applicantId,{inbound:'how'})
  expect(claim?.text).toMatch(/appl(?:y|ied|ication)|received/i)
  expect(claim?.text).toMatch(/here|chat|conversation|messenger/i)
  expect(claim?.text).toMatch(/full[- ]time/i)
  expect(claim?.text).not.toMatch(/\?|part[- ]time|glue|order|hired|scheduled|booked/i)
  await settle(db,claim!,'how-answer')
  await message('how-answer',claim!.text,26,'out')
  expect(await reserve(db,applicantId,{inbound:'how'})).toBeNull()
  expect(await ingest(db)).toEqual([])
  const next=await exchange('next','What are the next steps?',15)
  expect(next).toMatch(/team/i)
  expect(next).toMatch(/review|check|look (?:at|over)/i)
  expect(next).not.toMatch(/\?|part[- ]time|hired|scheduled|booked|glue|order/i)
  expect(await ingest(db)).toEqual([])
  const {applicants}=await desk()
  expect(applicants).toHaveLength(1)
  expect(applicants[0]).toMatchObject({id:applicantId,stage:'new',slotId:null})
  expect(applicants[0].messages.slice(-5).map(m=>[m.direction,m.text])).toEqual([
    ['in',answer],['in','How to apply ?'],['out',claim!.text],['in','What are the next steps?'],['out',next],
  ])
})
it('uses only the configured own-vehicle rate for a pay question after an AK 12 March application',async()=>{
  const {exchange}=await messengerClarification()
  const {settings}=await control(db)
  try {
    await pg.exec(`update recruitment.control set settings=settings||'{"rate":83}'::jsonb`)
    expect(await exchange('full','Full time',35)).toMatch(/received/i)
    const reply=await exchange('pay','How much do you pay?',15)
    expect(reply).toMatch(/Rs 83\b/)
    expect(reply).toMatch(/successful.*delivery/i)
    expect(reply).not.toMatch(/75|monthly|salary|without a vehicle|glue|order/i)
  } finally {
    await pg.query('update recruitment.control set settings=$1',[JSON.stringify(settings)])
  }
})
it.each([
  ['native question','Yes'],
  ['complaint','I have a complaint'],
  ['cancellation','Please cancel my application'],
])('defers a grouped application question after a %s',async(kind,body)=>{
  const {applicantId}=await messengerClarification()
  if(kind==='native question') await message('staff-question','Have you applied for this rider job before?',47,'out')
  await message('first',body,40)
  await message('how','How to apply ?',31)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'how'}])
  expect(await reserve(db,applicantId,{inbound:'how'})).toBeNull()
  expect(await ingest(db)).toEqual([])
  const [a]=(await desk()).applicants
  expect(a).toMatchObject({id:applicantId,stage:'new',slotId:null})
  expect(a.messages.filter(m=>m.direction==='out')).toHaveLength(3)
  expect(a.messages.at(-1)).toMatchObject({direction:'in',text:'How to apply ?'})
})
const infoText = 'Hello! Can I get more info on this?'
async function openingFromWhatsApp(body: string, source: 'ad' | 'post', adId = '101', rawId = adId) {
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","adIds":["101","202"]}'::jsonb`)
  await pg.query("insert into whatsapp_conversations values($1,$2,'Applicant',now())",[number,person])
  const raw = {id:'wa-open',from:person,text:{body},_inbox:{contentSource:'webhook'},
    referral:{source_type:source,source_id:rawId,headline:'Made By Moris',body:'APPLY NOW'}}
  await pg.query(`insert into whatsapp_messages values($1,$2,'wa-open','in',$3,now()-interval '15 seconds',$4::jsonb,$5,'Made By Moris','text',null)`,
    [number,person,body,JSON.stringify(raw),adId])
  return ingest(db)
}

it.each([
  ['ad', '101',infoText,/rider recruitment.*own vehicle.*town or village/i],
  ['ad', '101','APPLY NOW',/rider recruitment.*own vehicle/i],
  ['post','202','Hello! Can I get more info?',/rider recruitment.*own vehicle/i],
  ['post','202','Hi, can I apply now?',/rider recruitment.*own vehicle/i],
  ['post','202','Bonjour ! Puis-je en savoir plus à ce sujet ?',/recrutement de livreurs.*véhicule.*village/i],
  ['post','202','Hello i’m interested',/rider recruitment.*own vehicle/i],
] as const)('answers the verified WhatsApp %s opening once, even without a model reading (%s, %s)',async(source,adId,body,expected)=>{
  const [opening]=await openingFromWhatsApp(body,source,adId)
  expect(await recruitmentSignal({db,channel:'whatsapp',inboundId:'wa-open'})).toBe(true)
  expect(await contextForReading(db,opening.id,opening.inbound)).toBeNull()
  const claim=await reserve(db,opening.id,opening)
  expect(claim?.text).toMatch(expected)
  expect(claim?.text).not.toMatch(/\brs\b|order|livraison|interview/i)
  expect(claim?.applicant.slot_id).toBeNull()
  expect(await reserve(db,opening.id,opening)).toBeNull()
  expect(await ingest(db)).toEqual([])
})

it('leaves unrelated sources and explicit shopping in Sales and fails closed on mismatched referral data',async()=>{
  expect(await openingFromWhatsApp(infoText,'ad','404')).toEqual([])
  await pg.exec('delete from whatsapp_messages; delete from whatsapp_conversations')
  expect(await openingFromWhatsApp('I want to buy a fan','ad')).toEqual([])
  await pg.exec('delete from whatsapp_messages; delete from whatsapp_conversations')
  const [opening]=await openingFromWhatsApp(infoText,'ad','101','404')
  expect(await reserve(db,opening.id,opening)).toBeNull()
})

it('rechecks the approved source and the latest WhatsApp message before sending an opening',async()=>{
  const [opening]=await openingFromWhatsApp(infoText,'post','202')
  await pg.exec(`update recruitment.control set settings=settings||'{"adIds":[]}'::jsonb`)
  expect(await reserve(db,opening.id,opening)).toBeNull()
  await pg.exec(`update recruitment.control set settings=settings||'{"adIds":["202"]}'::jsonb`)
  await pg.query(`insert into whatsapp_messages values($1,$2,'human','out','Already answered',now(),'{}',null,null,'text','sent')`,[number,person])
  expect(await reserve(db,opening.id,opening)).toBeNull()
})

it('requires a direct referral for the fixed Messenger greeting and leaves interview consent untouched',async()=>{
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","adIds":["101"]}'::jsonb`)
  await message('first',infoText)
  await pg.exec(`update messenger_messages set raw=raw||'{"referral":{"ad_id":"101"}}'::jsonb`)
  const [opening]=await ingest(db)
  expect(await contextForReading(db,opening.id,opening.inbound)).toBeNull()
  expect((await reserve(db,opening.id,opening))?.text).toMatch(/rider recruitment/i)
  expect((await desk()).applicants[0].slotId).toBeNull()
})

it('answers a plain WhatsApp delivery contractor enquiry without an ad or prior job history',async()=>{
  const body='Can I work as a delivery contractor?'
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open"}'::jsonb`)
  await pg.query("insert into whatsapp_conversations values($1,$2,'Applicant',now())",[number,person])
  await pg.query(`insert into whatsapp_messages values($1,$2,'wa-job','in',$3,now()-interval '15 seconds',$4::jsonb,null,null,'text',null)`,
    [number,person,body,JSON.stringify({id:'wa-job',from:person,text:{body},_inbox:{contentSource:'webhook'}})])
  const pending=await ingest(db)
  expect(pending).toHaveLength(1)
  const claim=await reserve(db,pending[0].id,pending[0])
  expect(claim).toMatchObject({inbound:'wa-job',applicant:{channel:'whatsapp'}})
  expect(claim?.text).toMatch(/rider recruitment/i)
  expect(claim?.text).toMatch(/own vehicle/i)
  expect(await ingest(db)).toEqual([])
})
it('reserves once, blocks expired replies, and never retries unknown outcomes',async()=>{
  await message('lead','Are you hiring riders?')
  await ingest(db)
  const {applicants:[a],revision}=await desk()
  const claim=await reserve(db,a.id,{user:admin.id,revision,text:'Please let us know your area.'})
  expect(claim).toBeTruthy()
  await expect(reserve(db,a.id,{user:admin.id,revision,text:'Duplicate'})).rejects.toMatchObject({status:409})
  await settle(db,claim!,null)
  expect((await desk()).applicants[0]).toMatchObject({sendStatus:'unknown',canReply:false})
  await pg.exec("update recruitment.turns set status=null,received=now()-interval '25 hours'")
  expect((await desk()).applicants[0]).toMatchObject({canReply:false,reason:expect.stringMatching(/closed/)})
})
it('withholds mixed orders and never copies customer issue text to store staff',async()=>{
  await message('lead','I want a job and a refund on my order')
  await ingest(db)
  const a=(await desk()).applicants[0]
  expect(a.canReply).toBe(false)
  expect(JSON.stringify(a)).not.toContain('refund')
})
it('monitors WhatsApp failures, ignores imported history, and stops staff takeover from sending automatically',async()=>{
  await pg.query("insert into whatsapp_conversations values($1,$2,'Rider',now())",[number,person])
  await pg.query(`insert into whatsapp_messages values($1,$2,'wa1','in','Are you hiring riders?',now()-interval '15 seconds',$3::jsonb,null,null,'text',null),
    ($1,$2,'wa2','in','I want a job',now()-interval '30 seconds','{"imported":true}',null,null,'text',null)`,
    [number,person,JSON.stringify({id:'wa1',from:person,text:{body:'Are you hiring riders?'},_inbox:{contentSource:'webhook'}})])
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open"}'::jsonb`)
  const [key]=await ingest(db)
  expect((await desk()).applicants[0].messages).toHaveLength(1)
  await save({type:'take',id:key.id},store)
  expect(await reserve(db,key.id,key)).toBeNull()
  const claim=await reserve(db,key.id,{user:store.id,revision:(await control(db)).revision,text:'Thanks.'})
  await settle(db,claim!,'out1')
  await pg.query(`insert into whatsapp_messages values($1,$2,'out1','out','Thanks.',now(),'{}',null,null,'text','failed')`,[number,person])
  await ingest(db)
  expect((await desk()).applicants[0]).toMatchObject({sendStatus:'failed',canReply:false})
})
it('reserves a single approved automatic answer for a new enquiry and none once paused',async()=>{
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open"}'::jsonb`)
  await message('new-one','Are you hiring delivery riders?')
  await message('new-two','I want a rider job',20,'in','23050000002')
  const [first,second]=await ingest(db)
  const automatic=await reserve(db,first.id,first)
  expect(automatic?.text).toMatch(/recruitment/)
  expect(await reserve(db,first.id,first)).toBeNull()
  await save({type:'pause'},admin)
  expect(await reserve(db,second.id,second)).toBeNull()
})

async function openInterviewWindow(){
  await pg.exec(`update recruitment.control set settings=settings||'{"invite":false,"location":"Made By Moris Office, La Marie"}'::jsonb`)
  await save({type:'createWindow',start:'2088-01-05T06:00:00Z',end:'2088-01-05T08:00:00Z',autoInvite:true})
}

async function completedBeforeWindow(){
  const {applicantId,exchange}=await messengerClarification()
  const receipt=await exchange('full','Full time',35)
  expect(receipt).toMatch(/received/i)
  expect(receipt).not.toMatch(/interview/i)
  return applicantId
}

async function unansweredWhy(){
  const applicantId=await completedBeforeWindow()
  // Reproduce the old receipt and the channel timeline before the next scan.
  const original='Thank you. We’ve received your rider application details. Our team will review them.'
  await pg.query("update recruitment.turns set reply=$1 where inbound_id='full'",[original])
  await pg.query("update messenger_messages set body=$1,raw=jsonb_set(raw,'{message,text}',to_jsonb($1::text)) where mid='reply-full'",[original])
  await pg.exec(`update inbox_ad_clicks set clicked_at=clicked_at-interval '370 seconds';
    update messenger_messages set created_at=created_at-interval '370 seconds';
    update recruitment.turns set received=received-interval '370 seconds',
      claimed=received-interval '365 seconds',sent_at=received-interval '360 seconds';
    update recruitment.control set last_scan=now()-interval '350 seconds';`)
  await message('why','Why ?',345)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'why'}])
  // The first question was already picked up but never answered. Do not replay it.
  await openInterviewWindow()
  expect(await ingest(db)).toEqual([])
  return applicantId
}

it('offers one open interview when a previously acknowledged applicant follows “Why ?” with “??” 329 seconds later',async()=>{
  const applicantId=await unansweredWhy()
  await message('nudge','??',16)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'nudge'}])
  expect(await reserve(db,applicantId,{inbound:'why'})).toBeNull()
  expect(await contextForReading(db,applicantId,'nudge')).toBeNull()
  const offer=await reserve(db,applicantId,{inbound:'nudge'})
  expect(offer,'A delayed nudge after an unanswered application question should receive the new invitation').toBeTruthy()
  expect(offer?.text).toMatch(/interview/i)
  expect(offer?.text).toMatch(/10:00.*12:00/)
  expect(offer?.text).toContain('Made By Moris Office, La Marie')
  expect(offer?.text).toMatch(/character|morality/i)
  expect(offer?.text).toContain('photocopy of your National ID card')
  expect(offer?.text).toMatch(/\bBRN\b/i)
  expect(offer?.text).not.toMatch(/\b(?:glue|order|booked|scheduled|hired)\b/i)
  await settle(db,offer!,'invite')
  await message('invite',offer!.text,12,'out')
  expect(await reserve(db,applicantId,{inbound:'nudge'})).toBeNull()
  expect(await ingest(db)).toEqual([])
  const {applicants,slots}=await desk()
  expect(applicants[0]).toMatchObject({id:applicantId,stage:'new',slotId:null})
  expect(applicants[0].messages.filter(m=>m.direction==='out' && m.text.includes('La Marie'))).toHaveLength(1)
  expect(slots[0].booked).toBe(0)
  await message('attending','YES',5)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'attending'}])
  const confirmation=await reserve(db,applicantId,{inbound:'attending'})
  expect(confirmation?.text).toMatch(/interview/i)
  await settle(db,confirmation!,'confirmed')
  expect(await reserve(db,applicantId,{inbound:'attending'})).toBeNull()
  const booked=await desk()
  expect(booked.applicants[0]).toMatchObject({id:applicantId,stage:'scheduled',slotId:slots[0].id})
  expect(booked.slots[0].booked).toBe(1)
})

it.each(['native reply','mixed enquiry'])('keeps a delayed nudge with staff after a %s',async scenario=>{
  const applicantId=await unansweredWhy()
  if(scenario==='native reply') await message('staff','Do you still want this rider job?',90,'out')
  else await message('mixed','I want a rider job and a refund for my order',90)
  await message('nudge','??',16)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'nudge'}])
  expect(await reserve(db,applicantId,{inbound:'nudge'})).toBeNull()
  const {applicants,slots}=await desk()
  expect(applicants[0]).toMatchObject({id:applicantId,stage:'new',slotId:null})
  expect(slots[0].booked).toBe(0)
})

it('explains the team review for “Why ?” after a receipt when there is no open interview window',async()=>{
  const applicantId=await completedBeforeWindow()
  await message('why','Why ?',15)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'why'}])
  const answer=await reserve(db,applicantId,{inbound:'why'})
  expect(answer,'The applicant should receive an explanation of the review').toBeTruthy()
  expect(answer?.text).toMatch(/team/i)
  expect(answer?.text).toMatch(/review|check|look (?:at|over)/i)
  expect(answer?.text).not.toMatch(/booked|scheduled|hired|La Marie|BRN|glue/i)
  expect((await desk()).applicants[0]).toMatchObject({id:applicantId,stage:'new',slotId:null})
})

it.each([false,true])('allows only the offer and consent after five replies, including an older review explanation (%s)',async legacy=>{
  const applicantId=await completedBeforeWindow()
  await message('why','Why ?',20)
  await ingest(db)
  const explanation=await reserve(db,applicantId,{inbound:'why'})
  expect(explanation?.text).toMatch(/review/i)
  await settle(db,explanation!,'review')
  const reply=legacy?'You’ve already applied through this chat. Our team will review your details. There’s no need to apply again.':explanation!.text
  if(legacy) await pg.query("update recruitment.turns set reply=$1 where inbound_id='why'",[reply])
  await message('review',reply,16,'out')
  expect((await pg.query("select count(*)::int n from recruitment.turns where claimed is not null")).rows).toEqual([{n:5}])
  await openInterviewWindow()
  expect(await ingest(db)).toEqual([])
  await message('next','When is the next interview?',9)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'next'}])
  const invitation=await reserve(db,applicantId,{inbound:'next'})
  expect(invitation?.text).toMatch(/La Marie[\s\S]+YES/)
  expect((await desk()).slots[0].booked).toBe(0)
  await settle(db,invitation!,'offer')
  await message('offer',invitation!.text,7,'out')
  await message('consent','YES',4)
  await ingest(db)
  expect((await reserve(db,applicantId,{inbound:'consent'}))?.text).toMatch(/interview is confirmed/)
  expect(await reserve(db,applicantId,{inbound:'consent'})).toBeNull()
  expect((await desk()).slots[0].booked).toBe(1)
})

it('does not extend the five-reply limit for normal questions',async()=>{
  const {applicantId,exchange}=await messengerClarification()
  await exchange('full','Full time',37)
  await exchange('next','Why?',22)
  await message('pay','How much do you pay?',6)
  await ingest(db)
  expect((await desk()).applicants[0].draft).toMatch(/Rs 75/)
  expect(await reserve(db,applicantId,{inbound:'pay'})).toBeNull()
})

it.each(['takeover','paused','closed','faq off','collection off','resolved','withdrawn','timed out'])(
  'keeps follow-up invitations off after %s',async scenario=>{
    const id=await unansweredWhy()
    if(scenario==='takeover') await save({type:'take',id},store)
    if(scenario==='paused') await save({type:'pause'})
    if(scenario==='closed') await pg.exec("update recruitment.control set settings=jsonb_set(settings,'{intake}','\"closed\"')")
    if(scenario==='faq off') await pg.exec("update recruitment.control set settings=jsonb_set(settings,'{faq}','false')")
    if(scenario==='collection off') await pg.exec("update recruitment.control set settings=jsonb_set(settings,'{collect}','false')")
    if(scenario==='resolved') await save({type:'resolve',id})
    if(scenario==='withdrawn') await save({type:'stage',stage:'withdrawn',id})
    if(scenario==='timed out') await pg.exec("update recruitment.turns set received=received-interval '25 hours' where status='sent'")
    await message('nudge','??',16)
    await ingest(db)
    expect(await reserve(db,id,{inbound:'nudge'})).toBeNull()
    expect((await desk()).slots[0].booked).toBe(0)
  })

it('does not accept YES to an application receipt as consent to a newly opened interview',async()=>{
  const applicantId=await completedBeforeWindow()
  await openInterviewWindow()
  await message('yes-without-offer','YES',15)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'yes-without-offer'}])
  expect(await reserve(db,applicantId,{inbound:'yes-without-offer'})).toBeNull()
  const {applicants,slots}=await desk()
  expect(applicants[0]).toMatchObject({id:applicantId,stage:'new',slotId:null})
  expect(slots[0].booked).toBe(0)
})

async function offeredInterview(atPersonalLimit=false){
  const {applicantId,exchange}=await messengerClarification()
  if(atPersonalLimit) await exchange('pay-before-offer','How much do you pay?',46)
  await openInterviewWindow()
  const invitation=await exchange('available','Full time',33)
  expect(invitation).toMatch(/interview/i)
  expect(invitation).toMatch(/10:00.*12:00/)
  expect(invitation).toContain('Made By Moris Office, La Marie')
  expect(invitation).toMatch(/character|morality/i)
  expect(invitation).toMatch(/\bBRN\b/i)
  expect(invitation).toContain('photocopy of your National ID card')
  expect(invitation).toContain('don’t send documents in chat')
  expect(invitation).not.toMatch(/\b(?:NIC|CV|passport|hired|scheduled|booked)\b/i)
  const {applicants,slots,settings}=await desk()
  expect(settings.invite).toBe(false)
  expect(applicants).toHaveLength(1)
  expect(applicants[0]).toMatchObject({id:applicantId,stage:'new',slotId:null})
  expect(applicants[0].messages.filter(m=>m.direction==='out' && m.text.includes('La Marie'))).toHaveLength(1)
  expect(slots).toHaveLength(1)
  expect(slots[0].booked).toBe(0)
  return {applicantId,slotId:slots[0].id}
}

async function delayedDateQuestion(nativeReply=false){
  const {applicantId}=await offeredInterview()
  // Two scans, seven minutes apart, with the first question still unanswered.
  await pg.exec(`update messenger_messages set created_at=created_at-interval '470 seconds';
    update recruitment.turns set received=received-interval '470 seconds',
      claimed=received-interval '465 seconds',sent_at=received-interval '460 seconds';
    update recruitment.control set last_scan=now()-interval '450 seconds';`)
  await message('other-date','Any other date ?',440)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'other-date'}])
  if(nativeReply) await message('staff','Do you still want to apply for this rider job?',85,'out')
  await message('nudge','?',20)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'nudge'}])
  return applicantId
}

it('answers a delayed date nudge once and never books a YES to a day preference question',async()=>{
  const id=await delayedDateQuestion()
  expect(await reserve(db,id,{inbound:'other-date'})).toBeNull()
  expect(await contextForReading(db,id,'nudge')).toBeNull()
  const reply=await reserve(db,id,{inbound:'nudge'})
  expect(reply?.text).toMatch(/5 January 2088.*10:00.*12:00/)
  expect(reply?.text).toMatch(/(?:which|what) (?:other )?(?:day|date).*\?/i)
  expect(reply?.text).not.toMatch(/reply yes|confirmed|booked|glue/i)
  await settle(db,reply!,'day-preference')
  await message('day-preference',reply!.text,15,'out')
  expect(await reserve(db,id,{inbound:'nudge'})).toBeNull()
  expect(await ingest(db)).toEqual([])
  await message('generic-yes','YES',5)
  expect(await ingest(db)).toEqual([{id,inbound:'generic-yes'}])
  expect(await reserve(db,id,{inbound:'generic-yes'})).toBeNull()
  const {applicants,slots}=await desk()
  expect(applicants[0]).toMatchObject({stage:'new',slotId:null})
  expect(slots[0].booked).toBe(0)
})

it('offers only an enabled alternative and books that day only after explicit YES',async()=>{
  const {applicantId:id}=await offeredInterview()
  await save({type:'createWindow',start:'2088-01-06T06:00:00Z',end:'2088-01-06T08:00:00Z',autoInvite:false})
  await save({type:'createWindow',start:'2088-01-07T06:00:00Z',end:'2088-01-07T08:00:00Z',autoInvite:true})
  await message('alternative','Any other date ?',18)
  expect(await ingest(db)).toEqual([{id,inbound:'alternative'}])
  expect(await contextForReading(db,id,'alternative')).toBeNull()
  const offer=await reserve(db,id,{inbound:'alternative'})
  expect(offer?.text).toMatch(/7 January 2088.*10:00.*12:00/)
  expect(offer?.text).toContain('Reply YES to confirm')
  expect(offer?.text).not.toContain('6 January')
  await settle(db,offer!,'new-offer')
  await message('new-offer',offer!.text,12,'out')
  expect((await desk()).slots.map(s=>s.booked)).toEqual([0,0,0])
  await message('agree','YES',5)
  expect(await ingest(db)).toEqual([{id,inbound:'agree'}])
  const confirmation=await reserve(db,id,{inbound:'agree'})
  expect(confirmation?.text).toMatch(/confirmed.*7 January 2088/i)
  await settle(db,confirmation!,'new-confirmation')
  expect(await reserve(db,id,{inbound:'agree'})).toBeNull()
  const {applicants,slots}=await desk()
  expect(applicants[0]).toMatchObject({stage:'scheduled',slotId:slots[2].id})
  expect(slots.map(s=>s.booked)).toEqual([0,0,1])
})

it.each(['native reply','takeover','paused window'])('stops a delayed alternate-date answer after a %s',async scenario=>{
  const id=await delayedDateQuestion(scenario==='native reply')
  if(scenario==='takeover') await save({type:'take',id},store)
  if(scenario==='paused window') await save({type:'windowState',id:(await desk()).slots[0].id,paused:true})
  expect(await reserve(db,id,{inbound:'nudge'})).toBeNull()
  expect((await desk()).slots[0].booked).toBe(0)
})

it.each([false,true])('books only the offered open interview on explicit consent, including at the normal personal cap (%s)',async atLimit=>{
  const {applicantId,slotId}=await offeredInterview(atLimit)
  const counts=await pg.query(`select count(*)::int as replies from recruitment.turns
    where applicant_id=$1 and claimed>now()-interval '1 hour'`,[applicantId])
  expect(counts.rows).toEqual([{replies:atLimit?5:4}])
  await message('consent','Yes',15)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'consent'}])
  const claim=await reserve(db,applicantId,{inbound:'consent'})
  expect(claim?.text).toMatch(/interview/i)
  expect(claim?.text).not.toMatch(/\bhired\b|got the job|job offer/i)
  expect(await reserve(db,applicantId,{inbound:'consent'})).toBeNull()
  await settle(db,claim!,'confirmed')
  await message('confirmed',claim!.text,10,'out')
  expect(await ingest(db)).toEqual([])
  expect(await reserve(db,applicantId,{inbound:'consent'})).toBeNull()
  const {applicants,slots}=await desk()
  expect(applicants).toHaveLength(1)
  expect(applicants[0]).toMatchObject({id:applicantId,stage:'scheduled',slotId})
  expect(slots[0]).toMatchObject({id:slotId,booked:1})
})

it.each(['native question','ambiguous consent','paused window','staff booking'])('does not book or replace a visit after a %s',async scenario=>{
  const {applicantId,slotId}=await offeredInterview()
  let staffSlot:string|null=null
  if(scenario==='native question') await message('staff-intervened','Do you still want to apply for this rider job?',20,'out')
  if(scenario==='paused window') await save({type:'windowState',id:slotId,paused:true})
  if(scenario==='staff booking'){
    await save({type:'createSlot',start:'2088-01-06T06:00:00Z',capacity:2})
    staffSlot=(await desk()).slots.find(s=>s.id!==slotId)!.id
    await save({type:'book',id:applicantId,slotId:staffSlot})
  }
  await message('answer',scenario==='ambiguous consent'?'Maybe':'Yes',15)
  expect(await ingest(db)).toEqual([{id:applicantId,inbound:'answer'}])
  expect(await reserve(db,applicantId,{inbound:'answer'})).toBeNull()
  const {applicants,slots}=await desk()
  expect(applicants[0]).toMatchObject({id:applicantId,stage:staffSlot?'scheduled':'new',slotId:staffSlot})
  expect(slots.find(s=>s.id===slotId)?.booked).toBe(0)
})

it('checks the actual pending group again after AI interpretation and keeps model text out of the reply',async()=>{
  const {applicantId}=await messengerClarification()
  await message('confirm-full','Yes',43)
  await message('how','How to apply ?',34)
  await ingest(db)
  const source=await contextForReading(db,applicantId,'how')
  expect(source?.slice(-3)).toEqual([
    {role:'team',text:expect.stringMatching(/did you mean/i),pending:false},
    {role:'applicant',text:'Yes',pending:true},
    {role:'applicant',text:'How to apply ?',pending:true},
  ])
  const reading={language:'en',intent:'apply',affirmative:true} as const
  const interpretation={source:JSON.stringify(source),reading}
  expect(await reserve(db,applicantId,{inbound:'how',interpretation:{...interpretation,source:'[]'}})).toBeNull()
  expect(await reserve(db,applicantId,{inbound:'how',interpretation:{...interpretation,reading:{...reading,intent:'staff'}}})).toBeNull()
  await message('answered','Our staff have answered',10,'out')
  expect(await reserve(db,applicantId,{inbound:'how',interpretation})).toBeNull()
  expect(await contextForReading(db,applicantId,'how')).toBeNull()
})
it('keeps direct interview agreement away from the model and flags a failed send without duplicating the visit',async()=>{
  const {applicantId,slotId}=await offeredInterview()
  await message('consent','Yes',15)
  await ingest(db)
  expect(await contextForReading(db,applicantId,'consent')).toBeNull()
  const claim=await reserve(db,applicantId,{inbound:'consent'})
  expect(claim).toBeTruthy()
  await settle(db,claim!,null)
  expect(await reserve(db,applicantId,{inbound:'consent'})).toBeNull()
  const {applicants,slots}=await desk()
  expect(slots[0].booked).toBe(1)
  expect(applicants[0]).toMatchObject({stage:'scheduled',slotId,sendStatus:'unknown',reason:expect.stringMatching(/not confirmed/)})
})

it('continues a split rider enquiry through pay, documents and one confirmed visit',async()=>{
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open","rate":85}'::jsonb`)
  await openInterviewWindow()
  let index=0,age=114
  async function answer(...texts:string[]){
    const seq=++index
    for (const [i,text] of texts.entries()) await message('in-'+seq+'-'+i,text,age-=6)
    const entries=await ingest(db)
    expect(entries).toHaveLength(1)
    const [entry]=entries
    const result=await reserve(db,entry.id,entry)
    expect(result, texts.join(' / ')).toBeTruthy()
    await settle(db,result!,'reply-'+seq)
    await message('reply-'+seq,result!.text,age-=5,'out')
    expect(await reserve(db,entry.id,entry)).toBeNull()
    return result!.text
  }
  expect(await answer("Hi Are you looking for drivers? I've my own vehicle")).toMatch(/town or village.*driving licence/)
  const next=await answer('Goodlands','Yes since 2017')
  expect(next).toMatch(/full-time or part-time/)
  expect(next).not.toMatch(/licence|vehicle|village/)
  expect(await answer('What is the rate per parcel?')).toMatch(/Rs 85 per successful customer delivery[\s\S]*full-time/)
  expect(await answer('Full time')).toMatch(/La Marie[\s\S]*Reply YES/)
  expect(await answer('Do I need a BRN?')).toMatch(/without a BRN[\s\S]*Reply YES/)
  expect((await desk()).slots[0].booked).toBe(0)
  expect(await answer('Yes, I can attend')).toContain('interview is confirmed')
  const d=await desk()
  expect(d.applicants[0]).toMatchObject({stage:'scheduled',intake:{home:'Goodlands',vehicle:'own',licence:'valid',availability:'full'}})
  expect(d.slots[0].booked).toBe(1)
})

it('does not ask for both licence and vehicle with a single ambiguous yes',async()=>{
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open"}'::jsonb`)
  await message('start-job','Are you recruiting riders?',90)
  const [first]=await ingest(db)
  const opening=await reserve(db,first.id,first)
  await settle(db,opening!,'reply-start')
  await message('reply-start',opening!.text,75,'out')
  await message('town','quatre borne',60)
  const [entry]=await ingest(db)
  const next=await reserve(db,entry.id,entry)
  expect(next?.text).toContain('own vehicle')
  expect(next?.text).not.toMatch(/town|licence/)
  await settle(db,next!,'vehicle-question')
  await message('vehicle-question',next!.text,45,'out')
  await message('yes-now','Yes i do',30)
  const [yes]=await ingest(db)
  const follow=await reserve(db,yes.id,yes)
  expect(follow?.text).toMatch(/licence.*full-time/)
  expect(follow?.text).not.toMatch(/town|vehicle/)
  expect((await desk()).applicants[0]).toMatchObject({stage:'new',intake:{home:'Quatre Bornes',vehicle:'own',licence:null}})
})

it('does not let a question preserve an obsolete offer or skip staff takeover',async()=>{
  const {applicantId,slotId}=await offeredInterview()
  await message('venue-ask','Where is the interview?',20)
  await ingest(db)
  expect(await contextForReading(db,applicantId,'venue-ask')).toBeNull()
  await save({type:'windowState',id:slotId,paused:true})
  expect(await reserve(db,applicantId,{inbound:'venue-ask'})).toBeNull()
  await save({type:'windowState',id:slotId,paused:false})
  await save({type:'take',id:applicantId},store)
  expect(await reserve(db,applicantId,{inbound:'venue-ask'})).toBeNull()
  expect((await desk()).slots[0].booked).toBe(0)
})

it.each(['Yes','No','Maybe','Yes?'])('only collapses double acceptance of one active invitation, first answer %s', async first=>{
  const {applicantId,slotId}=await offeredInterview()
  await message('answer-1',first,18)
  await message('answer-2','YES',10)
  await ingest(db)
  const claim=await reserve(db,applicantId,{inbound:'answer-2'})
  if (first==='Yes') expect(claim?.text).toMatch(/interview is confirmed/i)
  else expect(claim).toBeNull()
  expect((await desk()).slots.find(s=>s.id===slotId)?.booked).toBe(first==='Yes'?1:0)
  expect(await reserve(db,applicantId,{inbound:'answer-2'})).toBeNull()
})

it('continues a verified external application form, without treating it as consent',async()=>{
  const {LEGACY_STAFF_FORM}=await import('./staff-form')
  await pg.exec("update recruitment.control set settings=settings||'{\"mode\":\"automatic\",\"location\":\"La Marie\"}'::jsonb")
  await save({type:'createWindow',start:'2088-02-02T06:00:00Z',end:'2088-02-02T08:00:00Z',autoInvite:true})
  await message('hello','I want to apply for a job',75)
  const [opening]=await ingest(db)
  await message('form',LEGACY_STAFF_FORM,50,'out')
  const r=(await desk()).applicants[0]
  expect(r.canReply).toBe(false)
  expect(r.messages.at(-1)?.text).toContain('application form')
  expect(await reserve(db,opening.id,opening)).toBeNull()
  await message('fields','Residential area: Grand baie\nDriving Licence: Yes (car)\nOwn vehicle: Yes\nType of vehicle: Toyota Hatchback\nAvailability: Yes part time',15)
  const [follow]=await ingest(db)
  expect(await contextForReading(db,opening.id,follow.inbound)).toBeNull()
  expect((await reserve(db,opening.id,follow))?.text).toContain('Reply YES')
  expect((await desk()).slots[0].booked).toBe(0)
})

it('only recovers verified registered webhook text that was stored as unavailable',async()=>{
  await pg.exec("update recruitment.control set settings=settings||'{\"mode\":\"automatic\",\"adIds\":[\"101\"]}'::jsonb")
  await pg.query("insert into whatsapp_conversations values($1,$2,'Applicant',now())",[number,person])
  const raw={id:'open',type:'text',from:person,text:{body:infoText},_inbox:{contentSource:'webhook'},referral:{source_type:'ad',source_id:'101'}}
  await pg.query("insert into whatsapp_messages values($1,$2,'open','in',$3,now()-interval '15 seconds',$4::jsonb,'101',null,'unsupported',null)",[number,person,infoText,JSON.stringify(raw)])
  const [opening]=await ingest(db)
  const {previewRecovery}=await import('./delivery')
  expect((await previewRecovery(db,opening.id,opening.inbound))?.text).toMatch(/own vehicle/)
  await pg.exec("update whatsapp_messages set raw=raw-'text'")
  expect(await reserve(db,opening.id,opening)).toBeNull()
})

it.each(['same','answered','paused','taken','price changed','attempted'])('checks queued work again before sending · %s',async scenario=>{
  const {waitForCapacity,pendingReplies}=await import('./pending')
  const {previewRecovery}=await import('./delivery')
  const [opening]=await openingFromWhatsApp(infoText,'ad','101')
  const expected=await previewRecovery(db,opening.id,opening.inbound)
  expect(expected?.text).toMatch(/own vehicle/)
  expect(await waitForCapacity(db,opening.id,opening.inbound,scenario==='price changed'?'old text':expected!.text)).toBe(true)
  if(scenario==='answered') await pg.query("insert into whatsapp_messages values($1,$2,'done','out','I have replied',now(),'{}',null,null,'text','sent')",[number,person])
  if(scenario==='paused') await save({type:'pause'})
  if(scenario==='taken') await save({type:'take',id:opening.id})
  if(scenario==='attempted') await pg.exec("update recruitment.turns set status='unknown',claimed=now()")
  if(['paused','taken','attempted'].includes(scenario))expect(await pendingReplies(db)).toEqual([])
  const sent=await reserve(db,opening.id,opening)
  if(scenario==='same')expect(sent?.text).toBe(expected!.text)
  else expect(sent).toBeNull()
  expect(await pendingReplies(db)).toEqual([])
})

it('never revives the old queue entry when the applicant adds another answer',async()=>{
  const {waitForCapacity,pendingReplies}=await import('./pending')
  await pg.exec("update recruitment.control set settings=settings||'{\"mode\":\"automatic\"}'::jsonb")
  await message('oldest','I want to apply for a rider job',45)
  const [first]=await ingest(db)
  expect(await waitForCapacity(db,first.id,'oldest','Old greeting')).toBe(true)
  await message('added','I have a car and I live in Curepipe',10)
  const next=await ingest(db)
  expect(next).toEqual([{id:first.id,inbound:'added'}])
  expect(await pendingReplies(db)).toEqual([])
  expect((await reserve(db,first.id,next[0]))?.text).toContain('driving licence')
})

it('honours the current product referral over a separate recent job click',async()=>{
  await pg.query("insert into inbox_ad_clicks values('messenger',$1,$2,'1212','MBM - Delivery Rider - 1',now()-interval '40 seconds')",[page,person])
  await message('new-product','Interested')
  await pg.exec("update messenger_messages set raw=raw||'{\"referral\":{\"ad_id\":\"44444\"}}'::jsonb")
  expect(await ingest(db)).toEqual([])
  expect((await desk()).applicants).toHaveLength(0)
})

it('rotates personal-limit checks so an eligible interview response is not stranded behind 15 other chats',async()=>{
  const {pendingBatch}=await import('./pending')
  const people=Array.from({length:16},(_,i)=>({id:String(i),inbound:'hello',limited:true}))
  expect(pendingBatch(people,0).map(r=>r.id)).not.toContain('15')
  expect(pendingBatch(people,1)[0].id).toBe('15')
})

it('shows a stopped queue entry for staff instead of promising a delayed reply',async()=>{
  const {waitForCapacity}=await import('./pending')
  const [opening]=await openingFromWhatsApp(infoText,'ad')
  expect(await waitForCapacity(db,opening.id,opening.inbound,null)).toBe(true)
  await save({type:'pause'})
  const current=await desk()
  expect(current.capacity?.queued).toBe(0)
  expect(current.applicants[0].reason).toMatch(/no longer queued/i)
})

it('keeps queued, answered, and failed states distinct',async()=>{
  const {waitForCapacity}=await import('./pending')
  const [opening]=await openingFromWhatsApp(infoText,'ad')
  await waitForCapacity(db,opening.id,opening.inbound,null)
  expect((await desk()).applicants[0].replyState).toBe('queued')
  const claim=await reserve(db,opening.id,opening)
  expect((await desk()).applicants[0].replyState).toBe('sending')
  await settle(db,claim!,'wa-sent')
  expect((await desk()).applicants[0].replyState).toBe('answered')
  await pg.exec("update recruitment.turns set status='failed',reason='Check the original chat'")
  expect((await desk()).applicants[0].replyState).toBe('review')
})

it('reserves slot 240 once across channels and businesses, then releases the queue as the hour rolls',async()=>{
  const {pendingReplies}=await import('./pending')
  const [opening]=await openingFromWhatsApp(infoText,'ad')
  await pg.exec(`with other as (
    insert into recruitment.applicants(business,channel,name,contact)
      values('DBM','messenger','Test applicant','23051111111') returning id
  ) insert into recruitment.turns(applicant_id,channel,inbound_id,received,body,claimed,status)
    select other.id,'messenger','used-'||i,now()-interval '16 minutes','Example',
      now()-interval '15 minutes',case when i=239 then 'unknown' else 'sent' end
    from other cross join generate_series(1,239) i`)
  expect((await desk()).capacity).toEqual({used:239,limit:240,queued:0})
  expect(await reserve(db,opening.id,opening)).toBeTruthy()
  await message('next','Interested for contractor',12)
  const [next]=await ingest(db)
  expect(await reserve(db,next.id,next)).toBeNull()
  expect(await pendingReplies(db)).toEqual([])
  expect((await desk()).capacity).toEqual({used:240,limit:240,queued:1})
  await pg.exec("update recruitment.turns set claimed=now()-interval '61 minutes' where inbound_id='used-1'")
  expect(await pendingReplies(db)).toEqual([next])
  expect(await reserve(db,next.id,next)).toBeTruthy()
  expect(await reserve(db,next.id,next)).toBeNull()
  expect((await desk()).capacity).toEqual({used:240,limit:240,queued:0})
})

it('alternates older waiting and new enquiries without moving a newer turn behind an older one',async()=>{
  const {waitForCapacity}=await import('./pending')
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic"}'::jsonb`)
  await message('waiting1','Interested for contractor',90)
  await message('waiting2','Interested for contractor',60,'in','23051111111')
  const older=await ingest(db)
  expect(older).toHaveLength(2)
  for (const row of older) expect(await waitForCapacity(db,row.id,row.inbound,null)).toBe(true)
  await message('new1','Interested for contractor',25,'in','23052222222')
  await message('new2','Interested for contractor',15,'in','23053333333')
  expect((await ingest(db)).map(x=>x.inbound)).toEqual(['waiting1','new1','waiting2','new2'])
})

it('does not let 15 people at their personal limit block a younger eligible reply',async()=>{
  const {WAITING,pendingReplies,waitForCapacity}=await import('./pending')
  const [opening]=await openingFromWhatsApp(infoText,'ad')
  await waitForCapacity(db,opening.id,opening.inbound,null)
  await pg.query(`with people as (
    insert into recruitment.applicants(business,channel,name,contact)
      select 'DBM','messenger','Example','230533333'||i from generate_series(1,15) i returning id
  ) insert into recruitment.turns(applicant_id,channel,inbound_id,received,body,claimed,status,reason)
    select p.id,'messenger',p.id::text||'-'||n,now()-(7-n)*interval '1 minute','Example',
      case when n<=5 then now()-interval '10 minutes' end,
      case when n<=5 then 'sent' end,case when n=6 then $1 end
    from people p cross join generate_series(1,6) n`,[WAITING])
  const queue=await pendingReplies(db)
  expect(queue).toHaveLength(15)
  expect(queue[0]).toEqual(opening)
})

it('keeps the five ordinary reply limit even with shared capacity available',async()=>{
  const {applicantId,slotId}=await offeredInterview(true)
  // With no open interview this is a normal FAQ, not an invitation.
  await save({type:'windowState',id:slotId,paused:true})
  await message('another-pay','How much do you pay?',15)
  const [latest]=await ingest(db)
  expect(latest).toEqual({id:applicantId,inbound:'another-pay'})
  const {previewRecovery}=await import('./delivery')
  expect((await previewRecovery(db,applicantId,latest.inbound))?.text).toBeTruthy()
  expect(await reserve(db,applicantId,latest)).toBeNull()
  expect((await desk()).capacity).toEqual({used:5,limit:240,queued:1})
})

async function deliveredApplicationForm() {
  const {LEGACY_STAFF_FORM}=await import('./staff-form')
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open","location":"La Marie","rate":91}'::jsonb`)
  await save({type:'createWindow',start:'2088-02-02T06:00:00Z',end:'2088-02-02T08:00:00Z',autoInvite:true})
  await message('applying','I want to apply for a job',145)
  const [opening]=await ingest(db)
  await message('team-form',LEGACY_STAFF_FORM,120,'out')
  return opening.id
}

it('joins ordered labelled answers after a delivered team form, keeping private fields local and requiring acceptance',async()=>{
  const id=await deliveredApplicationForm()
  await message('part-a','Full name: Example Applicant\nContact number: 50000000\nResidential area: Curepipe',55)
  await message('part-b','Driving licence: Car\nOwn vehicle: Yes',40)
  await message('part-c','Availability: Part time',30)
  expect(await ingest(db)).toEqual([{id,inbound:'part-c'}])
  expect(await contextForReading(db,id,'part-c')).toBeNull()
  expect(await reserve(db,id,{inbound:'part-b'})).toBeNull()
  const offer=await reserve(db,id,{inbound:'part-c'})
  expect(offer?.text).toMatch(/part-time work.*\n\nYou’re invited/)
  expect(offer?.text).not.toMatch(/50000000|Example Applicant|Rs 75|confirmed/i)
  expect(await reserve(db,id,{inbound:'part-c'})).toBeNull()
  expect((await desk()).slots[0].booked).toBe(0)
  await settle(db,offer!,'offer')
  await message('offer',offer!.text,20,'out')
  await message('accept','YES',10)
  await ingest(db)
  expect((await reserve(db,id,{inbound:'accept'}))?.text).toMatch(/interview is confirmed/i)
  expect((await desk()).slots[0].booked).toBe(1)
})

it.each([
  ['What should I bring?',/photocopy[\s\S]*BRN/i],
  ['Where is the interview?',/10:00–12:00\nLa Marie/],
  ['How much do you pay?',/Rs 91 per successful customer delivery/],
] as const)('answers a verified FAQ after the team form using current settings only · %s',async(text,expected)=>{
  const id=await deliveredApplicationForm()
  await message('question',text,20)
  await ingest(db)
  expect(await contextForReading(db,id,'question')).toBeNull()
  const answer=await reserve(db,id,{inbound:'question'})
  expect(answer?.text).toMatch(expected)
  expect(answer?.text).not.toMatch(/Rs 75|reply YES|interview (?:is )?confirmed|scheduled|booked/i)
  expect((await desk()).slots[0].booked).toBe(0)
})

it.each(['bare yes','fuel','duplicate','unlabelled','mixed','gap','tie','interrupted','taken','faq off'])(
  'stops unsafe replies after team form · %s',async scenario=>{
    const id=await deliveredApplicationForm()
    let last='Driving licence: Car\nAvailability: Part time'
    if (scenario==='bare yes') last='YES'
    else if (scenario==='fuel') last='Can you pay for fuel?'
    else if (scenario==='faq off' || scenario==='taken') {
      last='What documents should I bring?'
      if (scenario==='faq off') await pg.exec(`update recruitment.control set settings=settings||'{"faq":false}'::jsonb`)
      else await save({type:'take',id},store)
    } else {
      await message('first','Residential area: Curepipe\nOwn vehicle: Yes',scenario==='gap'?100:40)
      if (scenario==='duplicate') last+='\nOwn vehicle: No'
      if (scenario==='mixed') last+='\nI want to apply for a job and cancel my order'
      if (scenario==='unlabelled') last='YES\n'+last
      if (scenario==='interrupted') await message('sales','What is the price of the fan?',30)
    }
    await message('last',last,15)
    if (scenario==='tie') await pg.exec("update messenger_messages set created_at=(select created_at from messenger_messages where mid='first') where mid='last'")
    await ingest(db)
    expect(await reserve(db,id,{inbound:'last'})).toBeNull()
    expect((await desk()).slots[0].booked).toBe(0)
  })

it('answers a terms question once and continues intake without a staff hold',async()=>{
  const [opening]=await openingFromWhatsApp(infoText,'ad')
  const first=await reserve(db,opening.id,opening)
  await settle(db,first!,'intro')
  await pg.query("insert into whatsapp_messages values($1,$2,'intro','out',$3,now()-interval '12 seconds','{}',null,null,'text','delivered')",[number,person,first!.text])
  const body='Who pays for fuel?'
  const raw={id:'fuel',from:person,type:'text',text:{body},_inbox:{contentSource:'webhook'}}
  await pg.query("insert into whatsapp_messages values($1,$2,'fuel','in',$3,now()-interval '6 seconds',$4::jsonb,null,null,'text',null)",[number,person,body,JSON.stringify(raw)])
  const [turn]=await ingest(db)
  expect(await contextForReading(db,turn.id,turn.inbound)).toBeNull()
  const answer=await reserve(db,turn.id,turn)
  expect(answer?.text).toMatch(/confirmed details about fuel.*\s+Do you have your own vehicle\?/)
  expect(answer?.text).not.toMatch(/Rs|interview|booked/)
  await settle(db,answer!,'ack')
  expect((await desk()).applicants[0]).toMatchObject({replyState:'answered',sendStatus:'sent',reason:null})
  expect(await reserve(db,turn.id,turn)).toBeNull()
})

it('acknowledges a private unlabelled application after the actual form without pretending to read the fields',async()=>{
  const id=await deliveredApplicationForm()
  await message('details','Applicant\nRoyal Road\n50000000\nOwn vehicle\nPart time\nAvailable',30)
  await ingest(db)
  expect(await contextForReading(db,id,'details')).toBeNull()
  const reply=await reserve(db,id,{inbound:'details'})
  expect(reply?.text).toMatch(/application details.*\?/)
  expect(reply?.text).not.toMatch(/50000000|Royal|invited|booked|full.time/)
  await settle(db,reply!,'receipt')
  expect((await desk()).applicants[0].replyState).toBe('answered')
  expect((await desk()).slots[0].booked).toBe(0)
})

it('answers a first role question and asks only for missing information',async()=>{
  await pg.exec("update recruitment.control set settings=settings||'{\"mode\":\"automatic\"}'::jsonb")
  await message('role','Hello\nI saw that you are hiring for riders?\nCan I ask you how it really works?\nThank you')
  const [turn]=await ingest(db)
  const answer=await reserve(db,turn.id,turn)
  expect(answer?.text).toMatch(/deliver parcels.*apply.*own vehicle/)
})

it('continues a typed application privately, checks the licence and books only after yes',async()=>{
  const id=await deliveredApplicationForm()
  const body='- Example Applicant\n- 30\n- Curepipe\n- +230 5 000 0000\n- Both\n- Yes\n- Toyota Vitz\n- Part-time'
  await message('form-list',body,80)
  await ingest(db)
  const ask=await reserve(db,id,{inbound:'form-list'})
  expect(ask?.text).toMatch(/valid driving licence\?$/)
  expect(ask?.text).not.toMatch(/team|5000|Toyota|Curepipe|interview|availability/)
  await settle(db,ask!,'prompt')
  await message('prompt',ask!.text,70,'out')
  await message('valid','Yes I have',55)
  await ingest(db)
  expect(JSON.stringify(await contextForReading(db,id,'valid'))).not.toMatch(/Toyota|Curepipe|5000|Example Applicant/)
  const offer=await reserve(db,id,{inbound:'valid'})
  expect(offer?.text).toContain('You’re invited')
  expect((await desk()).slots[0].booked).toBe(0)
  await settle(db,offer!,'next')
  await message('next',offer!.text,45,'out')
  await message('fuel','Who covers the fuel?',35)
  await ingest(db)
  expect((await desk()).slots[0].booked).toBe(0)
  const again=await reserve(db,id,{inbound:'fuel'})
  expect(again?.text).toMatch(/confirmed.*fuel[\s\S]+Reply YES/)
  await settle(db,again!,'again')
  await message('again',again!.text,25,'out')
  await message('yes','YES',15)
  await ingest(db)
  expect((await reserve(db,id,{inbound:'yes'}))?.text).toContain('interview is confirmed')
  expect((await desk()).slots[0].booked).toBe(1)
})

const oldReceipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
async function overviewReceipt(){
  const [opening]=await openingFromWhatsApp(infoText,'ad')
  const claim=await reserve(db,opening.id,{user:admin.id,revision:(await control(db)).revision,text:oldReceipt})
  await settle(db,claim!,'reply')
  await pg.query("insert into whatsapp_messages values($1,$2,'reply','out',$3,now()-interval '10 seconds','{}',null,null,'text','delivered')",[number,person,oldReceipt])
  await pg.exec("update recruitment.turns set sent_at=now()-interval '10 seconds'")
}

it('separates the verified receipt from follow-up without deleting the original note or masking a failed send',async()=>{
  await overviewReceipt()
  expect((await desk()).applicants[0]).toMatchObject({replyState:'answered',reason:expect.stringMatching(/Details received/),canReply:false})
  await pg.exec("update whatsapp_messages set body='A different message' where direction='out'")
  expect((await desk()).applicants[0].replyState).toBe('review')
  await pg.exec("update whatsapp_messages set status='failed' where direction='out'")
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',reason:expect.stringMatching(/failed/)})
})

it('only finishes the courtesy after the matching receipt while keeping its stage and the entire conversation',async()=>{
  await overviewReceipt()
  const body='Okay thanks'
  await pg.query("insert into whatsapp_messages values($1,$2,'end','in',$3,now()-interval '4 seconds',$4::jsonb,null,null,'text',null)",
    [number,person,body,JSON.stringify({id:'end',type:'text',from:person,text:{body},_inbox:{contentSource:'webhook'}})])
  await ingest(db)
  const finished=(await desk()).applicants[0]
  expect(finished).toMatchObject({replyState:'finished',stage:'new',canReply:false,reason:null})
  expect(finished.messages).toHaveLength(3)
  await pg.exec("update whatsapp_messages set status='failed' where direction='out'")
  expect((await desk()).applicants[0].replyState).toBe('review')
  await pg.exec("update whatsapp_messages set status='delivered' where direction='out'")
  await pg.query("insert into whatsapp_messages values($1,$2,'question','in','When is the interview?',now()-interval '6 seconds','{}',null,null,'text',null)",[number,person])
  expect((await desk()).applicants[0].replyState).toBe('review')
  expect((await pg.query('select count(*)::int as n from recruitment.turns where resolved')).rows).toEqual([{n:0}])
})

// Use the provider's actual chronology (the fixtures otherwise settle "now"
// while inserting backdated messages), including the tracked invitation.
async function beforeOk(channel:'messenger'|'whatsapp'='messenger') {
  const {applicationReceipt}=await import('./application')
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","intake":"open"}'::jsonb`)
  await openInterviewWindow()
  const {slots:[slot],settings}=await desk()
  const offer=applicationReceipt(false,'en',slot,settings.location)
  const applicant=await pg.query<{id:string}>(`insert into recruitment.applicants(channel,business,contact,name)
    values($1,'MBM',$2,'Example') returning id`,[channel,person])
  const id=applicant.rows[0].id
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,status,reply,outbound_id,sent_at)
    values($1,'application',$2,now()-interval '115 seconds','Full time','sent',$3,'offer',now()-interval '100 seconds')`,
    [channel,id,offer])
  if (channel==='messenger') await message('offer',offer,101,'out')
  else {
    await pg.query("insert into whatsapp_conversations values($1,$2,'Applicant',now())",[number,person])
    await pg.query(`insert into whatsapp_messages values($1,$2,'offer','out',$3,now()-interval '101 seconds',
      '{}',null,null,'text','delivered')`,[number,person,offer])
  }
  const say=async(mid:string,body:string,seconds:number)=>{
    if(channel==='messenger') return message(mid,body,seconds)
    const raw={type:'text',from:person,id:mid,text:{body},_inbox:{contentSource:'webhook'}}
    await pg.query(`insert into whatsapp_messages values($1,$2,$3,'in',$4,now()-$5*interval '1 second',
      $6::jsonb,null,null,'text',null)`,[number,person,mid,body,seconds,JSON.stringify(raw)])
  }
  return {id,slot,say}
}

it.each(['messenger','whatsapp'] as const)('books only the final explicit Yes after a separate Ok on %s',async channel=>{
  const {id,slot,say}=await beforeOk(channel)
  await say('ack','Ok',22)
  await ingest(db)
  expect(await reserve(db,id,{inbound:'ack'})).toBeNull()
  expect((await desk()).slots[0].booked).toBe(0)
  await say('consent','Yes',12)
  await ingest(db)
  expect(await contextForReading(db,id,'consent')).toBeNull()
  const {previewRecovery}=await import('./delivery')
  expect((await previewRecovery(db,id,'consent'))?.appointment).toBe(slot.id)
  expect((await desk()).slots[0].booked).toBe(0)
  const reply=await reserve(db,id,{inbound:'consent'})
  expect(reply?.text).toContain('interview is confirmed')
  expect(await reserve(db,id,{inbound:'consent'})).toBeNull()
  expect((await desk()).slots[0].booked).toBe(1)
})

it.each([
  ['Yes','Ok'],['OK?','YES'],['Okay','YES'],['Ok','Yes?'],['Ok','Yes if possible'],
  ['Ok','Yes on Tuesday'],['Ok','Yes please'],['Ok','Yes, cancel my order'],
])('does not book nearby variants %s then %s',async (first,second)=>{
  const {id,say}=await beforeOk()
  await say('first',first,22)
  await say('second',second,12)
  await ingest(db)
  await reserve(db,id,{inbound:'second'})
  expect((await desk()).slots[0].booked).toBe(0)
})

it.each(['outside exchange','same time','third bubble','native question','question','newer reply',
  'held','failed','unknown','takeover','already booked','paused','date changed','referral','quoted','attachment'])(
  'preserves consent protections on OK then YES with %s',async scenario=>{
    const {id,slot,say}=await beforeOk()
    await say('ack','OK',scenario==='outside exchange'?80:22)
    if (scenario==='third bubble') await say('extra','Ok',18)
    if (scenario==='question') await say('extra','Any other day?',18)
    if (scenario==='native question') await message('native','Do you have a car?',18,'out')
    await say('consent','YES',12)
    if (scenario==='same time') await pg.exec("update messenger_messages set created_at=(select created_at from messenger_messages where mid='consent') where mid='ack'")
    if (scenario==='referral') await pg.exec(`update messenger_messages set raw=raw||'{"referral":{"ad_id":"1234"}}' where mid='ack'`)
    if (scenario==='quoted') await pg.exec(`update messenger_messages set raw=jsonb_set(raw,'{message,reply_to}','{"mid":"another"}') where mid='consent'`)
    if (scenario==='attachment') await pg.exec(`update messenger_messages set raw=jsonb_set(raw,'{message,attachments}','[{}]') where mid='ack'`)
    await ingest(db)
    if (scenario==='newer reply') await message('native','Staff replied',4,'out')
    if (scenario==='held') await pg.exec("update recruitment.turns set reason='Staff review' where inbound_id='ack'")
    if (scenario==='failed'||scenario==='unknown') await pg.query("update recruitment.turns set status=$1 where inbound_id='application'",[scenario])
    if (scenario==='takeover') await save({type:'take',id},store)
    if (scenario==='already booked') await save({type:'book',id,slotId:slot.id})
    if (scenario==='paused') await save({type:'windowState',id:slot.id,paused:true})
    if (scenario==='date changed') await pg.exec("update recruitment.slots set starts=starts+interval '1 day'")
    expect(await reserve(db,id,{inbound:'consent'})).toBeNull()
    expect((await desk()).slots[0].booked).toBe(scenario==='already booked'?1:0)
  })

it.each(['failed','unknown','pending'])('requires a successful WhatsApp offer before split consent (%s)',async status=>{
  const {id,say}=await beforeOk('whatsapp')
  await say('ack','Ok',22)
  await say('consent','Yes',12)
  await ingest(db)
  await pg.query("update whatsapp_messages set status=$1 where id='offer'",[status])
  expect(await reserve(db,id,{inbound:'consent'})).toBeNull()
  expect((await desk()).slots[0].booked).toBe(0)
})

it.each(['Interested for rider', 'Hello, any driver vacancies?', 'I am interested in a delivery driver position'])(
  'records a direct Messenger job enquiry once and reserves only one recruitment reply · %s', async body=>{
    await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","adIds":[]}'::jsonb`)
    await message('direct',body)
    const work=await ingest(db)
    expect(work).toHaveLength(1)
    const [item]=work
    expect(await ingest(db)).toEqual([])
    expect(await recruitmentSignal({db,channel:'messenger',inboundId:'direct'})).toBe(true)
    const claim=await reserve(db,item.id,item)
    expect(claim?.text).toMatch(/own vehicle/i)
    expect(claim?.applicant.slot_id).toBeNull()
    expect(await reserve(db,item.id,item)).toBeNull()
    expect(await ingest(db)).toEqual([])
    expect((await pg.query('select count(*)::int n from recruitment.turns')).rows).toEqual([{n:1}])
  })

it('does not take a direct product enquiry or a bare button without an ad', async()=>{
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","adIds":[]}'::jsonb`)
  await message('direct','Apply now')
  await message('product','Interested for rider helmet',13,'in','23050000001')
  await message('order','How can I apply now the glue?',12,'in','23050000002')
  expect(await ingest(db)).toEqual([])
  expect((await desk()).applicants).toEqual([])
})

it('rechecks the actual registered source when reserving a button reply',async()=>{
  const [item]=await openingFromWhatsApp('Apply now','post','202')
  await pg.exec(`update recruitment.control set settings=settings||'{"adIds":[]}'::jsonb`)
  expect(await reserve(db,item.id,item)).toBeNull()
  await pg.exec(`update recruitment.control set settings=settings||'{"adIds":["202"]}'::jsonb;
    update whatsapp_messages set raw=jsonb_set(raw,'{referral,source_id}','"404"')`)
  expect(await reserve(db,item.id,item)).toBeNull()
})

it.each([
  ['different ad', '101', '402', page],
  ['different Page', '101', '101', '99999999'],
  ['matching Page and ad', '101', '101', page],
] as const)('checks both Messenger referrals and the receiving Page at reservation · %s', async (caseName, ad, messageAd, recipient) => {
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic","adIds":["101"]}'::jsonb`)
  await message('apply','Apply now')
  await pg.exec(`update messenger_messages set raw=raw||'{"referral":{"ad_id":"101"}}'::jsonb`)
  const [item]=await ingest(db)
  expect(item?.inbound).toBe('apply')
  const raw={sender:{id:person},recipient:{id:recipient},referral:{ad_id:ad},
    message:{mid:'apply',text:'Apply now',referral:{ad_id:messageAd}}}
  await pg.query('update messenger_messages set raw=$1::jsonb',[JSON.stringify(raw)])
  const claim=await reserve(db,item.id,item)
  if (caseName==='matching Page and ad') {
    expect(claim?.text).toMatch(/rider recruitment.*own vehicle/i)
    expect(await reserve(db,item.id,item)).toBeNull()
  } else {
    expect(claim).toBeNull()
    expect((await pg.query('select status,claimed,reply from recruitment.turns')).rows).toEqual([{status:null,claimed:null,reply:null}])
  }
})

it.each(['messenger','whatsapp'])('verifies a new direct %s rider request twice and answers only when confirmed',async channel=>{
  const {topicOpenings}=await import('./ingest')
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic"}'::jsonb`)
  const body='Can I apply to be a delivery rider?'
  if (channel==='messenger') await message('candidate',body)
  else {
    await pg.query('insert into whatsapp_conversations values($1,$2,\'Test\',now())',[number,person])
    await pg.query(`insert into whatsapp_messages values($1,$2,'candidate','in',$3,now()-interval '15 seconds',$4::jsonb,null,null,'text',null)`,
      [number,person,body,{id:'candidate',from:person,type:'text',text:{body},_inbox:{contentSource:'webhook'}}])
  }
  const topics=await topicOpenings(db)
  expect(topics).toEqual([{id:expect.any(String),pending:[body]}])
  await pg.exec('begin')
  expect(await ingest(db,new Set())).toEqual([])
  await pg.exec('rollback')
  const matched=new Set([topics[0].id])
  const [item]=await ingest(db,matched)
  expect(item.inbound).toBe('candidate')
  expect(await topicOpenings(db)).toEqual([])
  expect(await ingest(db,matched)).toEqual([])
  const claimed=await reserve(db,item.id,item)
  expect(claimed?.text).toMatch(/own vehicle/i)
  expect(await reserve(db,item.id,item)).toBeNull()
})

it.each(['later inbound','staff reply','new ad','edited','paused','wrong recipient'])('rejects a stale AI topic for a direct job enquiry · %s',async kind=>{
  const {topicOpenings}=await import('./ingest')
  await pg.exec(`update recruitment.control set settings=settings||'{"mode":"automatic"}'::jsonb`)
  await message('candidate','Mo kapav travay avek zot kouma driver?')
  const [item]=await topicOpenings(db)
  expect(item).toBeTruthy()
  if (kind==='later inbound') await message('later','I want to buy the glue',5)
  if (kind==='staff reply') await message('later','Thanks',5,'out')
  if (kind==='new ad') await pg.exec(`update messenger_messages set raw=raw||'{"referral":{"ad_id":"909"}}'`)
  if (kind==='edited') await pg.exec(`update messenger_messages set body='I want a wallet'`)
  if (kind==='paused') await pg.exec(`update recruitment.control set settings=settings||'{"mode":"paused"}'`)
  if (kind==='wrong recipient') await pg.exec(`update messenger_messages set raw=raw||'{"recipient":{"id":"999"}}'`)
  expect(await ingest(db,new Set([item.id]))).toEqual([])
  expect((await desk()).applicants).toHaveLength(0)
})

it.each([
  ['No im asking for the work application',true,/rider recruitment/i],
  ["No, I’ve seen the post for delivery driver!",true,/own vehicle/i],
  ['Hello! Am in this field 2 years i have a van how much do you pay per parcel please',false,/Rs 75 per successful customer delivery/],
  ['I got driver\'s liscense',false,/asking about applying/],
  ['Am interested I have my own car',false,/asking about applying/],
  ['Part time delivery service',false,/asking about applying/],
  ['Interested for delivery have own car',false,/town or village/],
] as const)('verifies a new private rider opening once · %s',async (text,product,expected)=>{
  vi.stubEnv('BUILD_AT',new Date(Date.now()-120000).toISOString())
  try {
    await pg.exec("update recruitment.control set settings=settings||'{\"mode\":\"automatic\"}'::jsonb")
    if (product) {
      await pg.query("insert into inbox_ad_clicks values('messenger',$1,$2,'882','Glue',now()-interval '55 seconds')",[page,person])
      await message('product','The price of the glue is Rs 400.',40,'out')
    }
    await message('fresh',text)
    const [work]=await ingest(db)
    expect(work?.inbound).toBe('fresh')
    const pending=await reserve(db,work.id,work)
    expect(pending?.text).toMatch(expected)
    expect(pending?.text).not.toMatch(/scheduled|appointment|interview|glue/i)
    expect(await reserve(db,work.id,work)).toBeNull()
    expect(await ingest(db)).toEqual([])
  } finally {vi.unstubAllEnvs()}
})

it.each(['old','product clue','agent','later purchase','mixed','order','paused'])('protects a rider candidate with %s',async scenario=>{
  vi.stubEnv('BUILD_AT',new Date(Date.now()-(scenario==='old'?5000:120000)).toISOString())
  try {
    if (scenario!=='paused') await pg.exec("update recruitment.control set settings=settings||'{\"mode\":\"automatic\"}'::jsonb")
    if (scenario==='product clue') await pg.query("insert into inbox_ad_clicks values('messenger',$1,$2,'882','Glue',now()-interval '55 seconds')",[page,person])
    if (scenario==='order') await message('order','I confirmed your order for the wallet.',30,'out')
    await message('fresh',scenario==='mixed'?'For delivery driver. Cancel my order':scenario==='order'?'No im asking for the work application':'Am interested I have my own car')
    const [work]=await ingest(db)
    if (scenario==='agent' || scenario==='later purchase') {
      expect(work?.inbound).toBe('fresh')
      if (scenario==='agent') await message('new','Someone already helped you',1,'out')
      else await message('new','I would like to buy a wallet',1)
    }
    if (work) expect(await reserve(db,work.id,work)).toBeNull()
    expect((await pg.query('select 1 from recruitment.turns where claimed is not null')).rows).toEqual([])
  } finally {vi.unstubAllEnvs()}
})
