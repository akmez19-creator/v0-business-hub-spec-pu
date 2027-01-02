import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import { checkOrders } from './order-review'
import { savedOrderReport } from './order-summary'
import { readOpenOrders } from './order-source'

const pg = new PGlite()
const query = vi.fn((sql: string, args: unknown[]) => pg.query(sql,args))
const db = {query} as unknown as Client
const now = new Date('2026-12-27T21:00Z')
const read = () => readOpenOrders(db, now)
const {pageId, phoneNumberId} = AI_AGENT_BUSINESSES.find(b => b.code==='MBM')!
const customer = '23050000000'
const id = '10000000-0000-4000-8000-000000000000'
const author = '10000000-0000-4000-8000-000000000001'
const token = 'a-b-c-valid-token'
const wa = 'whatsapp:' + phoneNumberId + ':' + customer
const messenger = 'messenger:' + pageId + ':' + customer

beforeAll(async () => {
  await pg.exec(`
    create table inbox_sync_state(key text primary key,cursor text,last_ok_at timestamptz,last_run_at timestamptz,last_error text,updated_at timestamptz);
    create table deliveries(id uuid primary key default gen_random_uuid(),order_code text,active_date date default '2026-12-28',
      created_at timestamptz default '2026-12-27T09:00Z',medium text default 'MBM',created_by uuid,reply_token text unique,
      status text default 'pending',qty int default 2,products text default 'Fan',list_product text default 'Fan - B1G1',
      parent_delivery_id uuid,delivery_date date default '2026-12-28',rescheduled_to date,reschedule_at timestamptz,
      reschedule_stock_mode text,stock_out boolean,stock_out_at timestamptz,replacement_from_van boolean,
      sales_type text default 'sale',cancelled_at timestamptz);
    create table order_confirmation_calls(delivery_id uuid primary key,outcome text,called_at timestamptz,result_reason text);
    create table delivery_change_log(id serial primary key,delivery_id uuid,field text,created_at timestamptz);
    create index on delivery_change_log(delivery_id,created_at desc);
    create table inbox_ai_agent_actions(delivery_id text,thread_key text,channel text,business text,
      "order" jsonb,created_at timestamptz default '2026-12-27T08:58Z');
    create table inbox_reply_audits(user_id uuid,thread_key text,channel text,business text,sent_text text,created_at timestamptz);
    create index on inbox_reply_audits(user_id,created_at desc);
    create table messenger_messages(mid text primary key,page_id text,psid text,direction text,created_at timestamptz,
      body text,raw jsonb,attachments jsonb);
    create index on messenger_messages(page_id,psid,created_at desc);
    create table whatsapp_messages(id text primary key,phone_number_id text,wa_id text,direction text,created_at timestamptz,
      body text,raw jsonb,type text default 'text',media_id text,error text,status text);
    create index on whatsapp_messages(phone_number_id,wa_id,created_at desc);
  `)
})
afterAll(() => pg.close())
beforeEach(async () => {
  query.mockClear()
  await pg.exec('truncate inbox_sync_state,deliveries,order_confirmation_calls,delivery_change_log,inbox_ai_agent_actions,inbox_reply_audits,messenger_messages,whatsapp_messages')
  await pg.query("insert into deliveries(id,order_code,created_by,reply_token) values ($1,'AK-123',$2,$3)", [id,author,token])
})

async function ai(key=wa,order=id) {
  await pg.query(`insert into inbox_ai_agent_actions(delivery_id,thread_key,channel,business,"order")
    values ($1,$2,$3,'MBM','{"region":"South"}')`,[order,key,key.split(':')[0]])
}
async function manual(key=messenger,url='https://www.madebymoris.co/reply/'+token) {
  await pg.query(`insert into inbox_reply_audits values ($1,$2,$3,'MBM',$4,'2026-12-27T09:01Z')`,
    [author,key,key.split(':')[0],'Your link: '+url])
}

