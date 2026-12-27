import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll,beforeAll,beforeEach,expect,it,vi } from 'vitest'
import { AI_AGENT_BUSINESSES,type BusinessCode } from '@/lib/inbox-ai-agent/contract'
import { CHECKED,PRIVATE_REVIEW } from '@/lib/recruitment/pending'
import { readHistory } from './history'

vi.mock('server-only',()=>({}))
const pg=new PGlite()
const query=vi.fn((sql:string,args?:unknown[])=>pg.query(sql,args))
const until=new Date('2026-01-08T09:00:00.000Z')
const read=()=>readHistory({query} as unknown as Client,until)
const date=(age:number)=>new Date(+until-age*1000)
beforeAll(async()=>{
  await pg.exec(`
    create schema recruitment;
    create table recruitment.applicants(id serial primary key,business text,channel text,contact text,
      stage text default 'new',slot_id int,details text default '',owner_id int,owner_name text,unique(business,channel,contact));
    create table recruitment.turns(applicant_id int,channel text,inbound_id text,received timestamptz,body text,
      restricted boolean default false,resolved boolean default false,status text,reason text,reply text,
      claimed timestamptz,sent_at timestamptz,outbound_id text,primary key(channel,inbound_id));
    create table inbox_ai_agent_actions(created_at timestamptz,thread_key text,inbound_message_id text,
      business text,channel text,customer_text text,decision text,reason text,flagged_at timestamptz,
      unique(thread_key,inbound_message_id));
    create table inbox_ai_agent_thread_controls(thread_key text primary key,paused boolean);
    create table whatsapp_messages(id text primary key,phone_number_id text,wa_id text,direction text,
      created_at timestamptz,body text,raw jsonb,type text,media_id text);
    create table messenger_messages(mid text primary key,page_id text,psid text,direction text,
      created_at timestamptz,body text,raw jsonb,attachments jsonb);`)
},30000)
beforeEach(async()=>{
  query.mockClear()
  await pg.exec('truncate recruitment.applicants,recruitment.turns,inbox_ai_agent_actions,inbox_ai_agent_thread_controls,whatsapp_messages,messenger_messages restart identity')
})
afterAll(()=>pg.close())

type Options={channel?:'messenger'|'whatsapp',business?:BusinessCode,contact?:string,age?:number,rider?:boolean,sent?:boolean}
async function event(id:string,text:string,{channel='whatsapp',business='MBM',contact='23051111111',age=90,rider=false,sent=false}:Options={}) {
  const source=AI_AGENT_BUSINESSES.find(b=>b.code===business)!
  const wa=channel==='whatsapp',owner=wa?source.phoneNumberId:source.pageId
  const raw=wa?{type:'text',id,from:contact,text:{body:text},_inbox:{contentSource:'webhook'}}:
    {sender:{id:contact},recipient:{id:owner},message:{mid:id,text}}
  const args=[id,owner,contact,date(age),text,raw]
  if (wa) await pg.query("insert into whatsapp_messages values($1,$2,$3,'in',$4,$5,$6,'text',null)",args)
  else await pg.query("insert into messenger_messages values($1,$2,$3,'in',$4,$5,$6,null)",args)
  if (!rider) return pg.query("insert into inbox_ai_agent_actions values($1,$2,$3,$4,$5,$6,$7,'product_unmatched',null)",
    [date(age),[channel,owner,contact].join(':'),id,business,channel,text,sent?'sent':'held'])
  const {rows}=await pg.query<{id:number}>('insert into recruitment.applicants(business,channel,contact) values($1,$2,$3) on conflict(business,channel,contact) do update set contact=excluded.contact returning id',[business,channel,contact])
  await pg.query('insert into recruitment.turns(applicant_id,channel,inbound_id,received,body,status,reason) values($1,$2,$3,$4,$5,$6,$7)',
    [rows[0].id,channel,id,date(age),text,sent?'sent':null,sent?null:CHECKED])
}

