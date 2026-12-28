import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { Client } from 'pg'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import { salesSummary } from './sales'
import { ledgerOnly, salesCases, type SalesCase } from './sales-cases'

vi.mock('server-only', () => ({}))
const pg = new PGlite()
const query = vi.fn((sql: string, args?: unknown[]) => pg.query(sql, args))
const db = { query } as unknown as Client
const { pageId, phoneNumberId } = AI_AGENT_BUSINESSES.find(b => b.code === 'MBM')!
const contact='23050000000'
const ago = (mins: number) => new Date((Math.floor(Date.now()/1000) - mins * 60) * 1000)
const fixtureText = 'Private fixture message'
const missing = 'No exact active-ad product could be identified for this enquiry.'
beforeAll(async () => {
  await pg.exec(`
    create table profiles(id int primary key,email text);
    create table inbox_ai_agent_actions(id bigserial primary key,created_at timestamptz default now()-interval '30 minutes',
      decided_at timestamptz,channel text default 'whatsapp',business text default 'MBM',thread_key text default 'thread',
      inbound_message_id text, inbound_at timestamptz, customer_text text,decision text default 'held',
      reason text default 'sales_offer_unverified',reason_detail text,flagged_at timestamptz,provider_message_id text,
      delivery_id text,audit_id bigint,retry_requested_at timestamptz,retry_requested_by text,"order" jsonb,assist jsonb);
    create table inbox_reply_audits(id serial primary key,channel text,thread_key text,created_at timestamptz,
      customer_text text,user_id int,origin text);
    create table messenger_messages(mid text primary key,page_id text,psid text,direction text,created_at timestamptz,
      body text, raw jsonb,attachments jsonb,is_echo boolean default false,app_id text);
    create table messenger_conversations(page_id text,psid text,last_message_at timestamptz,last_from_customer boolean,done_at timestamptz,primary key(page_id,psid));
    create table whatsapp_messages(id text primary key,phone_number_id text,wa_id text,direction text,created_at timestamptz,
      body text, raw jsonb,type text default 'text',media_id text,error text,status text);
    create table whatsapp_conversations(phone_number_id text,wa_id text,last_message_at timestamptz,last_inbound_at timestamptz,primary key(phone_number_id,wa_id));
    create table whatsapp_inbox_numbers(phone_number_id text primary key,can_read boolean,can_send boolean);
    create index on inbox_ai_agent_actions(thread_key,created_at desc);
    create index on inbox_reply_audits(thread_key,created_at desc);
    create index on messenger_messages(page_id,psid,created_at desc);
    create index on whatsapp_messages(phone_number_id,wa_id,created_at desc);
    create table inbox_ai_agent_thread_controls(thread_key text,paused boolean);
    create table inbox_ai_agent_presence(thread_key text,seen_at timestamptz);
    create table inbox_thread_stars(thread_key text);
    create table inbox_thread_marks(thread_key text,marked_at timestamptz);
    create schema recruitment;
    create table recruitment.turns(channel text,inbound_id text);
    create table recruitment.applicants(channel text,business text,contact text);`)
}, 30000)
beforeEach(async () => {
  query.mockClear()
  await pg.exec(`truncate inbox_ai_agent_actions, inbox_reply_audits, messenger_messages,messenger_conversations,
    whatsapp_messages,whatsapp_conversations,whatsapp_inbox_numbers,inbox_ai_agent_thread_controls,
    inbox_ai_agent_presence,inbox_thread_stars,inbox_thread_marks,recruitment.turns,recruitment.applicants restart identity`)
  await pg.query('insert into whatsapp_inbox_numbers values ($1,true,true)',[phoneNumberId])
})
afterAll(() => pg.close())

