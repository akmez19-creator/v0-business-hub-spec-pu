import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { loadMessengerReview } from './review-store'

vi.mock('server-only', () => ({}))
vi.mock('./pg', () => ({ connectInboxDatabase: async () => ({
  query: (sql: string, args: unknown[]) => pg.query(sql, args),
  end: async () => {},
}) }))

const pg = new PGlite()
const mbm = '308584892331429', dbm = '471644012696537'
const notice = 'Lead information detected and captured'
const handover = 'Your AI agent transferred this chat to you.'
const base = Date.now() - 100000
const time = (sec: number) => new Date(base + sec * 1000).toISOString()
let id = 0

beforeAll(async () => {
  await pg.exec(`
    create role anon; create role authenticated;
    create table messenger_conversations(page_id text,psid text,page_name text,conversation_id text,
      customer_name text,last_message_at timestamptz,last_snippet text,last_from_customer boolean,
      message_count int,unread_count int,product text,ad_name text,done_at timestamptz,primary key(page_id,psid));
    create table messenger_messages(page_id text,psid text,mid text primary key,direction text,
      created_at timestamptz,body text,is_echo boolean,app_id text,raw jsonb,attachments jsonb);
    create index on messenger_messages(page_id,psid,created_at desc);
    create table inbox_thread_marks(thread_key text primary key,marked_at timestamptz);
    create table inbox_ai_agent_actions(thread_key text,channel text,inbound_message_id text,
      decision text,reason text,assist jsonb);
  `)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
}, 30000)
beforeEach(async () => {
  await pg.exec('truncate recruitment.turns, recruitment.applicants, messenger_conversations, messenger_messages, inbox_thread_marks, inbox_ai_agent_actions')
})
afterAll(() => pg.close())

async function message(person: string, sec: number, dir: 'in' | 'out', body: string | null,
  page = mbm, source = 'meta_graph') {
  const mid = 'm' + ++id
  await pg.query(`insert into messenger_messages values ($1,$2,$3,$4,$5,$6,false,null,$7,null)`,
    [page, person, mid, dir, time(sec), body, JSON.stringify({ _akmez_history: { source } })])
  await pg.query(`insert into messenger_conversations(page_id,psid,last_message_at,last_snippet,last_from_customer)
    values($1,$2,$3,$4,$5) on conflict(page_id,psid) do update set
      last_message_at=excluded.last_message_at,last_snippet=excluded.last_snippet,last_from_customer=excluded.last_from_customer`,
    [page, person, time(sec), body, dir === 'in'])
  return mid
}

it('keeps the actual questions before thanks, scopes by Page and ignores only recovered notices', async () => {
  await message('12', -300000, 'in', 'Old request')
  await message('12', -100, 'out', 'How can we help?')
  await message('12', 0, 'in', null)
  await message('12', 2, 'in', 'Is this available?')
  await message('12', 3, 'out', notice)
  const mid = await message('12', 4, 'in', 'Thanks')
  await message('12', 5, 'out', handover)
  await message('12', -100000, 'in', 'One please', dbm)
  await message('12', -99999, 'out', notice, dbm)
  await message('13', 0, 'in', 'Not requested', 'unapproved')
  await pg.query(`insert into inbox_ai_agent_actions values ($1,'messenger',$2,'held','product_unmatched','{"intent":"product"}')`,
    ['messenger:' + mbm + ':12', mid])
  expect(await loadMessengerReview()).toMatchObject([
    { pageId: mbm, pending: ['[Attachment]', 'Is this available?', 'Thanks'], latestOutbound: 'How can we help?',
      lastAt: time(5), incomingAt: time(4), notice: 'handover', decision: 'held', reason: 'product_unmatched', intent: 'product' },
    { pageId: dbm, pending: ['One please'], notice: 'capture', decision: null },
  ])
})

it('excludes later replies, tied replies, media, stale summaries and exact wording sent outside Graph recovery', async () => {
  for (const p of ['later', 'tie', 'photo', 'stale', 'manual', 'prefix']) await message(p, 1, 'in', 'Question')
  await message('later', 2, 'out', 'Real reply')
  await message('tie', 1, 'out', 'Same time')
  await message('photo', 2, 'out', null)
  await message('manual', 2, 'out', notice, mbm, 'webhook')
  await message('prefix', 2, 'out', notice + ' for you')
  for (const p of ['later', 'tie', 'photo', 'manual', 'prefix']) await message(p, 3, 'out', notice)
  await pg.exec("update messenger_conversations set last_message_at=last_message_at+interval '1 second' where psid='stale'")
  expect(await loadMessengerReview()).toEqual([])
})

it('respects closures even before a notice, reopens on new customer activity, and bounds the window and messages', async () => {
  for (const p of ['marked', 'done', 'reopened']) {
    await message(p, 1, 'in', 'Question')
    await message(p, 3, 'out', notice)
  }
  await pg.query("update messenger_conversations set done_at=$1 where psid='done'", [time(2)])
  for (const p of ['marked', 'reopened']) {
    await pg.query('insert into inbox_thread_marks values ($1,$2)', ['messenger:' + mbm + ':' + p, time(2)])
  }
  await message('reopened', 5, 'in', 'New question')
  await message('old', -31 * 86400, 'in', 'Outside window')
  for (let i = 0; i <= 12; i++) await message('many', i, 'in', String(i))
  expect(await loadMessengerReview()).toMatchObject([
    { psid: 'many', pending: Array.from({ length: 12 }, (_, i) => String(i + 1)) },
    { psid: 'reopened', pending: ['New question'], notice: null },
  ])
})