it('uses a single read-only query, separate sources and stable opaque conversation keys',async()=>{
  await event('a','I need two')
  await event('b','Where is my order?',{sent:true})
  await event('c','I want to be a rider',{channel:'messenger',business:'DBM'})
  await event('d','I want a job',{rider:true})
  await event('e','I have a car',{rider:true,business:'DBM',sent:true})
  await pg.exec('begin read only')
  try {
    const result=await read()
    expect(query).toHaveBeenCalledOnce()
    expect(result).toMatchObject({salesLimited:false,riderLimited:false,
      sales:[{text:'I want to be a rider',source:'sales',held:true},{text:'Where is my order?',held:false},{text:'I need two',held:true}],
      rider:[{text:'I have a car',source:'rider',held:false},{text:'I want a job',held:true}]})
    expect(result.sales[1].key).toBe(result.sales[2].key)
    expect(result.sales[1].key).toBe(result.rider[1].key)
    expect(new Set([...result.sales,...result.rider].map(s=>s.key)).size).toBe(3)
    expect(result.sales[0].key).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(result)).not.toMatch(/23051111111|messenger:|whatsapp:|product_unmatched/)
    expect(await read()).toEqual(result)
  } finally {await pg.exec('rollback')}
})

it('accepts quantity requests and positive or mixed courier examples without altering their words',async()=>{
  const examples=['Can I buy one?','Can I buy two?','Can I buy 1?','Can I buy 2?','Can I purchase two?',
    'I would like to buy three','I would like to order one','I need three','Can I have three?',
    'I want to be a courier','How do I become a courier?','I want to join as a delivery partner',
    'Do you accept part time couriers?', 'Mo le travay kom livreur','Mo anvi fer travay livreur',
    'Je voudrais être coursier','How can I apply for delivery work?','How to apply for delivery work?',
    'I want to be a rider but cancel my order','Are you hiring or selling?',
    'Je veux devenir livreur et acheter un produit','Mo rod travay livreur ek aste enn fan']
  for (const [i,text] of examples.entries()) await event('x'+i,text)
  expect((await read()).sales.map(r=>r.text).sort()).toEqual(examples.sort())
})

it('limits both sources to the exact half-open seven day interval',async()=>{
  for (const rider of [false,true]) for(const age of [-1,0,1,604800,604801])
    await event(rider+'-'+age,age===1?'I want one':'I want two',{rider,age})
  const result=await read()
  for(const list of [result.sales,result.rider]) expect(list.map(r=>r.text)).toEqual(['I want one','I want two'])
})

it('rejects whole turns containing unknown words, personal fields, links, placeholders, appointments or fragmented digits',async()=>{
  const unsafe=['I want 2 Example','My name is Example','I am 24','age 18','123','12 34 56 78','1-2-3',
    'https://example.test','job.work','job@work','[Image]','[Attachment]','I want 2\nPlease','I want one 🪪',
    'Interview tomorrow','Monday 10 am','I have a licence number','I live in Town','I need '+ 'one '.repeat(40)]
  for(const [i,text] of unsafe.entries()) await event('x'+i,text,{rider:i%2===0})
  expect(await read()).toEqual({sales:[],rider:[],salesLimited:false,riderLimited:false})
})