it('checks the exact private channel after booking, even for an issued, confirmed order', async () => {
  await ai()
  await pg.query("insert into order_confirmation_calls values ($1,'confirmed','2026-12-27T10:00Z',null)",[id])
  await pg.query("insert into delivery_change_log(delivery_id,field,created_at) values ($1,'qty','2026-12-27T12:00Z'),($1,'status','2026-12-27T22:00Z')",[id])
  await pg.exec("update deliveries set status='assigned',stock_out=true,stock_out_at='2026-12-27T11:00Z'")
  await pg.query(`insert into whatsapp_messages(id,phone_number_id,wa_id,direction,created_at,body,status) values
    ('wrong1','12345',$2,'in','2026-12-27T10:20Z','Other business',null),
    ('wrong2',$1,'33333','in','2026-12-27T10:22Z','Other person',null),
    ('old',$1,$2,'in','2026-12-27T09:00Z','Before',null),
    ('late',$1,$2,'in','2026-12-27T21:01Z','Future',null),
    ('later',$1,$2,'out','2026-12-27T10:40Z','Noted','sent'),
    ('cancel',$1,$2,'in','2026-12-27T10:30Z','Cancel please',null)`,[phoneNumberId,customer])
  const result = await read()
  expect(result).toEqual({overflow:false,orders:[{
    id,code:'AK-123',day:'2026-12-28',createdAt:'2026-12-27T09:00:00.000Z',product:'Fan',qty:2,label:'Fan - B1G1',
    confirmedAt:'2026-12-27T10:00:00.000Z',cancelledCall:false,issued:true,multi:false,link:'linked',incomplete:false,
    edits:[{field:'qty',at:'2026-12-27T12:00:00.000Z'}],
    messages:[{at:'2026-12-27T10:30:00.000Z',direction:'in',text:'Cancel please'},
      {at:'2026-12-27T10:40:00.000Z',direction:'out',text:'Noted'}],
  }]})
  expect(query).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(result)).not.toContain(customer)
})

it('matches a single creator-sent proforma without exposing the token or audit data', async () => {
  await manual()
  await pg.query(`insert into messenger_messages(mid,page_id,psid,direction,created_at,body) values
    ('a',$1,$2,'out','2026-12-27T09:01Z',$3), ('b',$1,$2,'in','2026-12-27T10:00Z','Make it 3'),
    ('c','55555',$2,'in','2026-12-27T10:01Z','Another page')`,[pageId,customer,'https://madebymoris.co/reply/'+token])
  const [order] = (await read()).orders
  expect(order.link).toBe('linked')
  expect(order.messages.map(m=>m.text)).toEqual(['https://madebymoris.co/reply/[private]','Make it 3'])
  expect(JSON.stringify(order)).not.toContain(token)
  expect(JSON.stringify(query.mock.calls)).not.toContain(token)
})

it.each([
  "update inbox_reply_audits set user_id=gen_random_uuid()",
  "update inbox_reply_audits set created_at=created_at+interval '10 minutes'",
  "update inbox_reply_audits set sent_text=sent_text||'other'",
  "update inbox_reply_audits set sent_text=sent_text||' '||sent_text",
  "update inbox_reply_audits set sent_text=replace(sent_text,'www.','wrong.')",
])('rejects a near-match and never uses an amendment as the original booking (%s)', async sql => {
  await ai()
  await pg.exec('update inbox_ai_agent_actions set "order"=null')
  await manual()
  await pg.exec(sql)
  expect((await read()).orders[0]).toMatchObject({link:'unlinked',messages:[]})
})

it.each(['business','page','channel','two manual chats','conflicting AI and manual'])('protects ambiguous %s',async conflict=>{
  await manual()
  await pg.query(`insert into messenger_messages(mid,page_id,psid,direction,created_at,body)
    values ('a',$1,$2,'in','2026-12-27T10:00Z','Not attributable')`,[pageId,customer])
  if (conflict==='business') await pg.exec("update inbox_reply_audits set business='DBM'")
  if (conflict==='page') await pg.exec("update deliveries set medium='DBM'")
  if (conflict==='channel') await pg.exec("update inbox_reply_audits set channel='whatsapp'")
  if (conflict==='two manual chats') await manual(wa)
  if (conflict==='conflicting AI and manual') await ai()
  expect((await read()).orders[0]).toMatchObject({link:'ambiguous',messages:[]})
})

it('keeps paid additions, flags a shared thread, and excludes gifts and closed lines',async()=>{
  await ai()
  const {rows} = await pg.query<{id:string}>("insert into deliveries(parent_delivery_id,status) values ($1,'picked_up') returning id",[id])
  await pg.exec(`insert into deliveries(status,sales_type) values ('delivered','sale'), ('cancelled','sale'),
    ('assigned','free_item'),('pending','refund'); insert into deliveries(cancelled_at) values ('2026-12-27T15:00Z')`)
  const first = (await read()).orders
  expect(first).toHaveLength(2)
  expect(first.every(o=>o.multi)).toBe(true)
  expect(first.find(o=>o.id!==id)).toMatchObject({issued:true,link:'unlinked'})
  await pg.exec('update deliveries set parent_delivery_id=null')
  await ai(wa,rows[0].id)
  expect((await read()).orders.every(o=>o.multi && o.link==='linked')).toBe(true)
})

