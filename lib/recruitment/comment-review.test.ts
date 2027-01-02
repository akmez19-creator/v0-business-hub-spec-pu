import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AI_AGENT_BUSINESSES, AI_AGENT_EMAIL, defaultConfig } from '@/lib/inbox-ai-agent/contract'
import { classifyRecruitment } from './routing'
import { reviewJobComments } from './comment-review'

const io = vi.hoisted(() => ({
  connect: vi.fn(), send: vi.fn(), get: vi.fn(), post: vi.fn(), page: vi.fn(), paused: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: io.connect }))
vi.mock('@/lib/facebook/graph', () => ({ fbGet: io.get, fbWrite: io.post }))
vi.mock('@/lib/facebook/messages', () => ({ getInboxPage: io.page, sendPrivateReply: io.send }))
vi.mock('@/lib/facebook/rate-pause', () => ({ metaPausedUntil: io.paused }))

const pg = new PGlite()
const page = AI_AGENT_BUSINESSES[0].pageId
const identity = '11111111-1111-4111-a111-111111111111'
const id = '200001_300001'
const from = '400001'
const message = 'Interested for contractor'
const options = (): Parameters<typeof reviewJobComments>[0] => ({
  configs: { MBM: { ...defaultConfig('MBM'), mode: 'live' }, DBM: defaultConfig('DBM') },
  identity, businesses: ['MBM'], limit: 2, deadline: Date.now() + 30000, remaining: new Map([['MBM', 2]]),
})
const run = () => reviewJobComments(options())
const native = { id, message, created_time: '', from: { id: from }, comment_count: 0, can_reply_privately: true, is_hidden: false }
beforeAll(async () => {
  await pg.exec('create role anon; create role authenticated;')
  for (const name of ['20261225_recruitment', '20261011_inbox_ai_agent', '20261007_inbox_reply_audits']) {
    await pg.exec(readFileSync('scripts/sql/' + name + '.sql','utf8'))
  }
  await pg.exec(`
    alter table inbox_ai_agent_actions add column retry_requested_at timestamptz, add column retry_requested_by uuid;
    create table profiles(id uuid,approved boolean,email text,role text);
    create table page_comments(comment_id text primary key,post_id text,author_id text,page_id text,message text,created_time timestamptz,
      ad_id text, product text, product_id text, platform text default 'facebook', parent_id text, is_deleted boolean default false,
      is_hidden boolean default false, from_page boolean default false, replied_at timestamptz, updated_at timestamptz default now(),raw jsonb);
    create table page_post_ads(post_id text,ad_id text,product_id text,product text);
    create table messenger_messages(page_id text,psid text,mid text primary key,created_at timestamptz,
      direction text,body text,is_echo boolean default false,app_id text,raw jsonb,attachments jsonb);
    create table agent_activity_events(user_id uuid,kind text,thread_key text,channel text,created_at timestamptz default now());
    create table inbox_thread_marks(thread_key text);
    create table inbox_thread_stars(thread_key text);
  `)
  await pg.query("insert into profiles values($1,true,$2,'marketing_agent')", [identity, AI_AGENT_EMAIL])
})
beforeEach(async () => {
  vi.stubEnv('VERCEL_ENV','production')
  vi.resetAllMocks()
  io.connect.mockResolvedValue({ query: (s: string, a?: unknown[]) => pg.query(s, a), end: async () => {} })
  io.page.mockResolvedValue({ id: page, access_token: 'example' })
  io.get.mockResolvedValue(native)
  io.post.mockResolvedValue({ id: 'note' })
  io.send.mockResolvedValue({ ok: true, messageId: 'private' })
  await pg.exec(`
    truncate page_comments,page_post_ads,messenger_messages,agent_activity_events,inbox_ai_agent_actions,inbox_reply_audits,
      inbox_thread_stars,inbox_thread_marks,inbox_ai_agent_thread_controls,inbox_ai_agent_presence,recruitment.applicants,recruitment.turns;
    update recruitment.control set settings=settings||'{"adIds":["200001"],"mode":"automatic","intake":"open"}'::jsonb,
      mode_since=now()-interval '2 hours';
    update inbox_ai_agent_config set mode='live',killed_at=null,channels='{"comment":true}',max_per_hour=60;
  `)
  native.created_time = new Date(Date.now()-150000).toISOString()
  await pg.query('insert into page_comments(comment_id,post_id,author_id,page_id,message,created_time) values($1,$2,$3,$4,$5,$6)',
    [id,page+'_200001',from,page,message,native.created_time])
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => pg.close())

it('reserves once and confirms both messages for a registered contractor enquiry', async () => {
  const config = options()
  expect(await reviewJobComments(config)).toEqual([{ business:'MBM', status:'sent' }])
  expect(config.remaining.get('MBM')).toBe(2)
  expect(io.get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ cacheTtl:0, staleWhenLimited:false }))
  expect(io.send).toHaveBeenCalledWith(expect.objectContaining({ id:page }),id,expect.stringContaining('delivery work'))
  const note = io.post.mock.calls[0][1]
  expect(note.retries).toBe(0)
  expect(note.body.get('message')).toBe('Sent you a message! Please check your inbox.')
  expect(await run()).toEqual([])
  expect(io.send).toHaveBeenCalledTimes(1)
  expect(io.post).toHaveBeenCalledTimes(1)
  expect((await pg.query('select decision,provider_message_id,assist from inbox_ai_agent_actions')).rows)
    .toEqual([{decision:'sent',provider_message_id:'private',assist:{jobComment:true,publicNoteId:'note'}}])
  expect((await pg.query('select * from inbox_reply_audits')).rows).toHaveLength(1)
  expect((await pg.query('select * from recruitment.applicants')).rows).toEqual([])
})