it('verifies original direction, recipient, sender, payload, message ID, and attachment or edit state',async()=>{
  for(let i=0;i<7;i++) {
    await event('wa'+i,'I need two')
    await event('fb'+i,'I want to be a driver',{channel:'messenger',rider:true})
  }
  await pg.exec(`
    update whatsapp_messages set direction='out' where id='wa0';
    update whatsapp_messages set raw=raw||'{"context":{}}' where id='wa1';
    update whatsapp_messages set raw=raw||'{"from":"other"}' where id='wa2';
    update whatsapp_messages set media_id='file' where id='wa3';
    update whatsapp_messages set type='image' where id='wa4';
    update whatsapp_messages set raw=raw||'{"id":"other"}' where id='wa5';
    insert into whatsapp_messages select 'edit',phone_number_id,wa_id,'in',created_at,null,
      '{"edit":{"original_message_id":"wa6"}}','edit',null from whatsapp_messages where id='wa6';
    update messenger_messages set direction='out' where mid='fb0';
    update messenger_messages set raw=raw||'{"recipient":{"id":"other"}}' where mid='fb1';
    update messenger_messages set raw=jsonb_set(raw,'{message,reply_to}','{}') where mid='fb2';
    update messenger_messages set attachments='[{}]' where mid='fb3';
    update messenger_messages set raw=jsonb_set(raw,'{message,is_deleted}','true') where mid='fb4';
    update messenger_messages set body='I need 2' where mid='fb5';
    update messenger_messages set created_at=created_at+interval '1 second' where mid='fb6';`)
  const result=await read()
  expect(result.sales).toEqual([])
  expect(result.rider).toEqual([])
})

it('protects restricted, queued, flagged, paused, assigned, booked and mis-scoped messages',async()=>{
  for(let i=0;i<12;i++) await event('m'+i,'I need one',{rider:i>=5,contact:String(23050000000+i)})
  await pg.exec(`
    update inbox_ai_agent_actions set flagged_at=now() where inbound_message_id='m0';
    update inbox_ai_agent_actions set business='DBM' where inbound_message_id='m1';
    update inbox_ai_agent_actions set channel='comment' where inbound_message_id='m2';
    update inbox_ai_agent_actions set reason='agent_has_it' where inbound_message_id='m3';
    insert into inbox_ai_agent_thread_controls select thread_key,true from inbox_ai_agent_actions where inbound_message_id='m4';
    update recruitment.turns set restricted=true where inbound_id='m5';
    update recruitment.applicants set owner_id=1 where contact='23050000006';
    update recruitment.applicants set stage='scheduled',slot_id=1 where contact='23050000007';
    update recruitment.turns set status='unknown' where inbound_id='m8';
    update recruitment.turns set resolved=true where inbound_id='m9';
    update recruitment.applicants set details='assigned' where contact='23050000010';`)
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='m11'",[PRIVATE_REVIEW])
  expect(await read()).toEqual({sales:[],rider:[],salesLimited:false,riderLimited:false})
})

it('limits each eligible source independently and flags a real extra turn, with stable tie ordering',async()=>{
  const owner=AI_AGENT_BUSINESSES.find(b=>b.code==='MBM')!.phoneNumberId
  await pg.query(`insert into whatsapp_messages
    select mid,$1,contact,'in',$2::timestamptz,body,jsonb_build_object('type','text','id',mid,'from',contact,
      'text',jsonb_build_object('body',body),'_inbox',jsonb_build_object('contentSource','webhook')),'text',null
    from (select n::text as mid,case when n<=2001 then '23050000001' else '23050000002' end as contact,
      case when n=1 then 'I want three' when n=2001 then 'I want two' else 'I want one' end as body
      from generate_series(1,4001) n) q`,[owner,date(10)])
  await pg.exec(`
    insert into inbox_ai_agent_actions
      select created_at,'whatsapp:'||phone_number_id||':'||wa_id,id,'MBM','whatsapp',body,'held','product_unmatched',null
      from whatsapp_messages where wa_id='23050000001';
    insert into recruitment.applicants(business,channel,contact) values('MBM','whatsapp','23050000002');
    insert into recruitment.turns(applicant_id,channel,inbound_id,received,body)
      select 1,'whatsapp',id,created_at,body from whatsapp_messages where wa_id='23050000002';`)
  const result=await read()
  expect(result.sales).toHaveLength(2000)
  expect(result.rider).toHaveLength(2000)
  expect(result.salesLimited).toBe(true)
  expect(result.riderLimited).toBe(false)
  expect(result.sales.some(r=>r.text==='I want three')).toBe(false)
  expect(result.sales.some(r=>r.text==='I want two')).toBe(true)
})
