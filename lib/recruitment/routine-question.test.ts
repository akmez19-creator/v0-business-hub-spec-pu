import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { invitation, interviewConfirmation } from './invitations'
import { withWorkRegionPrompt } from './work-regions'
import { applicationReceipt } from './application'
import { LEGACY_STAFF_FORM } from './staff-form'
import { deliver } from './delivery'
import { ownerOf } from './ingest'
import { PRIVATE_REVIEW, CHECKED, attachmentHold } from './pending'
import { backgroundQueue, readDesk, transaction } from './store'
import { payAnswer } from './questions'
const mocks=vi.hoisted(()=>({connect:vi.fn(),send:vi.fn(),model:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:mocks.connect}))
vi.mock('@/lib/whatsapp/store',()=>({sendText:mocks.send}))
vi.mock('@/lib/facebook/messages',()=>({}))
vi.mock('ai',()=>({generateText:mocks.model,Output:{object:(v:unknown)=>v}}))
vi.mock('@/lib/ai/standby',()=>({withStandbyModel:vi.fn(),isStandbyWorthy:()=>false}))

const pg=new PGlite()
const id='11111111-1111-4111-8111-111111111111'
const contact='23051111111'
const owner=ownerOf({channel:'whatsapp',business:'MBM'})
const sweep=()=>transaction(db=>backgroundQueue(db,[]))
const desk=()=>transaction(db=>readDesk(db,{id:'staff',name:'Store',role:'storekeeper'}),true)
const run=()=>deliver(id,{inbound:'latest'})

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
const slot={id:'22222222-1111-4111-8111-111111111111',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',capacity:1,booked:0,paused:true,autoInvite:true}
const other={...slot,id:'33333333-1111-4111-8111-111111111111',start:'2099-12-29T06:00:00Z',end:'2099-12-29T08:00:00Z',paused:false}
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  mocks.connect.mockReset().mockResolvedValue({query:(sql:string,args?:unknown[])=>pg.query(sql,args),end:async()=>{}})
  mocks.send.mockReset().mockResolvedValue({id:'accepted-outbound'})
  await pg.exec(`truncate recruitment.turns,recruitment.applicants,recruitment.slots,recruitment.activity,whatsapp_messages;`)
  for(const s of [slot,other]) await pg.query('insert into recruitment.slots(id,starts,paused,capacity) values($1,$2,$3,1)',[s.id,s.start,s.paused])
  await pg.query("update recruitment.control set mode_since=now()-interval '8 hours', settings=settings||$1::jsonb",
    [{mode:'automatic',intake:'open',collect:true,faq:true,location:'Test office',rate:75,invite:false,adIds:['111'],
      interviewWindows:{[slot.id]:{end:slot.end,autoInvite:true},[other.id]:{end:other.end,autoInvite:true}}}])
  await pg.query("insert into recruitment.applicants (id,business,channel,name,contact) values ($1,'MBM','whatsapp','Example',$2)",[id,contact])
})
afterEach(()=>vi.unstubAllEnvs())
afterAll(()=>pg.close())
type Line=[number,string,string,string?,string?]
async function exchange(rows:Line[]) {
  const now=Math.floor(Date.now()/1000)-3600
  for(const [age,mid,body,out,quote] of rows){
    const raw=out?{localSend:true,_inbox:{contentSource:'send'}}:{type:'text',id:mid,from:contact,text:{body},timestamp:String(now-age),
      ...(mid==='start'?{referral:{source_id:'111',source_type:'ad'}}:{}),
      ...(quote?{context:{id:quote,from:'23050002222'}}:{}),
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await pg.query("insert into whatsapp_messages values($1,$2,$3,$4,$5,$6,$7,$8,'text',$9)",
      [owner,contact,mid,out?'out':'in',body,new Date((now-age)*1000),raw,mid==='start'?'111':null,out?'read':null])
    if(!out)await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
      select 'whatsapp',id,$1,created_at,body,$3 from whatsapp_messages where id=$2`,[id,mid,mid==='latest'?attachmentHold:null])
    else if(out!=='staff')await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id=$2,claimed=$3,
      sent_at=$4 where inbound_id=$5`,[body,mid,new Date((now-age-1)*1000),new Date((now-age+0.2)*1000),out])
  }
}
const start:Line=[2100,'start','Hello! Can I get more info on this?']
const open:Line=[2070,'intro','Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?','start']
const ask='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
const callback:Line[]=[start,[2072,'interruption','Full time or part time'],open,[1700,'when','I would like to know the shift times'],
  [1600,'shift','I understand you’d like to know the part-time hours before applying. I don’t have a confirmed shift time to share yet. You’re welcome to check back here before deciding.','when'],
  [780,'ok','Okay'],[730,'latest','If ever you know the time Can you plz reach out to me']]