it('finds older customers below both ordinary inbox limits, without pulling previous days into a fresh question', async () => {
  await pg.exec(`
    insert into messenger_messages(page_id,psid,mid,direction,created_at,body)
      select '${mbm}', i::text, 'incoming_' || i, 'in', now()-i*interval '1 second','Hello'
      from generate_series(1,605) i;
    insert into messenger_conversations(page_id,psid,last_message_at,last_snippet,last_from_customer)
      select page_id,psid,created_at,body,true from messenger_messages;
  `)
  await message('earlier', -20 * 86400, 'in', 'Old enquiry')
  await message('earlier', -10 * 86400, 'in', 'A new question')
  await message('earlier', -10 * 86400 + 1, 'in', 'Thank you')
  const rows = await loadMessengerReview()
  expect(rows).toHaveLength(606)
  expect(rows.at(-1)).toMatchObject({ psid: 'earlier', pending: ['A new question', 'Thank you'] })
})

it('uses the customer timestamp for the daily window and never ignores a real attached reply', async () => {
  await message('older', -2 * 86400, 'in', 'An older question')
  await message('older', 1, 'out', notice)
  await message('recent', 2, 'in', 'A recent question')
  await message('recent', 3, 'out', notice)
  await message('media', 4, 'in', 'Can I see a photo?')
  await message('media', 5, 'out', notice)
  await pg.exec(`update messenger_messages set attachments = case psid when 'older' then '[]'::jsonb
    when 'recent' then '{"data":[]}'::jsonb else '{"data":[{"type":"image"}]}'::jsonb end where direction='out'`)
  expect((await loadMessengerReview(1)).map(r => r.psid)).toEqual(['recent'])
  expect((await loadMessengerReview(30)).map(r => r.psid)).toEqual(['recent', 'older'])
})

const applicant = '23055555666'
async function recordApplication(text: string) {
  const mid = await message(applicant, 4, 'in', text)
  await pg.query(`with a as (
    insert into recruitment.applicants(business,channel,contact,name)
    values ('MBM','messenger',$1,'Applicant') returning id
  ) insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'messenger',$2,a.id,$3,$4 from a`, [applicant,mid,time(4),text])
}

it('uses the complete application for verification without exposing more than the capped preview', async () => {
  const text = 'I want to apply as a rider. ' + 'Example details. '.repeat(33) + 'Private tail'
  await recordApplication(text)
  const rows = await loadMessengerReview()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ recruitment: true, pending: [text.slice(0,500)] })
  expect(rows[0]).not.toHaveProperty('snapshotMid')
  expect(rows[0]).not.toHaveProperty('ownershipBody')
  expect(JSON.stringify(rows)).not.toContain('Private tail')
  await pg.exec("update messenger_messages set body = left(body,500) || 'Changed tail'")
  expect((await loadMessengerReview())[0]).not.toHaveProperty('recruitment')
})

it.each([notice, handover])('keeps an unanswered sale across the system notice %s', async body => {
  await message(applicant, 1, 'in', 'How much for the fan?')
  await message(applicant, 2, 'out', body)
  await recordApplication('Interested for contractor')
  const rows = await loadMessengerReview()
  expect(rows).toHaveLength(1)
  expect(rows[0].pending).toEqual(['How much for the fan?', 'Interested for contractor'])
  expect(rows[0]).not.toHaveProperty('recruitment')
})

it('allows verified ownership only after a genuine staff response ends the earlier exchange', async () => {
  await message(applicant, 1, 'in', 'How much for the fan?')
  await message(applicant, 2, 'out', notice)
  await message(applicant, 3, 'out', 'The fan is Rs 875.')
  await recordApplication('Interested for contractor')
  expect((await loadMessengerReview())[0]).toMatchObject({ recruitment: true })
  await message(applicant, 5, 'out', handover)
  expect((await loadMessengerReview())[0]).not.toHaveProperty('recruitment')
})

it('omits only a verified recruitment close from both review windows and reopens on the next question', async () => {
  await recordApplication('Interested for contractor')
  const reply = 'Thanks, your rider interview is confirmed for Monday, 28 December 2026, 10:00–12:00.\nTest venue'
  const sent = await message(applicant, 5, 'out', reply)
  const mid = await message(applicant, 6, 'in', 'Thanks')
  const original = { sender: { id: applicant }, message: { mid, text: 'Thanks' } }
  await pg.query('update messenger_messages set raw=$1 where mid=$2', [JSON.stringify(original), mid])
  await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body)
    select 'messenger',$1,id,$2,'Thanks' from recruitment.applicants`, [mid, time(6)])
  await message('111111', 3, 'in', 'Thanks')
  expect((await loadMessengerReview()).map(row => row.psid)).toEqual([applicant, '111111'])
  await pg.query(`update recruitment.turns set status='sent',reply=$1,outbound_id=$2,sent_at=$3
    where inbound_id<>$4`, [reply, sent, time(5), mid])
  for (const days of [1, 30] as const)
    expect((await loadMessengerReview(days)).map(row => row.psid)).toEqual(['111111'])
  await message(applicant, 7, 'in', 'Where is my order?')
  expect((await loadMessengerReview())[0]).toMatchObject({ psid: applicant, pending: ['Thanks', 'Where is my order?'] })
})