async function event(channel: SalesCase['channel'], id: string, minutes: number, action = true, out = false, text = fixtureText) {
  const owner = channel === 'messenger' ? pageId : phoneNumberId
  const stamp = ago(minutes)
  const direction = out ? 'out' : 'in'
  if (channel === 'messenger') {
    const raw = out ? null : { sender:{id:contact}, recipient:{id:owner}, message:{mid:id,text} }
    await pg.query('insert into messenger_messages(mid,page_id,psid,direction,created_at,body,raw) values($1,$2,$3,$4,$5,$6,$7)',
      [id,owner,contact,direction,stamp,text,raw])
    await pg.query(`insert into messenger_conversations values($1,$2,$3,$4,null)
      on conflict(page_id,psid) do update set last_message_at=$3,last_from_customer=$4`,[owner,contact,stamp,!out])
  } else {
    const raw = out ? {localSend:true,_inbox:{contentSource:'send'}} : {id,from:contact,type:'text',text:{body:text},_inbox:{contentSource:'webhook'}}
    await pg.query('insert into whatsapp_messages(id,phone_number_id,wa_id,direction,created_at,body,raw,status) values($1,$2,$3,$4,$5,$6,$7,$8)',
      [id,owner,contact,direction,stamp,text,raw,out?'delivered':null])
    await pg.query(`insert into whatsapp_conversations values($1,$2,$3,$4)
      on conflict(phone_number_id,wa_id) do update set last_message_at=$3,last_inbound_at=coalesce($4,whatsapp_conversations.last_inbound_at)`,
    [owner,contact,stamp,out?null:stamp])
  }
  if (action) await pg.query(`insert into inbox_ai_agent_actions(channel,thread_key,inbound_message_id,inbound_at,customer_text,reason_detail,created_at)
    values($1,$2,$3,$4,$5,$6,$7)`,[channel,[channel,owner,contact].join(':'),id,stamp,text,missing,new Date(+stamp+2000)])
}

it('matches the private hold denominator exactly without losing unknown reasons or missing original records', async () => {
  await event('messenger','private-mid',25)
  await event('whatsapp','private-wa',30)
  await pg.exec(`insert into inbox_ai_agent_actions(reason,reason_detail) values
    ('agent_has_it','Recruitment enquiry. Separate.'),('agent_has_it',null),(null,null),
    ('private reason','private text'),('agent_has_it','Recruitment enquiry');
    insert into inbox_ai_agent_actions(channel) values('comment');
    insert into inbox_ai_agent_actions(decision) values('failed'),('watched'),('sent'),('pending');
    insert into inbox_ai_agent_actions(created_at) values(now()-interval '25 hours'),(now()+interval '1 hour');
    begin read only`)
  try {
    const rows = await salesCases(db)
    expect(query).toHaveBeenCalledOnce()
    const summary = await salesSummary(db)
    expect(rows).toHaveLength(summary.held)
    expect(rows).toHaveLength(6)
    for (const { reason, held } of summary.reasons) expect(rows.filter(row => row.reason === reason)).toHaveLength(held)
    expect(rows.filter(row => row.state==='waiting')).toHaveLength(2)
    expect(rows.filter(row => row.state==='unverified')).toHaveLength(4)
    for (const row of rows) {
      expect(row.id).toMatch(/^\d+$/)
      expect(row.thread).toMatch(/^[0-9a-f]{64}$/)
      expect(row.at).toBe(new Date(row.at).toISOString())
    }
    expect(JSON.stringify(rows)).not.toMatch(/private (text|reason|fixture)|private-mid|private-wa|23050000000|Recruitment enquiry/i)
    expect(JSON.stringify(rows)).not.toContain(missing)
  } finally { await pg.exec('rollback') }
})

it.each(['messenger','whatsapp'] as const)('keeps all %s actions while only the latest verified turn can be waiting',async channel=>{
  await event(channel,'older',100)
  await event(channel,'newer',80)
  const rows=await salesCases(db)
  expect(rows.map(row=>row.state)).toEqual(['waiting','newer'])
  expect(rows[0].thread).toBe(rows[1].thread)
  await event(channel,'out',20,false,true)
  expect((await salesCases(db)).map(row=>row.state)).toEqual(['later_reply','later_reply'])
})

it('freezes the historical window while still checking replies that arrived after it opened',async()=>{
  await event('whatsapp','request',75)
  await event('whatsapp','out',20,false,true)
  await event('messenger','another',15)
  expect(await salesCases(db,ago(60))).toMatchObject([{id:'1',state:'later_reply'}])
  expect(await salesCases(db,ago(80))).toEqual([])
  await event('messenger','prior',1460)
  expect(await salesCases(db,ago(60))).toMatchObject([{id:'1',state:'later_reply'},{id:'3',state:'newer'}])
})

it('uses the native reply window, never the newer action time', async () => {
  await event('whatsapp','expired',1460)
  await pg.exec("update inbox_ai_agent_actions set created_at=now()-interval '10 minutes'")
  expect(await salesCases(db)).toMatchObject([{state:'closed'}])
})