const contents:Line[]=[start,open,[2010,'car','I have a car.'],[1980,'second','Delivery of what stuff, please.'],
  [1979,'location','Thanks for the details. Which town or village do you live in? Do you have a valid driving licence?','car'],
  [1650,'pay','Part time. What is the cost per delivery.'],[1600,'rate',payAnswer(75,null,'en')+' Do you have your own vehicle?','pay'],
  [800,'yes','Yes my private car.'],[719,'latest','Is it foodstuff or ordered parcel delivery.']]
const now:Line[]=[start,open,[2000,'home','I live in Curepipe'],[1900,'before',ask,'home'],[1850,'response','I do have a valid driving license, both time suit me'],
  [1800,'again',ask,'response'],[1700,'latest','Yes']]
const price:Line[]=[start,[1950,'form',LEGACY_STAFF_FORM,'staff'],[1900,'data',
  'Test Applicant\n30\n50000000\nDriving licence: Car\nOwn vehicle: Yes\nType: Car\nDelivery experience: Yes\nCurrently employed: No\nAvailability: Full time\nStarting date: now'],
  [1820,'ack','Noted','staff'],[1810,'call','Will get back to you','staff'],[900,'home','Thanks for the details. Which town or village do you live in?','data'],
  [650,'answer','Pamplemousses!'],[620,'latest','Could we negotiate Rs 100 per delivery ?',undefined,'form']]
const arrival:Line[]=[start,open,[1230,'details','I have a driving licence.'],
  [1200,'invite','Thanks for applying.\n\n'+invitation(slot,'Test office','en'),'details'],[1100,'contact','Give me a contact number'],
  [975,'phone','You can reach our recruitment team right here in this chat. I don’t have a verified phone number to share. I’ve noted your request for the team.','contact'],
  [690,'latest','Can I come earlier like 8am']]
const role:Line[]=[start,open,[2040,'town','living in terre rouge'],[2039,'car','yes i do have a car'],
  [2036,'info','and i want to have information how does this work'],
  [2010,'again','Thanks for the details. Do you have your own vehicle? Which town or village do you live in?','info'],[2000,'latest','??']]
const area:Line[]=[start,open,[2011,'town','Yes. Example Town'],
  [1999,'where','Is Example Town where you live or where you’d like to work? If it’s for work, which town or village do you live in?','town'],
  [1960,'work','For work if possible'],[1940,'live','I stay at Example Town. Preferably around'],[1920,'mechanism','How it works the mechanism?'],
  [1820,'licence','You can apply right here in this chat. Do you have a valid driving licence?','mechanism'],
  [1500,'yes','Yes.'],[1460,'shift','Thanks for the details. Are you looking for full-time or part-time work?','yes'],
  [1200,'part','Part time'],[1190,'job','Have my job'],[1150,'pay','How much per parcel?'],
  [1125,'rate',payAnswer(75,'own','en')!,'pay'],[1080,'latest','Region']]
const january:Line[]=[start,open,[2050,'yes','Yes'],[2030,'home','Thanks for getting back to us. Which town or village do you live in?','yes'],
  [1990,'town','Example Town'],[1940,'vehicle','Thanks for the details. Do you have your own vehicle?','town'],
  [1910,'own','Yes'],[1890,'licence',ask,'own'],[1800,'part','Part-time'],[1790,'licenceAnswer','Yes'],
  [1720,'invite',applicationReceipt(true,'en',{...slot,paused:false},'Test office'),'licenceAnswer'],
  [1680,'decline','Nn'],[1300,'time','M kav vin ar jan svp'],[1290,'reason','Akoz m moto pu vin'],
  [1000,'clarify','Eski ou pe demann si ou kapav vinn pou interview an zanvie kan ou gagn ou moto? Mo pa finn rezerv okenn plas pou ou.','reason'],
  [800,'ok','Ok'],[780,'latest','Alr']]
