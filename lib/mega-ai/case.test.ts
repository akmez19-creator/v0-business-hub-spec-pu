import { PGlite } from '@electric-sql/pglite'
import { afterAll,beforeAll,beforeEach,expect,it,vi } from 'vitest'
import { createElement } from 'react'
import { FeedItem } from '@/components/dashboard/ai-agent/feed-item'
import { renderToStaticMarkup } from 'react-dom/server'
import { AI_AGENT_BUSINESSES,AI_AGENT_EMAIL,type ActionRow } from '@/lib/inbox-ai-agent/contract'
import { caseThread, loadCase } from './case'
import { CaseView } from '@/components/dashboard/mega-case'

const m=vi.hoisted(()=>({user:vi.fn(),phone:vi.fn(),db:vi.fn(),path:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('next/navigation',()=>({usePathname:m.path}))
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:m.db}))
vi.mock('@/lib/admin-account-panel/server',()=>({phoneContext:m.phone}))
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({auth:{getUser:m.user}})}))

const pg=new PGlite()
const owner=AI_AGENT_BUSINESSES.find(b=>b.code==='MBM')!.phoneNumberId
const page=AI_AGENT_BUSINESSES.find(b=>b.code==='DBM')!.pageId
const thread='whatsapp:'+owner+':23050000000'
const query=vi.fn((sql:string,args?:unknown[])=>pg.query(sql,args))
beforeAll(async()=>{
  await pg.exec(`create table profiles(id int primary key,name text,role text,approved boolean,email text);
    create table inbox_ai_agent_actions(id bigint primary key,channel text,thread_key text,business text,
      created_at timestamptz,decided_at timestamptz,decision text,inbound_message_id text,customer_text text,reply_text text,reason text);
    create table inbox_reply_audits(id serial primary key,channel text default 'whatsapp',thread_key text,business text default 'MBM',
      customer_text text default 'I want two',sent_text text,user_id int,created_at timestamptz,origin text default 'manual');
    create table whatsapp_messages(phone_number_id text,wa_id text,id text,direction text,type text,body text);
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,raw jsonb);
    insert into profiles values(1,'Example Admin','admin',true,'admin@example.test'),(2,'Example Staff','marketing_agent',true,'agent@example.test'),
      (3,'Example Manager','manager',true,'manager@example.test'),(4,'Example Store','storekeeper',true,'store@example.test'),
      (5,'Unapproved','admin',false,'pending@example.test');`)
  await pg.query("insert into profiles values(6,'AI','marketing_agent',true,$1)",[AI_AGENT_EMAIL.toUpperCase()])
},30000)
beforeEach(async()=>{
  vi.clearAllMocks()
  m.phone.mockResolvedValue(null)
  m.user.mockResolvedValue({data:{user:{id:1}}})
  m.db.mockResolvedValue({query,end:async()=>{}})
  await pg.exec('truncate inbox_ai_agent_actions,inbox_reply_audits,whatsapp_messages,messenger_messages restart identity')
  await pg.query("insert into whatsapp_messages values($1,'23050000000','native','in','text','I want two')",[owner])
  await pg.query(`insert into inbox_ai_agent_actions values(11,'whatsapp',$1,'MBM',now()-interval '65 minutes',
    now()-interval '1 hour','held','native','I want two','Which product?','product_unmatched')`,[thread])
})
afterAll(()=>pg.close())
async function audit(text:string,minutes:number,staff=2) {
  await pg.query(`insert into inbox_reply_audits(thread_key,sent_text,user_id,created_at)
    select thread_key,$1,$2,decided_at+$3::int*interval '1 minute' from inbox_ai_agent_actions where id=11`,[text,staff,minutes])
}

it('resolves a hold to its private thread only for the authorised admin and configured page',async()=>{
  expect(await caseThread('1','11')).toBe(thread)
  expect(await caseThread('4','11')).toBeNull()
  expect(await caseThread('1','11&other')).toBeNull()
  await pg.exec("update inbox_ai_agent_actions set business='DBM'")
  expect(await caseThread('1','11')).toBeNull()
})

it('returns only the selected private decision and its first likely staff response, in a read-only snapshot',async()=>{
  await audit('Too early',-1)
  await audit('Automation',1,6)
  await audit('Unapproved',2,5)
  await audit('Please share the product name.',3)
  await audit('Later',5)
  const item=await loadCase('11')
  expect(query.mock.calls[0][0]).toContain('read only')
  expect(item).toMatchObject({decision:'held',reason:'product unmatched',customer:'I want two',draft:'Which product?',
    match:{text:'Please share the product name.',origin:'manual'}})
  expect(JSON.stringify(item)).not.toMatch(/Example|23050000000|agent@example|Automation|Too early|Later/)
})