it.each([
  ["update inbox_ai_agent_actions set inbound_at=inbound_at-interval '1 second'",'unverified'],
  ["update inbox_ai_agent_actions set customer_text='another text'",'unverified'],
  ["update inbox_ai_agent_actions set business='DBM'",'unverified'],
  ["update inbox_ai_agent_actions set business='Private account'",'unverified'],
  ["update inbox_ai_agent_actions set inbound_message_id='different'",'unverified'],
  ["update inbox_ai_agent_actions set reason=null",'protected'],
  ["update inbox_ai_agent_actions set reason='open_order_change'",'protected'],
  ["update inbox_ai_agent_actions set reason='complaint_or_after_sales'",'protected'],
  ["update inbox_ai_agent_actions set flagged_at=now()",'protected'],
  ["update inbox_ai_agent_actions set delivery_id='existing'",'protected'],
  ["update inbox_ai_agent_actions set retry_requested_at=now()",'uncertain'],
  ["update inbox_ai_agent_actions set retry_requested_by='actor'",'uncertain'],
  ["update inbox_ai_agent_actions set reason='send_unavailable',reason_detail='Recovery started. Verify the conversation and orders before retrying if this does not finish.'",'uncertain'],
  ["update inbox_ai_agent_actions set provider_message_id='possible-send'",'uncertain'],
  ["update whatsapp_messages set raw=jsonb_set(raw,'{from}','\"other\"')",'unverified'],
  ["update whatsapp_messages set raw=jsonb_set(raw,'{_inbox,receiptOnly}','true')",'unverified'],
  ["update whatsapp_messages set type='image',media_id='file'",'unverified'],
  ["update whatsapp_conversations set last_message_at=now()",'unverified'],
  ["update whatsapp_inbox_numbers set can_send=false",'protected'],
  ["insert into inbox_thread_marks select thread_key,now() from inbox_ai_agent_actions",'protected'],
  ["insert into inbox_thread_marks select thread_key,now()-interval '2 days' from inbox_ai_agent_actions",'waiting'],
  ["insert into inbox_thread_stars select thread_key from inbox_ai_agent_actions",'protected'],
  ["insert into inbox_ai_agent_presence select thread_key,now() from inbox_ai_agent_actions",'protected'],
  ["insert into inbox_ai_agent_presence select thread_key,now()-interval '5 minutes' from inbox_ai_agent_actions",'waiting'],
  ["insert into inbox_ai_agent_thread_controls select thread_key,true from inbox_ai_agent_actions",'protected'],
  ["insert into recruitment.applicants select 'whatsapp','MBM',wa_id from whatsapp_messages",'protected'],
  ["insert into recruitment.turns select channel,inbound_message_id from inbox_ai_agent_actions",'protected'],
  ["insert into inbox_reply_audits(channel,thread_key,created_at) select channel,thread_key,now() from inbox_ai_agent_actions",'uncertain'],
  ["insert into inbox_ai_agent_actions(thread_key,decision,created_at) select thread_key,'pending',now() from inbox_ai_agent_actions",'uncertain'],
] as const)('checks %s before counting an unanswered conversation',async (sql,state)=>{
  await event('whatsapp','in',60)
  await pg.exec(sql)
  const rows=await salesCases(db)
  expect(rows).toMatchObject([{state}])
  expect(JSON.stringify(rows)).not.toContain('Private')
})

it.each([
  ['alter table inbox_ai_agent_actions drop column retry_requested_at,drop column retry_requested_by','uncertain'],
  ['alter table whatsapp_messages drop column error','unverified'],
  ['alter table whatsapp_messages drop column media_id','unverified'],
] as const)('keeps a hold visible when a legacy schema lacks evidence after %s',async (alter,state)=>{
  await event('whatsapp','request',45)
  await pg.exec('begin')
  try {
    await pg.exec(alter)
    expect(await salesCases(db)).toMatchObject([{state}])
  } finally { await pg.exec('rollback') }
})

it('compares action and native timestamps at saved ISO precision and keeps collisions ambiguous',async()=>{
  await event('whatsapp','request',45)
  await pg.exec(`update whatsapp_messages set created_at=created_at+interval '500 microseconds';
    update whatsapp_conversations set last_message_at=last_message_at+interval '500 microseconds'`)
  expect(await salesCases(db)).toMatchObject([{state:'waiting'}])
  await event('whatsapp','another',45,false)
  await pg.exec(`update whatsapp_messages set created_at=(select inbound_at from inbox_ai_agent_actions)
    +interval '800 microseconds' where id='another'`)
  expect(await salesCases(db)).toMatchObject([{state:'unverified'}])
})

it.each(['edit','revoke'] as const)('recognises a later WhatsApp %s for the selected turn',async kind=>{
  await event('whatsapp','target',35)
  await event('whatsapp','change',20,false)
  await pg.query("update whatsapp_messages set type=$1,raw=$2 where id='change'",[kind,{[kind]:{original_message_id:'target'}}])
  expect(await salesCases(db)).toMatchObject([{state:'unverified',detail:expect.stringContaining('edited')}])
})

