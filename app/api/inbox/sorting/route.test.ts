import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { GET, POST } from './route'

const m = vi.hoisted(() => ({ user: vi.fn(), profile: vi.fn(), phone: vi.fn(), connect: vi.fn() }))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: m.phone }))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: m.connect }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  auth: { getUser: m.user }, from: () => ({select: () => ({eq: () => ({single: m.profile})})}),
}) }))

const pg = new PGlite()
const origin = 'https://example.test'
const at = new Date(Date.now()-300000).toISOString()
const changes = [
  {key:'messenger:123456:654321', latestId:'incoming', at, target:'recruitment', version:null},
  {key:'whatsapp:123456:23051111111', latestId:'wamid.question', at, target:'customer', version:null},
  {key:'comment:123456_789012', latestId:'123456_789012', at, target:'recruitment', version:null},
]
const [messenger, whatsapp, comment] = changes
const post = (body:unknown, source = origin) => POST(new Request(origin+'/api/inbox/sorting', {
  method:'POST', headers:{origin:source,'content-type':'application/json'}, body:JSON.stringify(body),
}))
const list = async () => (await GET()).json()
beforeAll(async () => {
  await pg.exec(`
    create table inbox_sync_state(key text primary key,cursor text,updated_at timestamptz default now());
    create table messenger_messages(page_id text,psid text,mid text primary key,created_at timestamptz,
      direction text,body text,attachments jsonb,raw jsonb,is_echo boolean default false);
    create table messenger_conversations(page_id text,psid text,last_message_at timestamptz,last_from_customer boolean,done_at timestamptz);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text primary key,created_at timestamptz,
      direction text,body text,media_id text,type text,raw jsonb);
    create table whatsapp_conversations(phone_number_id text,wa_id text,last_message_at timestamptz,last_inbound_at timestamptz);
    create table whatsapp_inbox_numbers(phone_number_id text,can_read boolean);
    create table page_comments(comment_id text primary key,page_id text,post_id text,author_id text,message text,
      created_time timestamptz,parent_id text,replied_at timestamptz,from_page boolean,is_hidden boolean,is_deleted boolean);
    create table inbox_thread_marks(thread_key text,marked_at timestamptz);
    create table inbox_reply_audits(thread_key text,created_at timestamptz);
    create table inbox_ai_agent_actions(thread_key text,inbound_message_id text,decision text);
    create schema recruitment;
    create table recruitment.turns(channel text,inbound_id text,resolved boolean,status text,sent_at timestamptz,outbound_id text);
  `)
})
afterAll(() => pg.close())
beforeEach(async () => {
  vi.resetAllMocks()
  m.phone.mockResolvedValue(null)
  m.user.mockResolvedValue({data:{user:{id:'staff',email:'staff@example.test'}}})
  m.profile.mockResolvedValue({data:{role:'marketing_agent',approved:true}})
  m.connect.mockResolvedValue({query:pg.query.bind(pg),end:async()=>{}})
  await pg.exec(`
    truncate messenger_messages,messenger_conversations,whatsapp_messages,whatsapp_conversations,whatsapp_inbox_numbers,
      page_comments,inbox_sync_state,inbox_thread_marks,inbox_reply_audits,inbox_ai_agent_actions,recruitment.turns;
    insert into messenger_messages values ('123456','654321','incoming','${at}','in','private text');
    insert into messenger_conversations values ('123456','654321','${at}',true);
    insert into whatsapp_messages values ('123456','23051111111','wamid.question','${at}','in','private text',null,'text');
    insert into whatsapp_conversations values ('123456','23051111111','${at}','${at}');
    insert into whatsapp_inbox_numbers values ('123456',true);
    insert into page_comments values ('123456_789012','123456','789012',null,'private text','${at}',null,null,false,false,false);
    insert into inbox_sync_state values ('messenger:old','unrelated',now()-interval '2 days'),
      ('lead-sort:v1:expired','expired',now()-interval '2 days'),('lead-sort:v1:bad','invalid json',now());
  `)
})

it('shares the exact current assignment, rejects competing saves, and only undoes the matching revision',async()=>{
  expect(await list()).toEqual({success:true,sorts:{}})
  for(const change of changes) {
    const response = await post(change)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const {sort} = await response.json()
    expect(sort).toEqual({version:expect.any(String),target:change.target,at})
    expect((await list()).sorts[change.key]).toEqual(sort)
    expect((await post(change)).status).toBe(409)
    const revised = await post({...change,target:change.target==='customer'?'recruitment':'customer',version:sort.version})
    const next = (await revised.json()).sort
    expect(next.version).not.toBe(sort.version)
    expect((await post({...change,target:null,version:sort.version})).status).toBe(409)
    expect((await (await post({...change,target:null,version:next.version})).json())).toEqual({success:true,sort:null})
  }
  expect(await list()).toEqual({success:true,sorts:{}})
  expect((await pg.query('select cursor from inbox_sync_state order by key')).rows)
    .toEqual([{cursor:'invalid json'},{cursor:'unrelated'}])
})