it('ignores old confirmations and stock ticks after a move, but retains a new cancellation call',async()=>{
  await pg.query("insert into order_confirmation_calls values ($1,'confirmed','2026-12-27T10:00Z',null)",[id])
  await pg.exec(`update deliveries set stock_out=true,stock_out_at='2026-12-27T11:00Z',reschedule_at='2026-12-27T13:00Z',
    active_date='2026-12-29',rescheduled_to='2026-12-29'`)
  expect((await read()).orders[0]).toMatchObject({confirmedAt:null,issued:false,day:'2026-12-29'})
  await pg.exec(`update order_confirmation_calls set outcome='cancelled',called_at='2026-12-27T14:00Z';
    update deliveries set reschedule_stock_mode='from_van'`)
  expect((await read()).orders[0]).toMatchObject({cancelledCall:true,issued:true})
})

it('removes stale originals, edits, attachments, uncertain sends and imported notices while keeping readable text',async()=>{
  await ai()
  await pg.query(`insert into whatsapp_messages(id,phone_number_id,wa_id,direction,created_at,body,type,raw,status) values
    ('old',$1,$2,'in','2026-12-27T10:00Z','Cancelled!','text',null,null),
    ('edit',$1,$2,'in','2026-12-27T10:01Z','corrected','edit','{"edit":{"original_message_id":"old"}}',null),
    ('media',$1,$2,'in','2026-12-27T10:02Z','photo','image',null,null),
    ('bad',$1,$2,'out','2026-12-27T10:03Z','We cancelled it','text',null,'failed'),
    ('notice',$1,$2,'out','2026-12-27T10:04Z','Imported','text','{"imported":true}','sent'),
    ('sender',$1,$2,'in','2026-12-27T10:05Z','Other sender','text','{"from":"other"}',null),
    ('ok',$1,$2,'in','2026-12-27T10:06Z','Only 2','text',null,null)`,[phoneNumberId,customer])
  const [order] = (await read()).orders
  expect(order.incomplete).toBe(true)
  expect(order.messages.map(m=>m.text)).toEqual(['Only 2'])
})

it('keeps the fact of a shared location without exposing its coordinates',async()=>{
  await ai()
  await pg.query(`insert into whatsapp_messages(id,phone_number_id,wa_id,direction,created_at,body,type,raw)
    values ('pin',$1,$2,'in','2026-12-27T10:01Z','Location shared: https://maps.google.com/?q=-20,57','location',$3)`,
    [phoneNumberId,customer,{type:'location',from:customer,id:'pin'}])
  const [order] = (await read()).orders
  expect(order.messages).toEqual([{at:'2026-12-27T10:01:00.000Z',direction:'in',text:'Location shared'}])
  expect(order.incomplete).toBe(false)
})

it('marks truncated histories, keeps the newest 100 and does not scan other contacts',async()=>{
  await ai(messenger)
  await pg.query(`insert into messenger_messages(mid,page_id,psid,created_at,direction,body)
    select i::text,$1,$2,timestamptz '2026-12-27T10:00Z'+i*interval '1 second','in',i::text from generate_series(1,101) n(i)`,[pageId,customer])
  const [order] = (await read()).orders
  expect(order.incomplete).toBe(true)
  expect(order.messages).toHaveLength(100)
  expect(order.messages[0].text).toBe('2')
  expect(order.messages.at(-1)?.text).toBe('101')
})

it('prioritises today in Mauritius and reports excess lines instead of silently dropping them',async()=>{
  await pg.exec("insert into deliveries(active_date) select '2026-12-29' from generate_series(1,2500)")
  const result = await read()
  expect(result.overflow).toBe(true)
  expect(result.orders).toHaveLength(2500)
  expect(result.orders[0].id).toBe(id)
})

it('scans a confirmed order, records the risk once, preserves data and drops it when resolved',async()=>{
  await ai()
  await pg.query("insert into order_confirmation_calls values ($1,'confirmed','2026-12-27T10:00Z',null)",[id])
  await pg.exec("update deliveries set qty=1,list_product='Fan',stock_out=true,stock_out_at='2026-12-27T11:00Z'")
  await pg.query("insert into whatsapp_messages(id,phone_number_id,wa_id,direction,created_at,body) values ('two',$1,$2,'in','2026-12-27T12:20Z','Please make it two')",[phoneNumberId,customer])
  const current = { query: async (sql:string,args?:unknown[])=>{
    const r=await pg.query(sql,args)
    return {...r,rowCount:r.affectedRows}
  }} as unknown as Client
  expect(await checkOrders(current,now)).toBe('saved')
  const report=await savedOrderReport(current,now)
  expect(report).toMatchObject({open:1,flagged:1,afterConfirmation:1,issuedFlags:1,alerts:[{id,signals:['quantity']}]})
  expect(JSON.stringify(report)).not.toMatch(/23050000000|make it|Fan|valid-token/)
  expect((await pg.query('select qty,status from deliveries')).rows).toEqual([{qty:1,status:'pending'}])
  expect(await checkOrders(current,now)).toBe('skipped')
  await pg.exec('update deliveries set qty=2')
  const next=new Date(+now+15*60_000)
  expect(await checkOrders(current,next)).toBe('saved')
  expect(await savedOrderReport(current,next)).toMatchObject({open:1,flagged:0,alerts:[]})
  expect(await checkOrders(current,now)).toBe('skipped')
  expect((await pg.query('select count(*)::int as n from inbox_sync_state')).rows).toEqual([{n:1}])
})