it.each([
  ["update whatsapp_messages set status='failed' where direction='out'"],
  ["update whatsapp_messages set type='external',body=null where direction='out'"],
  ["update whatsapp_messages set raw=jsonb_set(raw,'{_inbox,receiptOnly}','true') where direction='out'"],
  ["update whatsapp_messages set raw=raw||'{\"to\":\"someone else\"}' where direction='out'"],
  ["update whatsapp_messages set id='local-test' where direction='out'"],
  ["update whatsapp_messages set created_at=(select inbound_at from inbox_ai_agent_actions) where direction='out'"],
])('does not count a doubtful WhatsApp outbound as an answer after %s',async sql=>{
  await event('whatsapp','in',60)
  await event('whatsapp','out',20,false,true)
  await pg.exec(sql)
  expect(await salesCases(db)).toMatchObject([{state:'uncertain'}])
})

it('preserves unanswered Messenger holds across edits, done marks and native timestamp ties', async () => {
  await event('messenger','first',60)
  await pg.exec("update messenger_conversations set done_at=now()")
  expect(await salesCases(db)).toMatchObject([{state:'protected'}])
  await pg.exec("update messenger_conversations set done_at=null")
  await event('messenger','second',60,false)
  await pg.exec("update messenger_messages set created_at=(select inbound_at from inbox_ai_agent_actions)")
  expect(await salesCases(db)).toMatchObject([{state:'unverified'}])
  await pg.exec("update messenger_messages set raw=jsonb_set(raw,'{message,is_deleted}','true') where mid='first'")
  expect(await salesCases(db)).toMatchObject([{state:'unverified',detail:expect.stringContaining('removed')}])
})

it('ignores an exact Graph notice but recognises an actual page send',async()=>{
  await event('messenger','in',60)
  await event('messenger','graph',30,false,true)
  await pg.exec(`update messenger_messages set raw='{"_akmez_history":{"source":"meta_graph"}}',
    body='Lead information detected and captured.' where mid='graph'`)
  expect(await salesCases(db)).toMatchObject([{state:'unverified'}])
  await event('messenger','local:example',15,false,true)
  expect(await salesCases(db)).toMatchObject([{state:'uncertain'}])
  await event('messenger','real',10,false,true)
  expect(await salesCases(db)).toMatchObject([{state:'later_reply'}])
})

it('retains the same denominator when only the ledger is available',async()=>{
  await event('messenger','one',60)
  await pg.exec(`insert into inbox_ai_agent_actions(channel,reason,reason_detail) values
    ('messenger','agent_has_it','Recruitment enquiry. Routed'),('comment','unpriced',null),
    ('whatsapp','unpriced',null)`)
  const fallback=await ledgerOnly(db)
  expect(fallback.length).toBe(2)
  expect(fallback.length).toBe((await salesSummary(db)).held)
  expect(fallback.every(r=>r.state==='unverified')).toBe(true)
  expect(JSON.stringify(fallback)).not.toContain(contact)
})

const jobRequest='No im asking for the work application'
const decline='I will not go ahead with the order\nThanks anyways'
it.each([
  ['messenger',jobRequest,'job'],
  ['whatsapp',decline,'declined'],
  ['messenger','I won’t proceed with my order.','declined'],
  ['whatsapp','Please cancel my order','declined'],
  ['messenger','Je veux annuler ma commande','declined'],
  ['messenger','No thanks','declined'],
  ['whatsapp','STOP','stop'],
  ['messenger','Please don’t contact me again.','stop'],
  ['whatsapp','Please stop messaging me','stop'],
  ['messenger','I want to apply as a rider and buy a fan','mixed'],
  ['whatsapp','I am asking for the work application and where is my parcel?','mixed'],
  ['messenger','My product is broken','support'],
  ['whatsapp','Where is my order?','support'],
  ['messenger','The rider did not deliver','support'],
] as const)('protects a verified latest %s turn from misleading sale advice for %s',async(channel,body,signal)=>{
  await event(channel,'in',30,true,false,body)
  if (body===decline) await pg.exec("update inbox_ai_agent_actions set reason='locality_unmatched'")
  const rows=await salesCases(db)
  expect(rows).toMatchObject([{state:'protected',signal}])
  expect(rows[0].detail).not.toMatch(/latest verified inbound/i)
  expect(Object.keys(rows[0]).sort()).toEqual(['id','reason','channel','business','at','state','detail','thread','signal',
    ...(body===decline?[]:['issue'])].sort())
  expect(JSON.stringify(rows)).not.toContain(body.split('\n')[0])
  expect(await ledgerOnly(db)).toMatchObject([{state:'unverified'}])
  expect(rows.length).toBe((await salesSummary(db)).held)
})

