import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AI_AGENT_BUSINESSES, AI_AGENT_EMAIL, defaultConfig } from '@/lib/inbox-ai-agent/contract'
import { classifyRecruitment } from './routing'
import { reviewJobComments } from './comment-review'

const io = vi.hoisted(() => ({
  connect: vi.fn(), send: vi.fn(), get: vi.fn(), post: vi.fn(), page: vi.fn(), paused: vi.fn(),
}))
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
    create table profiles(id uuid,approved boolean,email text,role text);
    create table page_comments(comment_id text primary key,post_id text,author_id text,page_id text,message text,created_time timestamptz,
      ad_id text, product text, product_id text, platform text default 'facebook', parent_id text, is_deleted boolean default false,
      is_hidden boolean default false, from_page boolean default false, replied_at timestamptz, updated_at timestamptz default now(),raw jsonb);
    create table page_post_ads(post_id text,ad_id text,product_id text,product text);
    create table messenger_messages(page_id text,psid text,mid text,created_at timestamptz);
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
    truncate page_comments,page_post_ads,agent_activity_events,inbox_ai_agent_actions,inbox_reply_audits,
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

it.each(['STOP','Job and my order','Not interested','I want a job. Do not message me','Private job call 55551234','Price?'])('rejects ambiguous or sensitive comment %s',async text=>{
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
