import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { beforeAll, afterAll, beforeEach, afterEach, it, expect, vi } from 'vitest'
import { backgroundQueue, readDesk } from './store'
import { reserve, settle } from './delivery'
import { ownerOf } from './ingest'
vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))
const pg=new PGlite()
const db={query:(q:string,args?:unknown[])=>pg.query(q,args)} as unknown as Client
const desk=()=>readDesk(db,{id:'admin',role:'admin',name:'Admin'})
const page=ownerOf({channel:'messenger',business:'MBM'}),person='23050000000'
const id='11111111-1111-4111-8111-111111111111'
const notice='Lead information detected and captured'
const queue=()=>backgroundQueue(db,[])
const send=()=>reserve(db,id,{inbound:'last'})
beforeAll(async()=>{
  await pg.exec(`create role anon;create role authenticated;
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,body text,created_at timestamptz,raw jsonb,
      is_echo boolean default false,app_id text,attachments jsonb);
    create table inbox_ad_clicks(channel text,page_id text,customer_id text,ad_id text,clicked_at timestamptz);
    create table whatsapp_conversations(phone_number_id text,wa_id text,display_phone text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text,direction text,body text,created_at timestamptz,
      raw jsonb,ad_id text,ad_headline text,type text,status text,media_id text);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
},30000)
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  await pg.exec(`truncate recruitment.applicants,recruitment.turns,recruitment.slots,recruitment.activity,messenger_messages,inbox_ad_clicks;
    update recruitment.control set mode_since=now()-interval '1 hour',
    settings=settings||'{"adIds":["101"],"mode":"automatic","intake":"open","collect":true,"faq":true}';
    insert into recruitment.applicants(id,business,channel,name,contact) values('${id}','MBM','messenger','Test','${person}');
    insert into inbox_ad_clicks values('messenger','${page}','${person}','101',now()-interval '10 minutes')`)
})
afterEach(()=>vi.unstubAllEnvs())
afterAll(()=>pg.close())
async function setup(company=false,town='Quatre Bornes',twice=false) {
  const rows=[...(company?[['vehicle','Do you have company vehicle?']]:[]),['last',town],['capture',notice],
    ...(twice?[['again',notice]]:[])]
  for (const [i,[mid,body]] of rows.entries()) {
    const outbound=body===notice
    const raw=outbound?{_akmez_history:{source:'meta_graph',attachmentsTruncated:false},message:{id:mid,from:{id:page},message:body}}:
      {message:{mid,text:body},sender:{id:person},recipient:{id:page}}
    await pg.query(`insert into messenger_messages(page_id,psid,mid,direction,body,created_at,raw)
      values($1,$2,$3,$4,$5,now()-($6 * interval '1 second'),$7)`,[page,person,mid,outbound?'out':'in',body,550-i*6,raw])
  }
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'messenger',mid,$1,created_at,body from messenger_messages where direction='in'`,[id])
}
it.each([['Quatre Bornes',false],['Vacoas',true]] as const)('checks the actual ad and notice for %s',async(town,twice)=>{
  await setup(false,town,twice)
  expect((await desk()).applicants[0]).toMatchObject({replyState:'review',aiReview:'eligible'})
  expect(await queue()).toEqual([{id,inbound:'last'}])
  const claim=await send()
  expect(claim?.text).toMatch(/rider recruitment.*own vehicle/)
  await pg.query("insert into messenger_messages(page_id,psid,mid,direction,body,created_at) values($1,$2,'reply','out',$3,now())",[page,person,claim!.text])
  await settle(db,claim!,'reply')
  expect(await queue()).toEqual([])
  expect((await desk()).applicants[0]).toMatchObject({stage:'new',replyState:'answered'})
})
it('answers a company vehicle question without inferring a vehicle from a town',async()=>{
  await setup(true,'I live at Poudre Dor village')
  expect(await queue()).toHaveLength(1)
  expect((await send())?.text).toMatch(/can’t confirm whether a company vehicle/)
})
it.each([
  "update messenger_messages set is_echo=true where mid='capture'",
  "update messenger_messages set app_id='99' where mid='capture'",
  "update messenger_messages set body='Your AI agent transferred this chat to you' where mid='capture'",
  "update messenger_messages set raw='{}' where mid='capture'",
  "update messenger_messages set raw=jsonb_set(raw,'{_akmez_history,liveWebhookSeen}','true') where mid='capture'",
  "update messenger_messages set attachments='[{}]' where mid='capture'",
  "update messenger_messages set direction='in' where mid='capture'",
  "update messenger_messages set body='My order' where mid='last'",
  "update recruitment.applicants set owner_name='Staff'",
  "update recruitment.control set settings=settings||'{\"faq\":false}'",
  "update recruitment.turns set restricted=true",
  "update recruitment.turns set status='unknown'",
  "delete from inbox_ad_clicks",
  "update inbox_ad_clicks set ad_id='777'",
  "insert into inbox_ad_clicks select channel,page_id,customer_id,'999',clicked_at from inbox_ad_clicks",
  "insert into messenger_messages select page_id,psid,'other','out','Staff answer',now(),'{}',false,null,null from messenger_messages limit 1"
])('rechecks the original private thread at reservation · %#',async sql=>{
  await setup()
  expect(await queue()).toHaveLength(1)
  await pg.exec(sql)
  expect(await send()).toBeNull()
  expect((await desk()).applicants[0].stage).toBe('new')
})
it.each(['My order is in Vacoas','Stop','Yes','Can I come on Tuesday?','I live at Vacoas or Floreal'])('rejects other messages · %s',async text=>{
  await setup(false,text)
  expect(await queue()).toEqual([])
})