it.each([[area,'North, Centre, West, South or East'],[january,'Pena okenn rezervasion'],[callback,'callback'],[contents,'individual parcels'],[arrival,'29 December 2099'],[role,'deliver parcels'],
  [price,'Rs 75 per successful customer delivery'],[now,'days and times']] as [Line[],string][])('continues the verified question once · %#',async(rows,phrase)=>{
  await exchange(rows)
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible'})
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  const claimed=await pg.query('select reason from recruitment.turns where inbound_id=$1',['latest'])
  expect(claimed.rows[0]).toMatchObject({reason:PRIVATE_REVIEW})
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining(phrase))
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(mocks.model).not.toHaveBeenCalled()
  expect((await pg.query('select stage,slot_id from recruitment.applicants')).rows).toEqual([{stage:'new',slot_id:null}])
})
it.each(["update whatsapp_messages set status='failed' where id='shift'",
  "update recruitment.applicants set owner_name='Staff'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'::jsonb",
  "update recruitment.turns set restricted=true where inbound_id='start'",
  "update whatsapp_messages set body='Stop' where id='latest'",
  "update whatsapp_messages set raw=raw||'{\"forwarded\":true}' where id='latest'",
  "update whatsapp_messages set body='Changed' where id='intro'",
  "update whatsapp_messages set created_at=now() where id='ok'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'staff','out','Staff replied',now(),'{}',null,'text','read',null from whatsapp_messages where id='latest'"])
('does not transmit after a change before claim · %#',async sql=>{
  await exchange(callback)
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})
it.each(['Stop','My customer is waiting','Refund','I want one'])('keeps customer and protected messages blocked · %#',async text=>{
  await exchange(callback.map(row=>row[1]==='interruption'?[row[0],row[1],text]:row))
  expect(await sweep()).toEqual([])
})
it('rejects a changed quote and a different business number',async()=>{
  await exchange(price)
  await pg.exec(`update whatsapp_messages set raw=jsonb_set(raw,'{context,from}','"23050008888"') where id='latest'`)
  expect(await sweep()).toEqual([])
})

it.each([[area,'pay','How much per parcel for my order?'],[area,'job','Stop'],[area,'latest','Where is my parcel?'],
  [january,'decline','Yes'],[january,'latest','Alr, Monday works'],[january,'ok','No thanks']] as [Line[],string,string][])
('keeps other dates, orders and opt outs out of the verified FAQ · %#',async(rows,id,body)=>{
  await exchange(rows.map(row=>row[1]===id?[row[0],id,body]:row))
  expect(await sweep()).toEqual([])
})

async function bookedFAQ() {
  await exchange([start,open,[1970,'area','What area will I work in?'],
    [1950,'terms','You can share your preferences. Do you have a valid driving licence?','area'],
    [1920,'lic','I have a valid driving licence. Can I call?'],
    [1900,'phone','I can’t confirm whether this number accepts calls. You can ask your questions about the rider role right here.','lic'],
    [1860,'help','Okay I need to know the condition'],[1855,'salary','About salary?'],
    [1780,'hours','And working hours for part timer?'],[1700,'class','I have a car driving licence'],[1660,'car','Automatic car.'],
    [1600,'again',ask,'car'],[1520,'part','I am looking for part time'],[1500,'valid','Do you have a valid driving licence?','part'],
    [1430,'yes','Yes I have a valid driving licence'],[1400,'work','Thanks for the details. Are you looking for full-time or part-time work?','yes'],
    [1350,'response','I am looking for a part time job'],[1300,'invitation',applicationReceipt(true,'en',other,'Test office'),'response'],
    [1100,'accept','YES'],[1000,'confirmation',withWorkRegionPrompt(interviewConfirmation(other,'Test office','en'),'en'),'accept'],
    [900,'latest','I will answer this question in the interview thank you.']])
  await pg.query("update recruitment.applicants set stage='scheduled',slot_id=$1",[other.id])
  await pg.query("update recruitment.turns set reason=null where inbound_id='latest'")
}
it('answers the earlier pay and part-time questions once without changing a confirmed visit or saving an area',async()=>{
  await bookedFAQ()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/preferred area at the interview.*Rs 75.*weekends/))
  expect(await sweep()).toEqual([])
  expect((await desk()).applicants[0]).toMatchObject({stage:'scheduled',slotId:other.id,workRegions:[]})
})
it.each([
  "update recruitment.applicants set owner_name='Staff'",
  "update whatsapp_messages set body='Changed' where id='salary'",
  "update whatsapp_messages set raw=raw||'{\"forwarded\":true}' where id='hours'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'::jsonb",
  "update recruitment.applicants set slot_id='"+slot.id+"'",
  "update whatsapp_messages set status='failed' where id='confirmation'",
  "update recruitment.turns set body='Stop' where inbound_id='yes'",
])('rechecks earlier questions and the same scheduled interview before replying · %#',async sql=>{
  await bookedFAQ()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})