it.each([
  "update page_comments set product_id='item'",
  "update page_comments set author_id=null",
  "update page_comments set platform='instagram'",
  "update page_comments set is_hidden=true",
  "update page_comments set replied_at=now()",
  "update recruitment.control set settings=settings||'{\"mode\":\"paused\"}'",
  "update recruitment.control set settings=settings||'{\"intake\":\"closed\"}'",
  "update recruitment.control set settings=settings||'{\"adIds\":[]}'",
  "update inbox_ai_agent_config set killed_at=now()",
  "insert into page_post_ads(post_id,product) select post_id,'Bath Mat' from page_comments",
  "update page_comments set ad_id='300003'",
  "update inbox_ai_agent_config set channels='{}'",
  "insert into inbox_ai_agent_presence select 'comment:'||comment_id,'"+identity+"',now() from page_comments",
  "insert into inbox_thread_marks select 'comment:'||comment_id from page_comments",
  "insert into inbox_ai_agent_thread_controls(thread_key) select 'comment:'||comment_id from page_comments",
  "update page_comments set message='New question'",
  "insert into page_comments(comment_id,parent_id) select 'reply',comment_id from page_comments",
])('rechecks protection during Graph read: %s',async sql => {
  io.get.mockImplementationOnce(async () => { await pg.exec(sql); return native })
  expect(await run()).toEqual([])
  expect(io.get).toHaveBeenCalledOnce()
  expect(io.send).not.toHaveBeenCalled()
})

it.each([{ from:null },{ can_reply_privately:false },{ comment_count:1 },{ attachment:{} },{ message:'Different' },{ is_hidden:true }])('requires fresh native proof %j',async delta=>{
  io.get.mockResolvedValueOnce({...native,...delta})
  expect(await run()).toEqual([])
  expect(io.send).not.toHaveBeenCalled()
})

it.each(['Are you hiring or selling??','Hi is part time avaible? Price?', 'I,m interessted in a car','STOP','Job and my order','Not interested','I want a job. Do not message me','Private job call 55551234','Price?'])('rejects ambiguous or sensitive comment %s',async text=>{
  await pg.query('update page_comments set message=$1',[text])
  expect(await run()).toEqual([])
  expect(io.get).not.toHaveBeenCalled()
})

it.each(['throw','missing','public','changed'])('never replays an uncertain %s send',async failure=>{
  if (failure==='throw') io.send.mockRejectedValueOnce(Error('lost response'))
  if (failure==='missing') io.send.mockResolvedValueOnce({ok:true,messageId:null})
  if (failure==='public') io.post.mockRejectedValueOnce(Error('lost response'))
  if (failure==='changed') io.get.mockResolvedValueOnce(native).mockResolvedValueOnce({...native,comment_count:1})
  expect(await run()).toEqual([{business:'MBM',status:'uncertain'}])
  expect(await run()).toEqual([])
  expect(io.send).toHaveBeenCalledOnce()
  expect(io.post).toHaveBeenCalledTimes(failure==='public'?1:0)
  expect((await pg.query('select decision,reason from inbox_ai_agent_actions')).rows).toEqual([{decision:'held',reason:'send_unavailable'}])
})

