import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'
import { salesSummary } from './sales'

vi.mock('server-only',()=>({}))

const pg=new PGlite()
const query=vi.fn((text:string,args?:unknown[])=>pg.query(text,args))
const db={query} as unknown as Client
beforeAll(async()=>{
  await pg.exec(`
    create table profiles(id int primary key,email text);
    create table inbox_ai_agent_actions(id serial primary key,created_at timestamptz default now()-interval '1 hour',
      decided_at timestamptz,channel text default 'whatsapp',thread_key text default 'thread-A',
      customer_text text default 'Private example',decision text default 'held',reason text default 'unpriced',reason_detail text);
    create table inbox_reply_audits(id serial primary key,created_at timestamptz default now()-interval '50 minutes',
      channel text default 'whatsapp',thread_key text default 'thread-A',customer_text text default 'Private example',
      user_id int default 1,origin text default 'manual');
  `)
  await pg.query("insert into profiles values(1,'human@example.test'),(2,$1),(3,null)",[AI_AGENT_EMAIL.toUpperCase()])
},30000)
beforeEach(async()=>{
  query.mockClear()
  await pg.exec('truncate inbox_ai_agent_actions,inbox_reply_audits restart identity')
})
afterAll(()=>pg.close())

it('returns only aggregates over private actions in a single read-only query',async()=>{
  await pg.exec(`insert into inbox_ai_agent_actions(decision,reason,reason_detail) values
    ('held','agent_has_it','Recruitment enquiry. Review separately.'),
    ('held','agent_has_it','An agent took this lead over.'),
    ('held','unpriced',null),('held','unpriced',null),('held','Private reason',null),
    ('sent',null,null),('watched',null,null),('failed','agent_has_it','Recruitment enquiry.'),('pending',null,null);
    insert into inbox_ai_agent_actions(channel) values ('comment'),('messenger');
    insert into inbox_ai_agent_actions(created_at) values (now()-interval '25 hours'),(now()+interval '1 hour');
    begin read only;`)
  try {
    const summary=await salesSummary(db)
    expect(query).toHaveBeenCalledTimes(1)
    expect(summary).toMatchObject({held:5,routed:1,pending:1,watched:1,sent:1,failed:1,matched:0})
    expect(summary.reasons.map(r=>[r.reason,r.held])).toEqual([['unpriced',3],['agent_has_it',1],['other',1]])
    expect(JSON.stringify(summary)).not.toMatch(/Private|thread-A|example\.test/)
  } finally {await pg.exec('rollback')}
})

it('uses the first eligible human audit once and ties repeated wording to its closest decision',async()=>{
  await pg.exec(`
    insert into inbox_ai_agent_actions(reason,customer_text,decided_at) values
      ('unpriced','Private example',now()-interval '55 minutes'),
      ('locality_unmatched','Private example',now()-interval '53 minutes'),
      ('locality_unmatched','Other',now()-interval '54 minutes'),
      ('locality_unmatched','Manual',now()-interval '54 minutes');
    insert into inbox_reply_audits(user_id,origin,customer_text,created_at) values
      (2,'ai','Private example',now()-interval '52 minutes'),
      (1,'ai_edited','Private example',now()-interval '51 minutes'),
      (1,'ai_replaced','Private example',now()-interval '50 minutes'),
      (1,'ai_replaced','Other',now()-interval '25 minutes'),
      (1,'manual','Manual',now()-interval '30 minutes');`)
  const result=await salesSummary(db)
  expect(result).toMatchObject({held:4,matched:3,edited:1,replaced:1})
  expect(result.reasons).toMatchObject([
    {reason:'locality_unmatched',held:3,matched:3,edited:1,replaced:1},
    {reason:'unpriced',held:1,matched:0,edited:0,replaced:0},
  ])
})

it('skips early, late, automated, mismatched, unknown and order-link audits',async()=>{
  await pg.exec(`
    insert into inbox_ai_agent_actions(decided_at) values(now()-interval '55 minutes');
    insert into inbox_reply_audits(user_id) values(2),(3),(4);
    insert into inbox_reply_audits(origin) values('order_link');
    insert into inbox_reply_audits(customer_text) values('Different'),(null);
    insert into inbox_reply_audits(channel) values('messenger'),('comment');
    insert into inbox_reply_audits(thread_key) values('thread-B');
    insert into inbox_reply_audits(created_at) values
      (now()-interval '57 minutes'),(now()-interval '24 minutes'),(now()+interval '1 hour');`)
  expect(await salesSummary(db)).toMatchObject({held:1,matched:0,edited:0,replaced:0})
})

it('leaves a quiet day empty',async()=>{
  expect(await salesSummary(db)).toEqual({held:0,matched:0,edited:0,replaced:0,sent:0,
    failed:0,pending:0,watched:0,routed:0,reasons:[]})
})
