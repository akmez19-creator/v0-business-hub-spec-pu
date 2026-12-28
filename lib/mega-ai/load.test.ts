// Exercise the real transaction, role check, aggregation and evidence queries.
// Only the database connection and the full Recruitment desk are substituted.
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { QUESTION } from '@/lib/inbox-ai-agent/product-question'
import { loadSnapshot, outcomes } from './load'

const pg=new PGlite()
const io=vi.hoisted(()=>({connect:vi.fn(),desk:vi.fn()}))
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:io.connect}))
vi.mock('@/lib/recruitment/store',async original=>({
  ...await original<typeof import('@/lib/recruitment/store')>(), readDesk:io.desk,
}))
const query=vi.fn((sql:string,args?:unknown[])=>pg.query(sql,args))
const end=vi.fn(async()=>{})
const db={query,end} as unknown as Client
beforeAll(async()=>{
  await pg.exec(`
    create table inbox_sync_state(key text primary key,cursor text,last_ok_at timestamptz);
    create table profiles(id text primary key, name text, email text, role text, approved boolean);
    insert into profiles values
      ('owner','private-name','owner@example.test','admin',true),
      ('pending','pending-name','pending@example.test','admin',false),
      ('store','store-name','store@example.test','storekeeper',true),
      ('other','other-name','other@example.test','manager',true);
    create table inbox_ai_agent_actions(id serial primary key, created_at timestamptz default now()-interval '15 minutes',
      decided_at timestamptz, channel text default 'whatsapp', thread_key text default 'whatsapp:office:contact',
      business text default 'MBM', customer_text text default 'private-question', decision text default 'sent',
      reason text,reason_detail text,provider_message_id text,reply_text text,followup jsonb,flagged_at timestamptz,delivery_id text);
    create table inbox_reply_audits(id serial primary key, created_at timestamptz, thread_key text, channel text, customer_text text,
      user_id text,origin text,sent_text text,business text,has_attachment boolean,order_action text,touched_fields text[],amendments jsonb);
    create table whatsapp_messages(id text primary key,phone_number_id text,wa_id text,direction text,status text);
    create table inbox_ai_agent_runs(started_at timestamptz,finished_at timestamptz,error text);`)
},30000)
beforeEach(async()=>{
  await pg.exec('truncate inbox_ai_agent_actions,inbox_reply_audits,whatsapp_messages,inbox_ai_agent_runs restart identity')
  query.mockReset().mockImplementation((sql,args)=>pg.query(sql,args))
  end.mockClear()
  io.connect.mockReset().mockResolvedValue(db)
  io.desk.mockReset().mockResolvedValue({
    applicants:[{channel:'messenger',name:'private-person',replyState:'review',aiReview:'delivery',messages:[{text:'private-message'}]}],
    slots:[],settings:{location:'private-office',rate:75,invite:true},background:{enabled:true},
  })
})
afterAll(()=>pg.close())

it('requires an approved admin before reading any business data',async()=>{
  for(const actor of ['pending','other','missing']) {
    await expect(loadSnapshot(actor)).rejects.toMatchObject({status:403})
  }
  await expect(loadSnapshot('store')).resolves.toBeNull()
  expect(io.desk).not.toHaveBeenCalled()
  expect(query.mock.calls.map(([sql])=>sql).join(' ')).not.toMatch(/inbox_|whatsapp_messages|recruitment\./)
  expect(end).toHaveBeenCalledTimes(4)
})

it('loads all four staff scopes with aggregates only in one read-only snapshot',async()=>{
  await pg.exec("insert into inbox_ai_agent_actions(decision,reason) values ('held','unpriced')")
  const snapshot=await loadSnapshot('owner')
  expect(snapshot).toMatchObject({sales:{held:1},jobs:{review:1,counts:{delivery:1}},scanErrors:0,salesScan:null})
  expect(snapshot?.evidence?.map(e=>e.scope)).toEqual(['MBM · Messenger','MBM · WhatsApp','DBM · Messenger','DBM · WhatsApp'])
  expect(JSON.stringify(snapshot)).not.toMatch(/private-|@example|office:contact/)
  expect(query.mock.calls[0][0]).toMatch(/begin isolation level repeatable read read only/i)
  expect(query.mock.calls.at(-1)?.[0]).toBe('commit')
  expect(query.mock.calls.every(([sql])=>/^\s*(?:begin|set local|select|with|savepoint|commit)\b/i.test(sql))).toBe(true)
  expect(io.connect).toHaveBeenCalledOnce()
  expect(io.desk).toHaveBeenCalledWith(db,expect.objectContaining({role:'admin',id:'owner'}))
  expect(end).toHaveBeenCalledOnce()
})