it('checks production, budget, Meta pause and local capacity before reading', async () => {
  const args = options()
  expect(await reviewJobComments({...args,remaining:new Map()})).toEqual([])
  expect(await reviewJobComments({...args,deadline:0})).toEqual([])
  io.paused.mockResolvedValueOnce(Date.now()+10000)
  expect(await run()).toEqual([])
  vi.stubEnv('VERCEL_ENV','preview')
  expect(await run()).toEqual([])
  expect(io.connect).not.toHaveBeenCalled()
})

it.each(['Apply now','Bonjour, détails svp','Mo anvi vinn livreur'])('gives a reply that reaches Recruitment directly for %s',async text=>{
  await pg.query('update page_comments set message=$1',[text])
  io.get.mockResolvedValue({...native,message:text})
  expect(await run()).toEqual([{business:'MBM',status:'sent'}])
  const phrase = io.send.mock.calls[0][2].match(/[“«]([^”»]+)[”»]/)?.[1]?.trim()
  expect(phrase).toBeTruthy()
  expect(classifyRecruitment({text:phrase,recentJob:false})).toBe('job')
})

it('accepts an exact registered ad link and rejects any reattribution',async()=>{
  await pg.exec(`
    update page_comments set ad_id='500001';
    insert into page_post_ads(post_id,ad_id) select post_id,'500002' from page_comments;
    update recruitment.control set settings=settings||'{"adIds":["500001"]}'::jsonb;
  `)
  expect(await run()).toEqual([])
  await pg.exec("update page_post_ads set ad_id='500001'")
  expect(await run()).toEqual([{business:'MBM',status:'sent'}])
})

it('checks both sales and recruitment limits under the reservation lock', async () => {
  await pg.exec(`
    update inbox_ai_agent_config set max_per_hour=1;
    insert into inbox_ai_agent_actions(business,channel,thread_key,inbound_message_id,reply_text)
      values('MBM','messenger','other','example','prior');
  `)
  expect(await run()).toEqual([])
  await pg.exec(`
    update inbox_ai_agent_config set max_per_hour=60;
    insert into inbox_ai_agent_actions(business,channel,thread_key,inbound_message_id,assist)
      select 'DBM','comment','other'||n,'prior','{"jobComment":true}'::jsonb from generate_series(1,240) n;
  `)
  expect(await run()).toEqual([])
  expect(io.send).not.toHaveBeenCalled()
})

const publicReview = {status:'protected',reason:'public',at:'2026-12-22T12:00:00Z'}
const shell = {customerName:'Example',contact1:'',contact2:'',productId:null,productName:'',region:'',qty:1,amount:0,
  salesType:'sale',notes:'',deliveryDate:'2026-12-23'}
const snapshot = {servedBy:'openai',intent:'other',readyToOrder:false,afterSales:false,specGap:false,
  missing:['product'],notice:null,error:null,code:null,unmatched:null,order:shell,heldReview:publicReview}
const detail = 'No exact active-ad product could be identified for this enquiry.'
const redirect = 'Recruitment enquiry. Review it separately from sales and check any customer request with Lead Desk.'
async function hold(reason = 'sales_offer_unverified', note = detail, assist: unknown = snapshot) {
  return (await pg.query<{id:string}>(`
    insert into inbox_ai_agent_actions(business,channel,thread_key,inbound_message_id,inbound_at,customer_text,decision,reason,
      reason_detail,reply_text,assist,created_at,decided_at)
    select 'MBM','comment','comment:'||comment_id,comment_id,created_time,btrim(message),'held',$1,$2,$3,$4,
      created_time+interval '2 seconds',created_time+interval '5 seconds' from page_comments returning id::text`,
    [reason,note,reason==='agent_has_it'?null:'Unsent sales draft',assist])).rows[0].id
}