it('accepts private Messenger with a verified sender and configured page only',async()=>{
  await pg.query("insert into messenger_messages values($1,'90000001','native','in','I want two','{}')",[page])
  await pg.query("update inbox_ai_agent_actions set channel='messenger',business='DBM',thread_key=$1",['messenger:'+page+':90000001'])
  expect(await loadCase('11')).toMatchObject({channel:'messenger',business:'DBM',match:null})
  await pg.exec("update messenger_messages set raw='{\"message\":{\"is_deleted\":true}}'")
  expect(await loadCase('11')).toBeNull()
})

it('denies account views, unauthenticated, unapproved and non-admin accounts',async()=>{
  m.phone.mockResolvedValueOnce({canWrite:true})
  expect(await loadCase('11')).toBeNull()
  for(const user of [null,{id:1,app_metadata:{support_view:true}}]) {
    m.user.mockResolvedValueOnce({data:{user}})
    expect(await loadCase('11')).toBeNull()
  }
  expect(m.db).not.toHaveBeenCalled()
  for(const id of [2,3,4,5]) {
    m.user.mockResolvedValueOnce({data:{user:{id}}})
    expect(await loadCase('11')).toBeNull()
  }
  expect(query.mock.calls.some(([sql])=>sql.includes('inbox_ai_agent_actions'))).toBe(false)
})

it('rejects noncanonical, negative and unsafe identifiers before accessing data',async()=>{
  for(const action of ['0','-1','11.0','011','11x','11 or 1=1','9007199254740992','']) expect(await loadCase(action)).toBeNull()
  expect(m.db).not.toHaveBeenCalled()
})

it.each(["update inbox_ai_agent_actions set channel='comment'","update inbox_ai_agent_actions set business='DBM'",
  "update whatsapp_messages set direction='out'","update whatsapp_messages set body='Other'",
  "update whatsapp_messages set type='image'","update whatsapp_messages set wa_id='other'",
  "update inbox_ai_agent_actions set decision='pending'"])('hides unavailable or invalid action proof (%#)',async sql=>{
  await pg.exec(sql)
  expect(await loadCase('11')).toBeNull()
})

it.each(["update inbox_reply_audits set customer_text='I want one'","update inbox_reply_audits set thread_key='other'",
  "update inbox_reply_audits set channel='messenger'","update inbox_reply_audits set business='DBM'",
  "update inbox_reply_audits set origin='order_link'",
  "insert into inbox_ai_agent_actions select 12,channel,thread_key,business,created_at,decided_at,decision,'other',customer_text,null,null from inbox_ai_agent_actions",
  "insert into inbox_ai_agent_actions select 12,channel,thread_key,business,created_at,decided_at+interval '1 minute',decision,'other',customer_text,null,null from inbox_ai_agent_actions",
  "insert into inbox_reply_audits(thread_key,sent_text,user_id,created_at) select thread_key,'Tie',2,created_at from inbox_reply_audits"])(
  'does not attach unrelated or ambiguous audit rows (%#)',async sql=>{
    await audit('First',5)
    await pg.exec(sql)
    await audit('Late',31)
    expect(await loadCase('11')).toMatchObject({match:null})
  })

it('renders the comparison with contacts masked, tentative status and dashboard navigation',async()=>{
  await audit('Please call 5111 1111 or staff@example.test',30)
  const html=renderToStaticMarkup(await CaseView({action:'11'}))
  expect(html).toMatch(/Possible match/)
  expect(html).toContain('Conversation history')
  expect(html).toContain('Please call [hidden] or [hidden]')
  expect(html).not.toMatch(/staff@example|5111|23050000000|Example Staff/)
  for (const link of ['agent&amp;decision=held','audit','fixes']) expect(html).toContain('?view='+link)
  expect(renderToStaticMarkup(await CaseView({action:'99'}))).toContain('unavailable')
})

it('links only a valid private action from the Mega AI feed and leaves legacy controls intact',()=>{
  const now=Date.now()
  const row:ActionRow={id:11,channel:'whatsapp',business:'MBM',decision:'held',threadKey:thread,
    createdAt:new Date(now).toISOString(),decidedAt:null,customerText:'I need two',customerName:null,
    inboundMessageId:'example',inboundAt:null,reason:'product_unmatched',reasonDetail:null,replyText:null,
    assist:null,order:null,deliveryId:null,providerMessageId:null,auditId:null,followup:null,flaggedAt:null,flaggedBy:null,flagNote:null}
  const render=(patch:Partial<ActionRow>={})=>renderToStaticMarkup(createElement(FeedItem,
    {row:{...row,...patch},now,onFlag:vi.fn(),onResume:vi.fn()}))
  m.path.mockReturnValue('/dashboard/mega-ai')
  expect(render()).toContain('/dashboard/mega-ai?view=case&amp;action=11')
  expect(render({id:-1})).not.toContain('view=case')
  expect(render({channel:'comment'})).not.toContain('view=case')
  expect(render({decision:'pending'})).not.toContain('view=case')
  m.path.mockReturnValue('/dashboard/ai-agent')
  const html=render()
  expect(html).not.toContain('view=case')
  expect(html).toContain('Conversation history')
  expect(html).toContain('What do we do?')
})