it.each([
  'Do not cancel my order', 'I will go ahead with the order', 'I will not be at work tomorrow',
  'I am interested', 'I need a rider', 'Apply now', 'Apply now for a discount',
  'How do I apply this glue?', 'I want two fans', 'Batterie Cassée', 'Can you stop at my office?',
  'Do you have a warranty?', 'No thanks, can I have the blue one?',
])('does not infer a refusal, opt-out or separate application from %s',async(body)=>{
  await event('whatsapp','in',30,true,false,body)
  const [row]=await salesCases(db)
  expect(row.state).toBe('waiting')
  expect(row).not.toHaveProperty('signal')
  expect(JSON.stringify(row)).not.toContain(body)
})

it.each([
  ["update inbox_ai_agent_actions set customer_text='changed'",'unverified'],
  ["update inbox_ai_agent_actions set retry_requested_at=now()",'uncertain'],
  ["update whatsapp_messages set raw=jsonb_set(raw,'{is_edited}','true')",'unverified'],
  ["insert into inbox_thread_stars select thread_key from inbox_ai_agent_actions",'protected'],
  ["insert into recruitment.turns select channel,inbound_message_id from inbox_ai_agent_actions",'protected'],
  ["update inbox_ai_agent_actions set delivery_id='existing'",'protected'],
] as const)('does not override a stronger protection with wording after %s',async(sql,state)=>{
  await event('whatsapp','in',30,true,false,jobRequest)
  await pg.exec(sql)
  const [row]=await salesCases(db)
  expect(row.state).toBe(state)
  expect(row).not.toHaveProperty('signal')
  expect(JSON.stringify(row)).not.toContain(jobRequest)
})

it('defers to later channel activity and never propagates an earlier refusal to a fresh request',async()=>{
  await event('messenger','first',45,true,false,decline)
  await event('messenger','later',30,true,false,'I want a fan')
  const rows=await salesCases(db)
  expect(rows.map(row=>row.state)).toEqual(['waiting','newer'])
  expect(rows.every(row=>!row.signal)).toBe(true)
  await event('messenger','out',10,false,true)
  expect((await salesCases(db)).every(row=>row.state==='later_reply' && !row.signal)).toBe(true)
})

it('returns a fixed issue only for exact known offer details',async()=>{
  const data=[
    [missing,'missing_product'], ['The clicked ad is not verified as on for this product today.','ad_link'],
    ['The exact product is no longer verifiable in the catalogue.','catalogue'],
    ['The catalogue price changed or does not match the draft.','price'],
    ['The requested quantity needs review.','quantity'],
    ['A new item or quantity increase needs a verified sales offer.','order_conflict'],
    ['The draft refers to a different product from the customer’s enquiry.','product_conflict'],
    [missing+' Private example',undefined],['__proto__',undefined],
  ] as const
  for (const [detail] of data) await pg.query('insert into inbox_ai_agent_actions(reason_detail) values($1)',[detail])
  await pg.query("insert into inbox_ai_agent_actions(reason,reason_detail) values('unpriced',$1)",[missing])
  const rows=await salesCases(db)
  expect(rows.reverse().map(row=>row.issue)).toEqual([...data.map(([,code])=>code),undefined])
  expect(JSON.stringify(rows)).not.toContain('Private')
})

it('does not truncate a busy day or issue a request per thread',async()=>{
  await pg.query(`insert into messenger_messages(mid,page_id,psid,direction,created_at,body,raw)
    select 'message-'||i,$1::text,i::text,'in',$2,$3::text,
      jsonb_build_object('sender',jsonb_build_object('id',i::text),'recipient',jsonb_build_object('id',$1::text),
        'message',jsonb_build_object('mid','message-'||i,'text',$3::text))
    from generate_series(10001,12100) as i`,[pageId,ago(40),fixtureText])
  await pg.exec(`insert into inbox_ai_agent_actions(channel,thread_key,inbound_message_id,inbound_at,customer_text)
      select 'messenger','messenger:'||page_id||':'||psid,mid,created_at,body from messenger_messages;
    insert into messenger_conversations select page_id,psid,created_at,true from messenger_messages;
    analyze inbox_ai_agent_actions; analyze messenger_messages; analyze messenger_conversations;`)
  const rows=await salesCases(db)
  expect(query).toHaveBeenCalledOnce()
  expect(rows).toHaveLength(2100)
  expect(new Set(rows.map(r=>r.thread)).size).toBe(2100)
  expect(rows.every(r=>r.state==='waiting')).toBe(true)
})