it.each(['Hi.please inbox.Have my own car.thanks','Hi there..please inbox your conditions',
  'I’m interested. I have my own car. Thks','Interesting i have my own car','bonjou r jai ma noto',
  'Hi is part time avaible?', 'I,m interessted'])(
  'converts a confirmed non-send for %s exactly once, retaining the original audit',async text=>{
    await pg.query('update page_comments set message=$1',[text])
    io.get.mockResolvedValue({...native,message:text})
    const original = await hold()
    expect(await run()).toEqual([{business:'MBM',status:'sent'}])
    expect(await run()).toEqual([])
    expect(io.send).toHaveBeenCalledOnce()
    expect(io.send.mock.calls[0][2]).not.toContain('Unsent sales draft')
    expect(io.post).toHaveBeenCalledOnce()
    expect((await pg.query('select id::text,decision,assist from inbox_ai_agent_actions')).rows).toEqual([{
      id:original,decision:'sent',assist:{jobComment:true,publicNoteId:'note',
        originalHold:{decision:'held',reason:'sales_offer_unverified',detail,replyText:'Unsent sales draft',assist:snapshot,decidedAt:expect.any(String)}}
    }])
  })

it('checks the registered post-to-ad link when the comment lacks its own attribution',async()=>{
  await pg.exec(`insert into page_post_ads(post_id,ad_id) select post_id,'500001' from page_comments;
    update recruitment.control set settings=settings||'{"adIds":["500001"]}'::jsonb`)
  await hold('sales_offer_unverified','The customer named “Example”, but it does not identify one catalogue product.',
    {...snapshot,intent:'price_enquiry',order:null})
  expect(await run()).toEqual([{business:'MBM',status:'sent'}])
})

const versionedReview = { ...publicReview, version: 2 }

it('converts a version 2 public Sales hold once, preserving the review and waiting for the private receipt', async () => {
  await hold('sales_offer_unverified', detail, { ...snapshot, heldReview: versionedReview })
  expect(await run()).toEqual([{ business: 'MBM', status: 'sent' }])
  expect(await run()).toEqual([])
  expect(io.send).toHaveBeenCalledOnce()
  expect(io.post).toHaveBeenCalledOnce()
  expect(io.send.mock.invocationCallOrder[0]).toBeLessThan(io.post.mock.invocationCallOrder[0])
  expect((await pg.query("select assist#>'{originalHold,assist,heldReview}' as review from inbox_ai_agent_actions")).rows)
    .toEqual([{ review: versionedReview }])
})

it.each([
  { version: '2' }, { version: null }, { version: 1 }, { version: 3 }, { version: [2] },
  { version: 2, recheckOf: { reason: 'public', at: publicReview.at } }, { version: 2, extra: null },
  { version: 2, status: 'waiting' }, { version: 2, reason: 'uncertain' },
])('protects an unrecognised review marker %j', async delta => {
  await hold('sales_offer_unverified', detail, { ...snapshot, heldReview: { ...publicReview, ...delta } })
  expect(await run()).toEqual([])
  expect(io.get).not.toHaveBeenCalled()
  expect(io.send).not.toHaveBeenCalled()
  expect(io.post).not.toHaveBeenCalled()
})

it.each([null,{heldReview:publicReview},{heldReview:versionedReview}])('only converts an exact pre-draft recruitment redirect %j',async assist=>{
  await hold('agent_has_it',redirect,assist)
  expect(await run()).toEqual([{business:'MBM',status:'sent'}])
  expect(io.send).toHaveBeenCalledOnce()
})

it.each([
  "reason='agent_has_it',reason_detail='Assigned to someone',reply_text=null,assist=null",
  "reason='send_unavailable'", "decision='failed'", "reason_detail='Other'", "audit_id=2",
  "followup='{}'", "provider_message_id='previous'", "flag_note='manual'", "flagged_at=now()",
  "customer_text='other'", "inbound_at=now()", "retry_requested_at=now()", "retry_requested_by='"+identity+"'",
  "delivery_id='order'", '"order"=\'{}\'', "assist=null", "assist=assist||'{\"readyToOrder\":true}'",
  "assist=assist||'{\"addition\":true}'","assist=assist||'{\"jobComment\":true}'",
  "assist=jsonb_set(assist,'{heldReview,status}','\"reserved\"')",
  "assist=jsonb_set(assist,'{order,contact1}','\"55551234\"')", "assist=jsonb_set(assist,'{order,productId}','\"item\"')",
  "assist=jsonb_set(assist,'{order,qty}','2')","assist=jsonb_set(assist,'{order,amount}','10')",
])('leaves prior activity with staff if %s',async change=>{
  await hold()
  await pg.exec('update inbox_ai_agent_actions set '+change)
  expect(await run()).toEqual([])
  expect(io.send).not.toHaveBeenCalled()
  expect(io.get).not.toHaveBeenCalled()
})