it('rolls back an optional evidence failure, discards partial matches and preserves the main figures',async()=>{
  let evidence=0
  query.mockImplementation((sql,args)=>{
    if (sql.includes('r.thread_key as thread') && ++evidence===3) return pg.query('select 1/0')
    return pg.query(sql,args)
  })
  await pg.exec("insert into inbox_ai_agent_actions(decision) values ('sent')")
  expect(await loadSnapshot('owner')).toMatchObject({sales:{sent:1},jobs:{review:1},evidence:null})
  expect(evidence).toBe(3)
  expect(query.mock.calls.slice(-2).map(([sql])=>sql)).toEqual(['rollback to savepoint staff_check','commit'])
  expect(end).toHaveBeenCalledOnce()
})

it('never reports zero figures on failure to read a required source',async()=>{
  io.desk.mockRejectedValueOnce(new Error('Desk unavailable'))
  await expect(loadSnapshot('owner')).rejects.toThrow('Desk unavailable')
  expect(query.mock.calls.at(-1)?.[0]).toBe('rollback')
  expect(end).toHaveBeenCalledOnce()
})

it('counts only exact product questions sent to private channels within the last 24 hours',async()=>{
  await pg.query(`insert into inbox_ai_agent_actions(channel,decision,created_at,reply_text,followup) values
    ('messenger','sent',now()-interval '23 hours',$1,'{"customerRepliedAt":"later","agentSteppedInAt":"later"}'),
    ('whatsapp','sent',now()-interval '5 minutes',$1,'{"customerRepliedAt":null}'),
    ('whatsapp','sent',now()-interval '2 minutes',$1||' More','{"customerRepliedAt":"later"}'),
    ('messenger','held',now()-interval '1 minute',$1,'{"customerRepliedAt":"later"}'),
    ('comment','sent',now()-interval '2 minutes',$1,'{"customerRepliedAt":"later"}'),
    ('whatsapp','sent',now()-interval '25 hours',$1,null),
    ('whatsapp','sent',now()+interval '2 minutes',$1,null),
    ('whatsapp','failed',now()-interval '2 minutes',$1,null)`,[QUESTION])
  expect((await outcomes(db)).outcomes).toEqual({questions:2,returned:1,stepped_in:1,wa_sent:2,receipts:0,failed:0})
})

it('joins delivery evidence only on the correct business number, contact, direction and send ID',async()=>{
  await pg.exec(`
    insert into whatsapp_messages values
      ('a','office','contact','out','delivered'),('b','office','contact','out','read'),
      ('c','office','contact','out','failed'),('d','office','contact','out','sent'),
      ('e','different','contact','out','delivered'),('f','office','different','out','failed'),
      ('g','office','contact','in','read');
    insert into inbox_ai_agent_actions(provider_message_id)
      values('a'),('b'),('c'),('d'),('e'),('f'),('g'),('missing'),(null);
    insert into inbox_ai_agent_actions(provider_message_id,channel) values('b','messenger');`)
  expect((await outcomes(db)).outcomes).toMatchObject({wa_sent:9,receipts:2,failed:1})
})

it('uses the last successful completed scan and only recent run errors',async()=>{
  const at=new Date(Date.now()-15*60_000).toISOString()
  await pg.query(`insert into inbox_ai_agent_runs values
    (now()-interval '16 minutes',$1,null),
    (now()-interval '3 minutes',null,null),
    (now()-interval '5 minutes',now()-interval '4 minutes','private-error'),
    (now()-interval '2 hours',now()-interval '110 minutes','earlier error'),
    (now()+interval '3 minutes',null,'future')`,[at])
  expect(await outcomes(db)).toMatchObject({scanErrors:1,salesScan:at})
})