it('stores no message body, business contact or staff email and invalidates edits',async()=>{
  const {sort} = await (await post(whatsapp)).json()
  const data = JSON.stringify((await pg.query('select * from inbox_sync_state')).rows)
  expect(data).not.toMatch(/private text|23051111111|staff@/)
  await pg.exec("update whatsapp_messages set body='changed'")
  expect(await list()).toEqual({success:true,sorts:{}})
  expect((await post({...whatsapp,version:sort.version,target:null})).status).toBe(409)
})

it.each([
  [messenger,"update messenger_conversations set done_at=now()"],
  [messenger,"insert into messenger_messages values ('123456','654321','reply',now(),'out','replied')"],
  [messenger,"insert into inbox_thread_marks values ('messenger:123456:654321',now())"],
  [messenger,"insert into inbox_reply_audits values ('messenger:123456:654321',now())"],
  [whatsapp,"update whatsapp_inbox_numbers set can_read=false"],
  [whatsapp,"update whatsapp_messages set direction='out'"],
  [whatsapp,"insert into whatsapp_messages select phone_number_id,wa_id,'tie',created_at,'in',body,null,type from whatsapp_messages"],
  [whatsapp,"insert into recruitment.turns values ('whatsapp','wamid.question',false,'sent')"],
  [comment,"update page_comments set is_hidden=true"],
  [comment,"update page_comments set created_time=now()-interval '25 hours'"],
  [comment,"insert into page_comments select 'reply',page_id,post_id,null,'done',now(),comment_id,null,true,false,false from page_comments"],
  [comment,"insert into inbox_ai_agent_actions values ('comment:123456_789012','123456_789012','sent')"],
] as const)('hides changed or answered turns and rejects stale writes · %#',async (change,sql)=>{
  const {sort} = await (await post(change)).json()
  expect(sort).toBeDefined()
  await pg.exec(sql)
  expect(await list()).toEqual({success:true,sorts:{}})
  expect((await post({...change,version:sort.version})).status).toBe(409)
})

it('rejects a different owner, native ID, timestamp and malformed writes', async()=>{
  for(const change of [{...whatsapp,key:'whatsapp:654321:23051111111'},{...messenger,latestId:'other'},
    {...comment,at:new Date().toISOString()}]) expect((await post(change)).status).toBe(409)
  for(const change of [{...messenger,kind:'confirmed'},{...whatsapp,target:'sent'},{...comment,latestId:'other'},
    {...messenger,latestId:'local:1234'},{...whatsapp,at:'today'},{...comment,version:'invalid'}]) {
    expect((await post(change)).status).toBe(400)
  }
  expect((await post(messenger,'https://foreign.test')).status).toBe(403)
})

it('denies unapproved roles, support and automated identities before any inbox data access',async()=>{
  for (const role of ['storekeeper','rider','contractor','supplier']) {
    m.profile.mockResolvedValue({data:{role,approved:true}})
    expect((await GET()).status).toBe(403)
    expect((await post(messenger)).status).toBe(403)
  }
  m.profile.mockResolvedValue({data:{role:'admin',approved:false}})
  expect((await post(messenger)).status).toBe(403)
  m.profile.mockResolvedValue({data:{role:'admin',approved:true}})
  m.phone.mockResolvedValueOnce({actorId:'other'})
  expect((await post(messenger)).status).toBe(403)
  for(const user of [{id:'other',app_metadata:{support_view:true}},{id:'worker',email:'AI-AGENT@akmez.system'}]){
    m.user.mockResolvedValue({data:{user}})
    expect((await post(messenger)).status).toBe(403)
  }
  m.user.mockResolvedValue({data:{user:null}})
  expect((await GET()).status).toBe(401)
  expect(m.connect).not.toHaveBeenCalled()
})

it('allows a fresh message to replace a stale preference without importing a prior decision',async()=>{
  const {sort} = await (await post(messenger)).json()
  const next = {...messenger, latestId:'next', at:new Date(Date.parse(at)+60000).toISOString(), target:'customer'}
  await pg.query("insert into messenger_messages values ('123456','654321','next',$1,'in','other')",[next.at])
  await pg.query('update messenger_conversations set last_message_at=$1',[next.at])
  expect(await list()).toEqual({success:true,sorts:{}})
  expect((await post({...next,version:sort.version})).status).toBe(409)
  expect((await post(next)).status).toBe(200)
  expect((await post({...messenger,version:sort.version,target:null})).status).toBe(409)
  expect((await list()).sorts[next.key]).toMatchObject({target:'customer',at:next.at})
  expect((await pg.query("select count(*)::int as n from inbox_sync_state where key like 'lead-sort:v1:%' and cursor<>'invalid json'")).rows).toEqual([{n:1}])
})

it.each(['admin','manager','marketing_agent','marketing_back_office','marketing_front_office'])(
  'allows approved %s staff to share the same sort',async role=>{
    m.profile.mockResolvedValue({data:{role,approved:true}})
    expect((await post(messenger)).status).toBe(200)
    expect((await list()).sorts[messenger.key].target).toBe('recruitment')
  })

it('denies the automated profile and suppresses database details on failure',async()=>{
  m.profile.mockResolvedValueOnce({data:{role:'marketing_agent',approved:true,email:'ai-agent@akmez.system'}})
  expect((await post(messenger)).status).toBe(403)
  m.connect.mockRejectedValue(new Error('secret database detail'))
  const result = await GET()
  expect(result.status).toBe(503)
  expect(await result.text()).not.toContain('secret')
})