async function afterArea(text='What type of product I need to deliver',prefix='Yes',staff=true) {
  const begin:Line[]=staff ? price.slice(0,5) : [start,open,[1900,'data','I have a car, a licence and want full-time work']]
  const rows:Line[]=[...begin,[1680,'offer',applicationReceipt(false,'en',other,'Test office'),'data'],
    [1300,'accept','Yes'],[1200,'confirmed',withWorkRegionPrompt(interviewConfirmation(other,'Test office','en'),'en'),'accept'],
    [1150,'area','North'],[1100,'preference','Thanks. I’ve noted your preferred work areas – North. This is a preference only.','area']]
  if (prefix) rows.push([1040,'also',prefix])
  await exchange([...rows,[950,'latest',text]])
  await pg.query("update recruitment.applicants set stage='scheduled',slot_id=$1",[other.id])
  await pg.query("update recruitment.turns set reason=null where inbound_id='latest'")
}
it.each([['What type of product I need to deliver','Yes',true],['What kind of parcels will I deliver?','',false]] as const)
('answers a delivery role question after an acknowledged region, once · %#',async(text,prefix,staff)=>{
  await afterArea(text,prefix,staff)
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  expect((await pg.query("select reason from recruitment.turns where inbound_id='latest'")).rows[0]).toMatchObject({reason:PRIVATE_REVIEW})
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,'Riders deliver parcels to customers. I can’t confirm the contents of individual parcels.')
  expect(mocks.model).not.toHaveBeenCalled()
  expect((await desk()).applicants[0]).toMatchObject({stage:'scheduled',slotId:other.id,workRegions:['North']})
  expect(await sweep()).toEqual([])
  await run()
  expect(mocks.send).toHaveBeenCalledTimes(1)
})
it.each([
  "update recruitment.applicants set owner_name='Staff'",
  "update recruitment.applicants set slot_id='"+slot.id+"'",
  "update recruitment.applicants set stage='new',slot_id=null",
  "update whatsapp_messages set body='Changed' where id='ack'",
  "update whatsapp_messages set body='Changed' where id='area'",
  "update whatsapp_messages set status='failed' where id='confirmed'",
  "update whatsapp_messages set raw=raw||'{\"forwarded\":true}' where id='accept'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'::jsonb",
  "update recruitment.turns set status='unknown' where inbound_id='area'",
  "insert into whatsapp_messages select phone_number_id,wa_id,'staff','out','Staff replied',now(),'{}',null,'text','read',null from whatsapp_messages where id='latest'"
])('rechecks the original booking, work area and staff replies before answering about parcels · %#',async sql=>{
  await afterArea()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})
it.each([['What type of product I need to deliver and how much for my order?','Yes'],['Where is my parcel?','Yes'],
  ['What type of product I need to deliver','Stop'],['What type of product I need to deliver','I want 2']])
('keeps mixed, unrelated and opt-out messages protected · %#',async(text,prefix)=>{
  await afterArea(text,prefix)
  expect(await sweep()).toEqual([])
})


const hoursFAQ='Full time and part time start as from what time till what time please?'
async function hoursEnquiry(text=hoursFAQ) {
  await exchange([start,open,[1910,'car','I have my own car. Am at Town A'],
    [1810,'origin','Thanks for the details. Which town or village do you live in? Do you have a valid driving licence?','car'],
    [1770,'response','Yes. Am at Town B'],
    [1670,'clarify','Just to clarify your home address, which town or village do you live in?','response'],
    [1550,'town','Town B'],[1500,'pattern',ask,'town'],[1380,'latest',text]])
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='latest'",[CHECKED])
}
it.each([hoursFAQ,'Part-time and full-time from what time to what time?'])('answers a question about both schedules without assigning hours · %#',async text=>{
  await hoursEnquiry(text)
  expect((await desk()).applicants[0]).toMatchObject({aiReview:'eligible',intake:{availability:null,licence:null}})
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/don’t have confirmed working hours.*including weekends.*Would you prefer 8 am to noon or the afternoon/))
  // Removing the hold exposes the earlier explicit car answer. The FAQ
  // supplies neither a work preference nor a valid licence.
  expect((await desk()).applicants[0]).toMatchObject({stage:'new',slotId:null,intake:{vehicle:'own',availability:null,licence:null}})
  expect(await sweep()).toEqual([])
  expect(mocks.model).not.toHaveBeenCalled()
})
it.each([hoursFAQ+' Please cancel my order',hoursFAQ+' Stop',hoursFAQ+' I want two'])('keeps a combined request protected · %#',async text=>{
  await hoursEnquiry(text)
  expect(await sweep()).toEqual([])
})
it('checks the original work question again before answering about hours',async()=>{
  await hoursEnquiry()
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.query("update whatsapp_messages set body='Changed' where id='pattern'")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})