it('never reuses a changed version even with otherwise eligible text',async()=>{
  await hold()
  io.get.mockImplementationOnce(async()=>{
    await pg.exec("update inbox_ai_agent_actions set reply_text='Revised draft'")
    return native
  })
  expect(await run()).toEqual([])
  expect(io.send).not.toHaveBeenCalled()
})

it.each([publicReview, versionedReview])('keeps a failed private attempt reserved when reusing an earlier hold %j',async heldReview=>{
  await hold('sales_offer_unverified', detail, { ...snapshot, heldReview })
  io.send.mockRejectedValueOnce(Error('uncertain'))
  expect(await run()).toEqual([{business:'MBM',status:'uncertain'}])
  expect(await run()).toEqual([])
  expect(io.send).toHaveBeenCalledOnce()
  expect(io.post).not.toHaveBeenCalled()
})

it('reports blocked counts without logging comments, IDs or provider errors', async()=>{
  const output = vi.spyOn(console,'info').mockImplementation(()=>{})
  try {
    io.get.mockRejectedValueOnce(Error('private error'))
    expect(await run()).toEqual([])
    await pg.exec(`update page_comments set raw='{"field":"feed","value":{"verb":"edited"}}'`)
    expect(await run()).toEqual([])
    expect(output.mock.calls.map(call=>call[1].blocked)).toEqual([{graph_read:1},{original:1}])
    for (const value of [message,from,id,identity,'private error']) expect(JSON.stringify(output.mock.calls)).not.toContain(value)
  } finally { output.mockRestore() }
})

const notice = 'Facebook created this chat because Someone commented on your post.\n\n' +
  'https://www.facebook.com/permalink.php?story_fbid=pfbid123&id='+page+'&comment_id=300001'
async function history(mid:string,body:string,offset:number) {
  const at = new Date(Date.parse(native.created_time)+offset).toISOString()
  const raw = { _akmez_history:{version:1,source:'meta_graph',attachmentsTruncated:false},
    message:{id:mid,from:{id:from},message:body,created_time:at,attachments:null} }
  await pg.query(`insert into messenger_messages(page_id,psid,mid,created_at,direction,body,raw)
    values($1,$2,$3,$4,'in',$5,$6)`,[page,from,mid,at,body,raw])
}
async function pair(opener=notice,copy=message,delay=1000) {
  await history('notice',opener,10000)
  await history('mirror',copy,10000+delay)
}

it('allows only the verified Facebook notice and exact copy, then ignores the matching private receipt once',async()=>{
  await pair()
  await hold()
  io.send.mockImplementationOnce(async (_page,_id,text)=>{
    await pg.query(`insert into messenger_messages(page_id,psid,mid,created_at,direction,body,is_echo)
      values($1,$2,'private',now(),'out',$3,true)`,[page,from,text])
    return {ok:true,messageId:'private'}
  })
  expect(await run()).toEqual([{business:'MBM',status:'sent'}])
  expect(await run()).toEqual([])
  expect(io.send).toHaveBeenCalledOnce()
  expect(io.post).toHaveBeenCalledOnce()
})

it('accepts a matching numeric permalink and Graph timestamp',async()=>{
  native.created_time=new Date(Math.floor(Date.parse(native.created_time)/1000)*1000).toISOString()
  await pg.query('update page_comments set created_time=$1',[native.created_time])
  await pair(notice.replace('pfbid123','200001'))
  await pg.exec(`update messenger_messages set raw=jsonb_set(raw,'{message,created_time}',
    to_jsonb(replace(raw#>>'{message,created_time}','.000Z','+0000')))`)
  expect(await run()).toEqual([{business:'MBM',status:'sent'}])
})