it('distinguishes a missing link from a verified clear order and rejects tainted reports', async()=>{
  const current = {query:async(sql:string,args?:unknown[])=>{
    const r=await pg.query(sql,args)
    return {...r,rowCount:r.affectedRows}
  }} as unknown as Client
  expect(await checkOrders(current,now)).toBe('saved')
  expect(await savedOrderReport(current,now)).toMatchObject({open:1,unlinked:1,flagged:0,alerts:[{id,signals:[]}]})
  await pg.exec("update inbox_sync_state set cursor = (cursor::jsonb || '{\"unsafe\":true}'::jsonb)::text")
  expect(await savedOrderReport(current,now)).toBeNull()
})

const secondToken = 'second-valid-token'
const pairText = 'Fan\nhttps://www.madebymoris.co/reply/' + token +
  '\n\nGlass\nhttps://www.madebymoris.co/reply/' + secondToken +
  '\n\nTotal for both products is Rs 950. The rider will call you before delivery.'

async function manualPair() {
  await pg.query("insert into deliveries(parent_delivery_id,created_by,reply_token,products) values ($1,$2,$3,'Glass')",
    [id,author,secondToken])
  await manual(messenger,pairText)
}

it('reads one exact manual pair as two related orders, without disclosing either link',async()=>{
  await manualPair()
  await pg.query('insert into messenger_messages(mid,page_id,psid,direction,created_at,body) values ' +
    "('a',$1,$2,'out','2026-12-27T09:01Z',$3), ('b',$1,$2,'in','2026-12-27T10:00Z','Cancel please')",
    [pageId,customer,pairText])
  const {orders} = await read()
  expect(orders).toHaveLength(2)
  for (const order of orders) {
    expect(order).toMatchObject({link:'linked',multi:true})
    expect(order.messages.map(m=>m.text)).toEqual([pairText.replace(token,'[private]').replace(secondToken,'[private]'),'Cancel please'])
  }
  await manual(wa,pairText)
  for (const order of (await read()).orders) expect(order).toMatchObject({link:'ambiguous',messages:[]})
})

it.each([
  "update deliveries set parent_delivery_id=null",
  "update deliveries set products='Fan'",
  "update deliveries set sales_type='exchange'",
  "update deliveries set created_by=gen_random_uuid() where parent_delivery_id is not null",
  "update deliveries set created_at=created_at+interval '1 microsecond' where parent_delivery_id is not null",
  "update deliveries set delivery_date=delivery_date+1 where parent_delivery_id is not null",
  "update deliveries set active_date=active_date+1 where parent_delivery_id is not null",
  "update deliveries set medium='DBM' where parent_delivery_id is not null",
  "update inbox_reply_audits set user_id=gen_random_uuid()",
  "update inbox_reply_audits set business='DBM'",
  "update inbox_reply_audits set created_at=created_at+interval '10 minutes'",
  "update inbox_reply_audits set sent_text=replace(sent_text,'Total for both','Price of both')",
  "update inbox_reply_audits set sent_text=replace(sent_text,'www.madebymoris.co/reply/second','foreign.invalid/reply/second')",
  "update inbox_reply_audits set sent_text=replace(sent_text,'https://www.madebymoris.co/reply/second-valid-token','')",
  "update inbox_reply_audits set sent_text=replace(sent_text,'second-valid-token','a-b-c-valid-token')",
  "update inbox_reply_audits set sent_text=sent_text||' https://www.madebymoris.co/reply/other-token'",
  "update inbox_reply_audits set sent_text=sent_text||' https://foreign.invalid/'",
])('never infers a booking from unrelated or incomplete pair evidence (%s)',async sql=>{
  await manualPair()
  await pg.exec(sql)
  for (const order of (await read()).orders) expect(order).toMatchObject({link:'unlinked',messages:[]})
})