async function continueAtRate(text:string) {
  const question=payAnswer(75,'own','en')+' I can’t agree to a different rate here. Would you like to continue your application?'
  await exchange([...price.slice(0,-1),[620,'negotiation','Could we negotiate Rs 100 per delivery ?',undefined,'form'],
    [600,'asked',question,'negotiation'],[450,'latest',text]])
}
it('answers interest at the current rate with an open invitation only',async()=>{
  await continueAtRate('Yes please !')
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,invitation(other,'Test office','en'))
  expect((await pg.query('select slot_id from recruitment.applicants')).rows).toEqual([{slot_id:null}])
})
it.each(['yes if you pay more','no thanks','What time?'])('never infers acceptance of the rate or appointment · %#',async text=>{
  await continueAtRate(text)
  expect(await sweep()).toEqual([])
  expect(mocks.send).not.toHaveBeenCalled()
})
it('does not continue a rate conversation after a change of pay',async()=>{
  await continueAtRate('Yes')
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await pg.exec("update recruitment.control set settings=settings||'{\"rate\":80}'")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})

const splitRate:Line[]=[start,open,[2047,'pay','How much we are paid per delivery ?'],
  [2031,'vehicle',"Yes, I've my own car",undefined,'intro'],[2024,'latest','I live at Roches Brunes',undefined,'intro']]
it('answers a pay question beside quoted ownership and home details without repeating intake',async()=>{
  await exchange(splitRate)
  expect(await sweep()).toEqual([{id,inbound:'latest'}])
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringMatching(/Rs 75 per successful customer delivery.*valid driving licence.*part-time/))
  expect(await sweep()).toEqual([])
  expect(mocks.model).not.toHaveBeenCalled()
})
it.each(["update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"other\"') where id='vehicle'",
  "update whatsapp_messages set body='Do not reply' where id='pay'",
  "update whatsapp_messages set status='failed' where id='intro'"])('rechecks each part of a split rate question · %#',async sql=>{
  await exchange(splitRate)
  expect(await sweep()).toHaveLength(1)
  await pg.exec(sql)
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})

it.each(['I want one','No thanks','pa anvi','do not reply','my customer is waiting','don’t contact me'])(
  'protects prior input even after a repeated question · %#',async text=>{
    await exchange(now.map(row=>row[1]==='home'?[row[0],row[1],text]:row))
    expect(await sweep()).toEqual([])
    expect(mocks.send).not.toHaveBeenCalled()
  })
it('rechecks the original intake before a delayed answer',async()=>{
  await exchange(now)
  expect(await sweep()).toHaveLength(1)
  await pg.exec("update whatsapp_messages set body='Stop' where id='home'")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})
it('recognises a reply to the preceding vehicle and town prompt on the same number',async()=>{
  await exchange(now.map(row=>row[1]==='home'?[row[0],row[1],row[2],undefined,'intro']:row))
  expect(await sweep()).toHaveLength(1)
  await run()
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(contact,owner,expect.stringContaining('days and times'))
})
it.each(['again','before','unrelated'])('rejects a quote to a later or unrelated question · %#',async target=>{
  await exchange(now.map(row=>row[1]==='home'?[row[0],row[1],row[2],undefined,target]:row))
  expect(await sweep()).toEqual([])
})
it('allows a recovered registered ad greeting and keeps the complete intake proof',async()=>{
  await exchange(now)
  await pg.exec("update whatsapp_messages set type='unsupported' where id='start'")
  expect(await sweep()).toHaveLength(1)
  await pg.exec("update whatsapp_messages set ad_id='222' where id='start'")
  await run()
  expect(mocks.send).not.toHaveBeenCalled()
})
it('shows an admin why the original text cannot be reused without disclosing the conflicting text',async()=>{
  await exchange(now)
  await pg.exec("update whatsapp_messages set body='Stop' where id='home'")
  const admin=await transaction(db=>readDesk(db,{id:'admin',name:'Admin',role:'admin'}),true)
  expect(admin.applicants[0].verificationNote).toBe('The application and the latest channel history do not match.')
  expect((await desk()).applicants[0].verificationNote).toBeUndefined()
  expect(await sweep()).toEqual([])
})