it.each([
  [notice.replace('300001','3000010'),message,1000],
  [notice.replace(page,'888888'),message,1000],
  [notice.replace('pfbid123','999999'),message,1000],
  [notice.replace('300001','999999&comment_id=300001'),message,1000],
  [notice.replace('www.facebook.com','www.facebook.com.example.com'),message,1000],
  [notice.replace('Facebook created','Someone created'),message,1000],
  [notice,message+'!',1000],[notice,message,0],[notice,message,-1000],[notice,message,61000],
])('requires the exact permalink, mirror and timing · %#', async(opener,copy,delay)=>{
  await pair(opener,copy,delay)
  expect(await run()).toEqual([])
  expect(io.get).not.toHaveBeenCalled()
})

it.each([
  "delete from messenger_messages where mid='notice'",
  "delete from messenger_messages where mid='mirror'",
  "update messenger_messages set direction='out' where mid='notice'",
  "update messenger_messages set is_echo=true where mid='mirror'",
  "update messenger_messages set app_id='app'",
  "update messenger_messages set raw=null",
  "update messenger_messages set attachments='[{}]'",
  "update messenger_messages set raw=jsonb_set(raw,'{message,from,id}','\"other\"')",
  "update messenger_messages set raw=jsonb_set(raw,'{message,attachments}','[{}]')",
  "update messenger_messages set raw=jsonb_set(raw,'{message,created_time}','\"invalid\"')",
  "update messenger_messages set raw=jsonb_set(raw,'{message,is_edited}','true')",
  "update messenger_messages set raw=jsonb_set(raw,'{_akmez_history,source}','\"other\"')",
  "update messenger_messages set raw=jsonb_set(raw,'{_akmez_history,liveWebhookSeen}','true')",
  "update messenger_messages set raw=jsonb_set(raw,'{_akmez_history,attachmentsTruncated}','true')",
  "insert into messenger_messages select page_id,psid,'earlier',now()-interval '25 hours','out','prior' from messenger_messages limit 1",
  "insert into messenger_messages select page_id,psid,'extra',now(),'in','question' from messenger_messages limit 1",
  "insert into messenger_messages select page_id,psid,'extra',now(),'out','answered' from messenger_messages limit 1",
  "insert into recruitment.applicants(business,channel,contact,name) values('MBM','messenger','"+from+"','Example')",
  "insert into inbox_thread_stars select 'messenger:'||page_id||':'||psid from messenger_messages limit 1",
])('holds all incomplete, mixed or handled private history · %#',async sql=>{
  await pair()
  await pg.exec(sql)
  expect(await run()).toEqual([])
  expect(io.get).not.toHaveBeenCalled()
})

it.each(['delete from messenger_messages','update messenger_messages set body=body'])(
  'rechecks chat evidence after the native read · %#',async sql=>{
    await pair()
    io.get.mockImplementationOnce(async()=>{ await pg.exec(sql); return native })
    expect(await run()).toEqual([])
    expect(io.get).toHaveBeenCalledOnce()
    expect(io.send).not.toHaveBeenCalled()
  })

it.each(['private','different'])('stops the public note if extra private activity appears · %s',async mid=>{
  await pair()
  io.send.mockImplementationOnce(async()=>{
    await history(mid,'follow up',40000)
    return {ok:true,messageId:'private'}
  })
  expect(await run()).toEqual([{business:'MBM',status:'uncertain'}])
  expect(io.post).not.toHaveBeenCalled()
  expect(await run()).toEqual([])
  expect(io.send).toHaveBeenCalledOnce()
})

it.each([
  [{id:null},'native_comment_missing'], [{id:'other'},'native_comment_mismatch'],
  [{from:null},'native_author_missing'], [{from:{id:'other'}},'native_author_mismatch'],
] as const)('keeps native identity failures separate without recording identifiers · %#',async(delta,code)=>{
  const output=vi.spyOn(console,'info').mockImplementation(()=>{})
  try {
    io.get.mockResolvedValueOnce({...native,...delta})
    expect(await run()).toEqual([])
    expect(new URL(io.get.mock.calls[0][0]).searchParams.get('fields')).toContain('from{id}')
    expect(output.mock.calls[0][1]).toEqual({checked:1,attempts:0,blocked:{[code]:1}})
    expect(io.send).not.toHaveBeenCalled()
  } finally {output.mockRestore()}
})
