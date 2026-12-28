import { readFileSync } from 'node:fs'
import type { Client } from 'pg'
import { LEGACY_STAFF_FORM } from './staff-form'
import { applicationReceipt } from './application'
import { reviewAfterReply } from './follow-up-replies'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES as B } from '@/lib/inbox-autopilot/contract'
import { withRecruitmentOwnership } from './lead-ownership'
import { queueThreads } from '@/lib/inbox-ai-agent/candidates'
import { fromMessenger, fromWhatsApp } from '@/lib/inbox/unified'
import { leadWaiting24h, newestConversations, privateRecruitmentWaiting } from '@/components/inbox/inbox-behavior'

const connect = vi.hoisted(() => vi.fn())
vi.mock('server-only', () => ({}))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: connect }))

const pg = new PGlite()
const query = vi.fn((sql: string, args: unknown[]) => pg.query(sql, args))
const end = vi.fn(async () => {})
const person = '23050000000'
const { pageId, phoneNumberId } = B.made_by_moris
const when = (second: number) => new Date(Date.UTC(2026, 11, 26, 12, 30, second)).toISOString()
const job = 'I want to apply for a delivery job'
const question = 'Do you have your own vehicle?'
const whatsapp = (lastSnippet = job, time = 1, lastFromCustomer = true) => ({
  phoneNumberId: String(phoneNumberId), waId: person, lastFromCustomer, lastSnippet, lastMessageAt: when(time),
})
const messenger = { pageId, customer: { id: person }, updatedTime: when(1), snippet: job, lastFromCustomer: true }

beforeAll(async () => {
  await pg.exec(`create role anon; create role authenticated;
    create table messenger_messages(page_id text, psid text, mid text primary key, direction text,
      body text, created_at timestamptz, attachments jsonb, raw jsonb);
    create table whatsapp_messages(phone_number_id text, wa_id text, id text primary key, direction text,
      body text, created_at timestamptz, type text, status text, ad_id text, raw jsonb);`)
  await pg.exec(readFileSync('scripts/sql/20261225_recruitment.sql','utf8'))
  await pg.exec(`insert into recruitment.applicants (business, channel, contact, name)
    values ('MBM','messenger','${person}','Sample'), ('MBM','whatsapp','${person}','Sample');`)
}, 30000)
afterAll(async () => pg.close())
beforeEach(async () => {
  vi.clearAllMocks()
  connect.mockResolvedValue({ query, end })
  await pg.exec(`truncate table recruitment.turns, messenger_messages, whatsapp_messages;
    delete from recruitment.applicants where contact <> '${person}';
    update recruitment.applicants set owner_id=null;
    update recruitment.control set settings = '{"adIds":[]}'`)
})

async function wa(time: number, text: string, direction = 'in', type = 'text', status = 'sent') {
  await pg.query('insert into whatsapp_messages values ($1,$2,$3,$4,$5,$6,$7,$8)',
    [phoneNumberId, person, String(time), direction, text, when(time), type, status])
}
async function claim(time: number, body: string, restricted = false, channel = 'whatsapp') {
  await pg.query(`insert into recruitment.turns (channel, inbound_id, applicant_id, received, body, restricted)
    select channel, $1, id, $2, $3, $4 from recruitment.applicants where channel = $5`,
    [String(time), when(time), body, restricted, channel])
}
const list = async (row = whatsapp()) => (await withRecruitmentOwnership('whatsapp', [row]))[0].recruitment

it.each(['reaction','edit','revoke','image','document'])('keeps an application %s in customer review without assigning ownership', async kind => {
  await wa(1,job)
  await claim(1,job)
  await wa(2,question,'out')
  await pg.query("update recruitment.turns set status='sent', outbound_id='2', reply=$1", [question])
  await wa(3,'','in',kind)
  await claim(3,'[Attachment]')
  const row=whatsapp('['+kind+']',3)
  const result=(await withRecruitmentOwnership('whatsapp',[row]))[0]
  expect(result).toEqual({...row,recruitmentContext:true})
  const thread=fromWhatsApp(result)
  expect(thread.recruitmentContext).toBe(true)
  expect(leadWaiting24h(thread,Date.parse(when(5)))).toBe(true)
  expect(privateRecruitmentWaiting(thread)).toBe(false)
  for(const stale of [whatsapp('Another product',3),whatsapp(row.lastSnippet,2),whatsapp(row.lastSnippet,3,false)])
    expect((await withRecruitmentOwnership('whatsapp',[stale]))[0]).toEqual(stale)
  await pg.exec("update whatsapp_messages set status='failed' where id='2'")
  expect((await withRecruitmentOwnership('whatsapp',[row]))[0]).toEqual(row)
})

it('marks only matching, registered Messenger applicants and never exposes the application', async () => {
  await pg.query("insert into messenger_messages values ($1,$2,'1','in',$3,$4,null)", [pageId, person, job, when(1)])
  await claim(1, job, false, 'messenger')
  const rows = [messenger, { ...messenger, pageId: B.destockage.pageId },
    { ...messenger, customer: null }, { ...messenger, customer: { id: '23059999999' } }]
  expect(await withRecruitmentOwnership('messenger', rows)).toEqual([{ ...messenger, recruitment: true }, ...rows.slice(1)])
  expect(query).toHaveBeenCalledTimes(1)
  expect(end).toHaveBeenCalledTimes(1)
  expect(messenger).not.toHaveProperty('recruitment')
})

it('requires the scanner and the exact unmodified inbound on the same channel', async () => {
  await wa(1, job)
  await claim(1, job, false, 'messenger')
  expect(await list()).toBeUndefined()
  await claim(1, job)
  expect(await list()).toBe(true)
  await pg.exec("update whatsapp_messages set body = 'Hi'")
  expect(await list(whatsapp('Hi'))).toBeUndefined()
})

it('keeps generic ad greetings until claimed and ignores stale or unrelated list snapshots', async () => {
  const greeting = 'Can I get more info on this?'
  const row = whatsapp(greeting)
  await wa(1, greeting)
  expect(await list(row)).toBeUndefined()
  await claim(1, greeting)
  const input = [row, { ...row, phoneNumberId: B.destockage.phoneNumberId },
    { ...row, lastMessageAt: when(0) }, { ...row, lastFromCustomer: false }, whatsapp('Buy it')]
  expect((await withRecruitmentOwnership('whatsapp', input)).map(r => r.recruitment))
    .toEqual([true, undefined, undefined, undefined, undefined])
})

it('recognizes the current interview reply, then reopens immediately for a purchase', async () => {
  await wa(1, job)
  await claim(1, job)
  await wa(2, question, 'out')
  await pg.query("update recruitment.turns set status='sent', outbound_id='2', reply=$1", [question])
  const reply = whatsapp(question, 2, false)
  expect(await list(reply)).toBe(true)
  await wa(3, 'receipt', 'out', 'external')
  await wa(4, 'failed', 'out', 'text', 'failed')
  expect(await list(reply)).toBe(true)
  const order = 'I want to buy the portable fan'
  await wa(5, order)
  expect(await list(reply)).toBeUndefined()
  expect(await list(whatsapp(order, 5))).toBeUndefined()
  await claim(5, order)
  expect(await list(whatsapp(order, 5))).toBeUndefined()
})

it.each(['customer', 'mixed', 'application'])('checks every pending bubble after %s', async (kind) => {
  await wa(1, 'Earlier response', 'out')
  await wa(2, 'Hello')
  if (kind !== 'customer') await claim(2, 'Hello', kind === 'mixed')
  await wa(3, job)
  await claim(3, job)
  expect(await list(whatsapp(job, 3))).toBe(kind === 'application' ? true : undefined)
})

it.each([
  ['Your recruitment interview is on Monday', true],
  ['Your recruitment interview is on Monday and your order is confirmed', undefined],
  ['Your interview is Monday. We will arrange an exchange.', undefined],
  ['Noted', true],
  ['Noted, I will call you.', undefined],
  ['I can deliver your parcel on Monday', undefined],
])('checks untracked staff replies only after a claimed application %s', async (text, expected) => {
  await wa(1, job)
  await wa(2, text, 'out')
  expect(await list(whatsapp(text, 2, false))).toBeUndefined()
  await claim(1, job)
  expect(await list(whatsapp(text, 2, false))).toBe(expected)
})

it.each([['Stop delivery', 'text'], ['It is broken', 'text'], [job, 'image']])('retains sales safeguards for %s (%s)', async (text, type) => {
  await wa(1, text, 'in', type)
  await claim(1, text)
  expect(await list(whatsapp(text))).toBeUndefined()
})

it('fails open if Recruitment is unavailable and skips other inboxes completely', async () => {
  expect(await list({ ...whatsapp(), phoneNumberId: '123456' })).toBeUndefined()
  expect(connect).not.toHaveBeenCalled()
  connect.mockRejectedValueOnce(new Error('offline'))
  expect(await list()).toBeUndefined()
  query.mockRejectedValueOnce(new Error('unavailable'))
  expect(await list()).toBeUndefined()
  expect(end).toHaveBeenCalledTimes(1)
})

it('honours the caller’s read connection and keeps it open', async () => {
  await wa(1, job)
  await claim(1, job)
  const rows = await withRecruitmentOwnership('whatsapp', [whatsapp()], { query } as unknown as Client)
  expect(rows[0].recruitment).toBe(true)
  expect(connect).not.toHaveBeenCalled()
  expect(end).not.toHaveBeenCalled()
})

it('keeps a generic greeting from an unrelated product ad in the sales list', async () => {
  await wa(1, 'Interested')
  await claim(1, 'Interested')
  await pg.exec("update whatsapp_messages set ad_id = 'other'")
  expect(await list(whatsapp('Interested'))).toBeUndefined()
})

it('accepts unsupported text only after matching the exact registered webhook, with no attachments', async () => {
  const greeting = 'Can I get more info on this?'
  await wa(1, greeting, 'in', 'unsupported')
  await claim(1, greeting)
  const webhook = { id: '1', from: person, type: 'text', text: { body: greeting }, _inbox: { contentSource: 'webhook' },
    referral: { source_type: 'ad', source_id: 'registered' } }
  await pg.query("update whatsapp_messages set ad_id = 'registered', raw = $1", [JSON.stringify(webhook)])
  expect(await list(whatsapp(greeting))).toBeUndefined()
  await pg.exec(`update recruitment.control set settings = jsonb_build_object('adIds', jsonb_build_array('registered'))`)
  expect(await list(whatsapp(greeting))).toBe(true)
  const merged = {...webhook, errors:[{code:131060}], unsupported:{type:'unknown',raw_type:'unknown'}}
  await pg.query('update whatsapp_messages set raw = $1', [JSON.stringify(merged)])
  expect(await list(whatsapp(greeting))).toBe(true)
  for (const change of [{ id: '2' }, { from: '123' }, { text: { body: 'other' } }, { image: {} }, { context: {} },
    { imported:true }, { reaction:{} }, { edit:{} }, { errors:[{code:131060},{code:131026}] }, { errors:[{code:131026}] },
    { unsupported:{type:'image',raw_type:'image'} }, { _inbox:{contentSource:'webhook',receiptOnly:true} }]) {
    await pg.query('update whatsapp_messages set raw = $1', [JSON.stringify({ ...webhook, ...change })])
    expect(await list(whatsapp(greeting))).toBeUndefined()
  }
})

it('accepts an exact staff form following a verified bot reply only', async () => {
  await wa(1, job)
  await claim(1, job)
  await wa(2, question, 'out')
  await wa(3, LEGACY_STAFF_FORM, 'out')
  const row = whatsapp(LEGACY_STAFF_FORM.slice(0, 200), 3, false)
  expect(await list(row)).toBeUndefined()
  await pg.query("update recruitment.turns set status='sent', outbound_id='2', reply=$1", [question])
  expect(await list(row)).toBe(true)
  await pg.exec("update whatsapp_messages set body = body || ' and your order is ready' where id = '3'")
  expect(await list(row)).toBeUndefined()
})

it('checks the staff form alone against the original application', async () => {
  await wa(1, job)
  await wa(2, LEGACY_STAFF_FORM, 'out')
  const row = whatsapp(LEGACY_STAFF_FORM.slice(0, 200), 2, false)
  expect(await list(row)).toBeUndefined()
  await claim(1, job)
  expect(await list(row)).toBe(true)
})

it('recognises a staff form even if WhatsApp cut the preview through an emoji',async()=>{
  const marker=LEGACY_STAFF_FORM.indexOf('🏍')
  const text=LEGACY_STAFF_FORM.slice(0,marker)+' '.repeat(199-marker)+LEGACY_STAFF_FORM.slice(marker)
  await wa(1,job)
  await claim(1,job)
  await wa(2,text,'out')
  expect(await list(whatsapp(text.slice(0,199)+'\ufffd',2,false))).toBe(true)
})

// No application or turn exists for this second contact. Only the actual
// incoming webhook is available in the short interval preceding ingestion.
const unscanned = '23050000999'
async function incoming(text: string, source?: string, overrides: Record<string,unknown> = {}) {
  await pg.exec(`update recruitment.control set settings = '{"adIds":["registered"]}',
    installed_at = now() - interval '1 day', last_scan = now() - interval '15 seconds'`)
  const raw = { id: 'new', from: unscanned, type: 'text', text: { body: text }, _inbox: { contentSource: 'webhook' },
    ...(source ? { referral: { source_type: 'post', source_id: source } } : {}), ...overrides }
  const result = await pg.query<{ created_at: Date }>(`insert into whatsapp_messages values
    ($1,$2,'new','in',$3,date_trunc('seconds',now())-interval '5 seconds','text',null,$4,$5) returning created_at`,
    [phoneNumberId, unscanned, text, source ?? null, JSON.stringify(raw)])
  return { ...whatsapp(text), waId: unscanned, lastMessageAt: result.rows[0].created_at.toISOString() }
}

it.each([
  'Interested for contractor', 'Can I apply as a delivery rider?', 'I want to apply for a delivery job',
  'Mo anvi vinn enn kontrakter', 'Je voudrais devenir contracteur.',
  'Hello wanted to be your contractor for delivery',
])('separates an explicit new application before the first scan %s', async text => {
  expect(await list(await incoming(text))).toBe(true)
})

it.each([
  'My contractor will collect it', 'Will the delivery rider come today?', 'Interested in contractor tools',
  'I want to apply for a job, but can you deliver a wallet?', 'Can I apply as a rider and cancel my order?',
  'Need to apply for contractor. Is that glue still available?', 'Is it available?', 'Hello',
  'I do not want to be a contractor', 'My driver has not called', 'Can I get more info on this?',
])('keeps sales, mixed or unverified opening messages visible %s', async text => {
  expect(await list(await incoming(text))).toBeUndefined()
})

it('only separates a job-ad opening for the current verified WhatsApp source', async () => {
  const row = await incoming('Can I get more info on this?', 'registered')
  expect(await list(row)).toBe(true)
  await pg.exec("update whatsapp_messages set ad_id = 'product'")
  expect(await list(row)).toBeUndefined()
  await pg.exec("update whatsapp_messages set ad_id = 'registered', type = 'unsupported'")
  expect(await list(row)).toBe(true)
  await pg.exec("update whatsapp_messages set type = 'image'")
  expect(await list(row)).toBeUndefined()
})

it.each([{ imported: true }, { context: {} }, { image: {} }, { id: 'other' }, { from: person }, { text: { body: 'other' } }])(
  'requires the original, unmodified text webhook before the scanner %j', async override => {
    expect(await list(await incoming('I am interested', 'registered', override))).toBeUndefined()
  })

it('keeps a held or mixed turn visible, even if its text appears to be an exact application', async () => {
  const row = await incoming(job)
  await pg.query(`insert into recruitment.applicants (business,channel,contact,name)
    values ('MBM','whatsapp',$1,'Example')`, [unscanned])
  await pg.query(`insert into recruitment.turns (channel, inbound_id, applicant_id, received, body, restricted)
    select channel, 'new', id, $1, $2, true from recruitment.applicants where contact=$3`,
    [row.lastMessageAt, job, unscanned])
  expect(await list(row)).toBeUndefined()
})

it('checks the exact Messenger sender, referral and attachments before the first scan', async () => {
  const text = 'Bonjour, puis-je en savoir plus à ce sujet ?'
  const row = await incoming(text)
  const raw = { sender: { id: unscanned }, message: { mid: 'mess', text, referral: { ad_id: 'registered' } } }
  await pg.query(`insert into messenger_messages values ($1,$2,'mess','in',$3,$4,null,$5)`,
    [pageId, unscanned, text, row.lastMessageAt, JSON.stringify(raw)])
  const msg = { ...messenger, customer: { id: unscanned }, snippet: text, updatedTime: row.lastMessageAt }
  const check = async () => (await withRecruitmentOwnership('messenger', [msg]))[0].recruitment
  expect(await check()).toBe(true)
  await pg.exec(`update messenger_messages set raw = raw || '{"referral":{"ad_id":"other"}}'::jsonb`)
  expect(await check()).toBeUndefined()
  await pg.exec(`update messenger_messages set raw = raw - 'referral', attachments = '[{"type":"image"}]'`)
  expect(await check()).toBeUndefined()
})

it('retains a preceding unanswered sale and returns the existing directory in a scanner outage', async () => {
  const row = await incoming(job)
  await pg.query(`insert into whatsapp_messages values
    ($1,$2,'question','in','What is the price?',now()-interval '40 seconds','text',null)`, [phoneNumberId, unscanned])
  expect(await list(row)).toBeUndefined()
  await pg.exec("delete from whatsapp_messages where id = 'question'")
  expect(await list(row)).toBe(true)
  await pg.exec("update recruitment.control set last_scan = now() - interval '5 minutes'")
  expect(await list(row)).toBeUndefined()
  await pg.exec("update recruitment.control set last_scan = now(); update whatsapp_messages set created_at = created_at - interval '5 minutes'")
  expect(await list({ ...row, lastMessageAt: new Date(Date.parse(row.lastMessageAt) - 300000).toISOString() })).toBeUndefined()
})

it.each([['Thanks!',true], ['OK',true], ['OK, thanks',true], ['Thanks, what is the price?',undefined],
  ['Thanks! Can I get one?', undefined], ['Yes',undefined]])('checks a short reply to the actual staff form %s', async (text, expected) => {
  const row = await incoming(text)
  await pg.query(`insert into whatsapp_messages values
    ($1,$2,'form','out',$3,now()-interval '45 seconds','text','delivered')`, [phoneNumberId, unscanned, LEGACY_STAFF_FORM])
  expect(await list(row)).toBe(expected)
  await pg.exec("update whatsapp_messages set body = 'Do you want free delivery?' where id = 'form'")
  expect(await list(row)).toBeUndefined()
})

it('keeps an echoed staff closing only when it responds to a verified completed questionnaire', async () => {
  const form = 'Full name: Candidate\nOwn vehicle: Yes\nDriving Licence: Both\nAvailability: Full-time'
  await wa(1, LEGACY_STAFF_FORM, 'out')
  await wa(2, form)
  await claim(2, form)
  await wa(3, 'Thanks', 'out')
  expect(await list(whatsapp('Thanks', 3, false))).toBe(true)
  await pg.exec("update whatsapp_messages set body = 'Thanks, what time can we deliver?' where id = '3'")
  expect(await list(whatsapp('Thanks, what time can we deliver?', 3, false))).toBeUndefined()
})

const result = async (row = whatsapp()) => (await withRecruitmentOwnership('whatsapp', [row]))[0]
it.each(['sent','delivered','read','pending','queued','dropped','unknown','sending',''])(
  'checks WhatsApp provider status %s independently from Recruitment ownership', async status => {
    await wa(1, job)
    await claim(1, job)
    await wa(2, question, 'out', 'text', status)
    await pg.query("update recruitment.turns set status='sent', outbound_id='2', reply=$1", [question])
    const snapshot = await result(whatsapp(question, 2, false))
    expect(snapshot.recruitment).toBe(true)
    expect(snapshot.recruitmentAnswered).toBe(['sent','delivered','read'].includes(status) ? true : undefined)
  })

it('reopens a failed WhatsApp delivery and preserves incoming queue ownership with no answer', async () => {
  await wa(1, job)
  await claim(1, job)
  await pg.query("update recruitment.turns set reply=$1,reason='Recruitment reply queued. Waiting for sending capacity.'", [question])
  expect(await result()).toEqual({ ...whatsapp(), recruitment: true })
  await wa(2, question, 'out', 'text', 'failed')
  await pg.query("update recruitment.turns set status='failed', outbound_id='2', reply=$1", [question])
  expect(await result()).toEqual({ ...whatsapp(), recruitment: true })
  expect((await result(whatsapp(question, 2, false))).recruitmentAnswered).toBeUndefined()
})

it('does not clear an incoming follow-up on the strength of an earlier interview reply', async () => {
  await wa(1, job)
  await claim(1, job)
  await wa(2, LEGACY_STAFF_FORM, 'out', 'text', 'read')
  expect((await result(whatsapp(LEGACY_STAFF_FORM.slice(0,200), 2, false))).recruitmentAnswered).toBe(true)
  await wa(3, 'Thanks')
  await claim(3, 'Thanks')
  expect(await result(whatsapp('Thanks', 3))).toEqual({ ...whatsapp('Thanks', 3), recruitment: true })
})

it('keeps a courtesy echo in Recruitment without treating it as a substantive answer', async () => {
  await wa(1, job)
  await claim(1, job)
  await wa(2, 'Noted', 'out', 'text', 'read')
  expect(await result(whatsapp('Noted', 2, false))).toEqual({ ...whatsapp('Noted', 2, false), recruitment: true })
})

it('accepts only a matching Messenger send or original Page echo and rejects notices', async () => {
  const reply = 'Your recruitment interview is on Monday.'
  await pg.query("insert into messenger_messages values ($1,$2,'1','in',$3,$4,null)", [pageId, person, job, when(1)])
  await claim(1, job, false, 'messenger')
  await pg.query("insert into messenger_messages values ($1,$2,'2','out',$3,$4,null)", [pageId, person, reply, when(2)])
  const read = async (snippet = reply) => (await withRecruitmentOwnership('messenger', [
    { ...messenger, updatedTime: when(2), snippet, lastFromCustomer: false },
  ]))[0]
  expect((await read()).recruitmentAnswered).toBeUndefined()
  const echo = { sender: { id: pageId }, recipient: { id: person }, message: { mid: '2', text: reply, is_echo: true } }
  await pg.query("update messenger_messages set raw=$1 where mid='2'", [JSON.stringify(echo)])
  expect(await read()).toMatchObject({ recruitment: true, recruitmentAnswered: true })
  await pg.query("update messenger_messages set raw=$1 where mid='2'", [JSON.stringify({ ...echo, sender: { id: 'wrong' } })])
  expect((await read()).recruitmentAnswered).toBeUndefined()
  await pg.exec("update messenger_messages set raw=null where mid='2'")
  await pg.query("update recruitment.turns set status='sent', outbound_id='2', reply=$1", [reply])
  expect(await read()).toMatchObject({ recruitment: true, recruitmentAnswered: true })
  const notice = 'Your AI agent transferred this chat to you.'
  await pg.query("update messenger_messages set body=$1 where mid='2'", [notice])
  await pg.query("update recruitment.turns set reply=$1", [notice])
  expect((await read(notice)).recruitmentAnswered).toBeUndefined()
})

const confirmation = 'Thanks, your rider interview is confirmed for Monday, 28 December 2026, 10:00–12:00.\nTest venue'

async function answeredJob(reply = confirmation, status = 'delivered') {
  await wa(1, job)
  await claim(1, job)
  await wa(2, reply, 'out', 'text', status)
  await pg.query("update recruitment.turns set status='sent', outbound_id='2', sent_at=$1, reply=$2", [when(2),reply])
}

async function latestText(body = 'Thanks!', time = 3, extra:Record<string,unknown> = {}) {
  await wa(time,body)
  await claim(time,body)
  const raw = { id:String(time), from:person, type:'text', text:{body}, _inbox:{contentSource:'webhook'}, ...extra }
  await pg.query("update whatsapp_messages set raw=$1 where id=$2", [JSON.stringify(raw),String(time)])
  return whatsapp(body,time)
}

it('distinguishes an applicant closing a verified WhatsApp exchange from a new outgoing answer', async () => {
  await answeredJob()
  const last=await latestText()
  expect(await result(last)).toEqual({...last,recruitment:true,recruitmentAnswered:true,recruitmentClosingAck:true})
  const next=await latestText('Where should I come?',4)
  expect(await result(next)).toEqual({...next,recruitment:true})
})

it('verifies the last two directions and a tracked, related answer on Messenger', async () => {
  const raw = {sender:{id:person},message:{mid:'3',text:'OK'}}
  await pg.query(`insert into messenger_messages values ($1,$2,'1','in',$3,$4,null,null),
    ($1,$2,'2','out',$5,$6,null,null),($1,$2,'3','in','OK',$7,null,$8)`,
    [pageId,person,job,when(1),confirmation,when(2),when(3),JSON.stringify(raw)])
  await claim(1,job,false,'messenger')
  await claim(3,'OK',false,'messenger')
  const read=async()=> (await withRecruitmentOwnership('messenger',[{...messenger,updatedTime:when(3),snippet:'OK'}]))[0]
  expect((await read()).recruitmentClosingAck).toBeUndefined()
  await pg.query("update recruitment.turns set status='sent', outbound_id='2', sent_at=$1, reply=$2 where inbound_id='1'",[when(2),confirmation])
  expect(await read()).toMatchObject({ recruitment: true, recruitmentAnswered: true, recruitmentClosingAck: true })
  for (const altered of [
    { ...raw, referral: { ref: 'product' } },
    { ...raw, message: { ...raw.message, referral: { ref: 'product' } } },
    { ...raw, message: { ...raw.message, is_deleted: true } },
  ]) {
    await pg.query("update messenger_messages set raw=$1 where mid='3'", [JSON.stringify(altered)])
    expect((await read()).recruitmentAnswered).toBeUndefined()
  }
  await pg.query("update messenger_messages set raw=$1 where mid='3'", [JSON.stringify(raw)])
  await pg.exec("update messenger_messages set body='Different question?' where mid='2'")
  expect((await read()).recruitmentClosingAck).toBeUndefined()
})

it.each(['Where should I come?', 'I need to change my order', 'YES', 'My delivery is late', 'Is fuel reimbursed?'])(
  'never clears an incoming question or answer preceding thanks (%s)', async body=>{
    await answeredJob()
    await latestText(body,3)
    const row = await result(await latestText('Thanks',4))
    expect(row.recruitmentClosingAck).toBeUndefined()
    expect(row.recruitmentAnswered).toBeUndefined()
  })

it('keeps a separate question in the same burst visible after a tracked confirmation and thanks', async () => {
  await answeredJob()
  await latestText('Is fuel reimbursed?', 0)
  const row = await result(await latestText())
  expect(row.recruitmentAnswered).toBeUndefined()
  expect(row.recruitmentClosingAck).toBeUndefined()
})

it.each(['Thanks, which address?', 'Yes', 'OK?','OK, cancel my order'])('does not close a follow-up with added meaning (%s)',async body=>{
  await answeredJob()
  expect((await result(await latestText(body))).recruitmentClosingAck).toBeUndefined()
})

it.each(['pending','failed','unknown','queued'])('keeps unresolved delivery visible after a %s reply',async status=>{
  await answeredJob(confirmation,status)
  expect((await result(await latestText())).recruitmentClosingAck).toBeUndefined()
})

it.each([question,LEGACY_STAFF_FORM,'Noted'])('never treats a prompt or generic message as a verified close',async answer=>{
  await answeredJob(answer)
  expect((await result(await latestText())).recruitmentClosingAck).toBeUndefined()
})

it.each([{context:{id:'another'}},{image:{id:'media'}},{imported:true},{referral:{source_type:'ad',source_id:'product'}}])(
  'keeps unverified applicant text after a confirmed reply %j',async extra=>{
    await answeredJob()
    expect((await result(await latestText('Thanks',3,extra))).recruitmentClosingAck).toBeUndefined()
  })

it.each([
  "update recruitment.applicants set owner_id=gen_random_uuid()",
  "update recruitment.turns set reason='Staff review required' where inbound_id='1'",
  "update recruitment.turns set status='unknown' where inbound_id='1'",
  "update recruitment.turns set restricted=true where inbound_id='1'",
  "update recruitment.turns set reason='Staff review required' where inbound_id='3'",
  "update recruitment.turns set resolved=true where inbound_id='3'",
  "update whatsapp_messages set created_at=created_at+interval '1 second' where id='2'",
  "update recruitment.turns set outbound_id='another' where inbound_id='1'",
])('keeps uncertain or ambiguous previous answers open (%s)',async sql=>{
  await answeredJob()
  const row=await latestText()
  await pg.exec(sql)
  expect((await result(row)).recruitmentClosingAck).toBeUndefined()
})

it.each([
  'Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.',
  'Thanks for asking about fuel. Our recruitment team needs to confirm this with you.',
])('recognizes only the matching historical review marker for a receipt or terms acknowledgment', async body=>{
  await answeredJob(body)
  const marker = reviewAfterReply(body)
  expect(marker).toBeTruthy()
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='1'", [marker])
  const row=await latestText('OK, thanks')
  expect(await result(row)).toEqual({...row,recruitment:true,recruitmentAnswered:true,recruitmentClosingAck:true})
  await pg.query("update recruitment.turns set reason=$1 where inbound_id='1'", [marker+' Check manually.'])
  expect((await result(row)).recruitmentClosingAck).toBeUndefined()
})

const oldReceipt = 'Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
const details = 'Name: Applicant\nHome town: Curepipe\nOwn vehicle: Yes\nDriving licence: Valid\nAvailability: Full time'
const offer = applicationReceipt(false, 'en', {
  id: 'slot', start: '2099-03-01T06:00:00Z', end: '2099-03-01T08:00:00Z', autoInvite: true,
  capacity: 1, booked: 0, paused: false,
}, 'Office')

async function oldFormFollowUp(channel: 'whatsapp' | 'messenger', quoted: boolean, followUp = offer) {
  await claim(2, details, false, channel)
  await pg.query(`update recruitment.turns set status='sent', outbound_id='3', sent_at=$1, reply=$2, reason=$3`,
    [when(4), oldReceipt, reviewAfterReply(oldReceipt)])
  await pg.query(`insert into recruitment.turns(channel,applicant_id,inbound_id,received,body,reply,status,claimed,sent_at,outbound_id)
    select channel,id,'followup:3',$1,'',$2,'sent',$3,$4,'6' from recruitment.applicants where channel=$5`,
    [when(4), followUp, when(5), when(7), channel])
  for (const [sec, dir, body] of [[1,'out',LEGACY_STAFF_FORM],[2,'in',details],[3,'out',oldReceipt],[6,'out',followUp]] as const) {
    if (channel === 'whatsapp') {
      await wa(sec, body, dir)
      if (dir === 'in') {
        const raw = { id: '2', from: person, type: 'text', text: {body}, _inbox: {contentSource: 'webhook'},
          ...(quoted ? {context: {id: '1', from: '23055555000'}} : {}) }
        await pg.query("update whatsapp_messages set raw=$1 where id='2'", [JSON.stringify(raw)])
      }
    } else {
      const raw = { sender: {id: person}, message: {mid: '2', text: body, ...(quoted ? {reply_to: {mid: '1'}} : {})} }
      await pg.query('insert into messenger_messages values ($1,$2,$3,$4,$5,$6,null,$7)',
        [pageId, person, String(sec), dir, body, when(sec), dir === 'in' ? JSON.stringify(raw) : null])
    }
  }
  return async () => channel === 'whatsapp' ? result(whatsapp(followUp.slice(0,200), 6, false)) :
    (await withRecruitmentOwnership('messenger', [{
      ...messenger, updatedTime: when(6), lastFromCustomer: false, snapshotMid: '6', snippet: followUp,
    }]))[0]
}

it.each(['whatsapp','messenger'] as const)('recognises the verified legacy form follow-up only while it is latest on %s', async channel => {
  const read = await oldFormFollowUp(channel, true)
  expect(await read()).toMatchObject({recruitment: true, recruitmentAnswered: true, lastFromCustomer: false})
  if (channel === 'whatsapp') {
    await wa(8, 'Where is my order?')
    expect((await result(whatsapp('Where is my order?', 8))).recruitment).toBeUndefined()
  } else {
    await pg.exec("update messenger_messages set raw=jsonb_set(raw,'{message,reply_to,mid}','\"other\"') where mid='2'")
  }
  expect((await read()).recruitmentAnswered).toBeUndefined()
})

it('accepts a tracked intake question after an unquoted application but keeps stale snapshots visible', async () => {
  const read = await oldFormFollowUp('whatsapp', false, question)
  expect((await read()).recruitmentAnswered).toBe(true)
  expect((await result(whatsapp('Different', 6, false))).recruitmentAnswered).toBeUndefined()
  expect((await result(whatsapp(question, 7, false))).recruitmentAnswered).toBeUndefined()
})

it.each([
  "delete from recruitment.turns where outbound_id='6'",
  "update recruitment.turns set inbound_id='followup:other' where outbound_id='6'",
  "update recruitment.turns set status='unknown' where outbound_id='6'",
  "update recruitment.turns set status='failed' where outbound_id='3'",
  "update recruitment.turns set body='another question' where outbound_id='6'",
  "update recruitment.turns set reason='Check with staff' where outbound_id='6'",
  "update recruitment.turns set received=received+interval '1 sec' where outbound_id='6'",
  "update recruitment.turns set claimed=null where outbound_id='6'",
  "update recruitment.turns set channel='messenger' where outbound_id='6'",
  "update recruitment.turns set restricted=true where outbound_id='3'",
  "update recruitment.turns set reply='Different text' where outbound_id='6'",
  "update recruitment.applicants set owner_id=gen_random_uuid()",
  "update whatsapp_messages set status='failed' where id='3'",
  "update whatsapp_messages set status='pending' where id='3'",
  "update whatsapp_messages set status='failed' where id='6'",
  "update whatsapp_messages set status='pending' where id='6'",
  "update whatsapp_messages set status='failed' where id='1'",
  "update whatsapp_messages set raw='{}' where id='2'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"other\"') where id='2'",
  "update whatsapp_messages set body='Ordinary staff note' where id='1'",
  "update whatsapp_messages set created_at=created_at+interval '3 sec' where id='3'",
  "update whatsapp_messages set raw='{\"imported\":true}' where id='6'",
])('keeps an unverified extra outbound visible after %s', async sql => {
  const read = await oldFormFollowUp('whatsapp', true)
  await pg.exec(sql)
  expect((await read()).recruitmentAnswered).toBeUndefined()
})

it.each(['sent','failed'])('rechecks intervening %s native activity even when omitted from WhatsApp snapshots', async status => {
  const read = await oldFormFollowUp('whatsapp', true)
  await wa(5, 'Another reply', 'out', 'text', status)
  expect((await read()).recruitmentAnswered).toBeUndefined()
})

it.each(['Noted', 'Your AI agent transferred this chat to you.', 'Please change your order'])(
  'never accepts a courtesy, system note or sales message as an application follow-up (%s)', async text => {
    const read = await oldFormFollowUp('whatsapp', true, text)
    expect((await read()).recruitmentAnswered).toBeUndefined()
  })

it('keeps ordinary ownership working if extra history is unavailable', async () => {
  await oldFormFollowUp('whatsapp', true)
  const ordinary = await incoming(job)
  const legacy = whatsapp(offer.slice(0, 200), 6, false)
  const reader = { query: vi.fn(async (sql: string, args: unknown[]) => {
    if (sql.includes('unnest($1::uuid[])')) throw new Error('offline')
    return pg.query(sql, args)
  }) }
  const rows = await withRecruitmentOwnership('whatsapp', [legacy, ordinary], reader as unknown as Client)
  expect(reader.query).toHaveBeenCalledTimes(2)
  expect(rows).toEqual([legacy, { ...ordinary, recruitment: true }])
})


it.each(['I want 2', 'Can I have two of these?', '2 pcs', 'x2', 'How much for both?', 'How much is this?',
  'Hi, I need 2 please.', 'Je voudrais deux', 'Mo bizin 2 svp'])(
  'flags an unanswered purchase cue for humans without admitting the applicant to the Sales AI queue · %s', async text => {
    await wa(1, job)
    await claim(1, job)
    await wa(2, question, 'out')
    await pg.query("update recruitment.turns set status='sent', outbound_id='2', reply=$1", [question])
    await wa(3, text)
    await claim(3, text)
    const current = whatsapp(text, 3)
    const marked = await result(current)
    expect(marked).toEqual({ ...current, recruitment: true, recruitmentCustomerReview: true })
    const queue = (contact: typeof current) => queueThreads({
      whatsapp: { contacts: [contact] }, messenger: {}, comments: {}, marks: {}, stars: {},
    }, Date.parse(when(4)))
    expect(queue(current)).toHaveLength(1)
    expect(queue(marked)).toHaveLength(0)
    expect(leadWaiting24h(fromWhatsApp(marked), Date.parse(when(4)))).toBe(true)
    expect(privateRecruitmentWaiting(fromWhatsApp(marked))).toBe(false)
  })

it('checks the entire current Messenger burst, including a short purchase request before a new job message', async () => {
  for (const [i, text] of [question, 'I want 2', job, 'Thanks'].entries()) {
    await pg.query("insert into messenger_messages values ($1,$2,$3,$4,$5,$6,null)",
      [pageId, person, String(i), i === 0 ? 'out' : 'in', text, when(i)])
    if (i > 0) await claim(i, text, false, 'messenger')
  }
  const row = { ...messenger, id: 'thread', updatedTime: when(3), snippet: 'Thanks' }
  const [marked] = await withRecruitmentOwnership('messenger', [row])
  expect(marked).toEqual({ ...row, recruitment: true, recruitmentCustomerReview: true })
  expect(leadWaiting24h(fromMessenger(marked), Date.parse(when(4)))).toBe(true)
  expect(privateRecruitmentWaiting(fromMessenger(marked))).toBe(false)
  expect(queueThreads({ messenger: { conversations: [marked] }, whatsapp: {}, comments: {}, marks: {}, stars: {} },
    Date.parse(when(4)))).toEqual([])
  await pg.exec("update recruitment.turns set resolved=true where inbound_id='1'")
  expect(await withRecruitmentOwnership('messenger', [row])).toEqual([{ ...row, recruitment: true }])
})

it.each(['I want 2 shifts', 'I have 2 cars', 'Can I come at 2?', 'I need 2 days', 'I want to apply',
  'How much do you pay?', 'How much per delivery?', 'I want 2:30 pm', 'Yes', 'Full time', '2'])(
  'keeps normal applicant answers and interview questions in Recruitment · %s', async text => {
    await wa(1, text)
    await claim(1, text)
    expect(await result(whatsapp(text))).toEqual({ ...whatsapp(text), recruitment: true })
  })

it('does not promote an old, unclaimed or stale purchase hint to a new ownership decision', async () => {
  await wa(1, 'I want 2')
  const row = whatsapp('I want 2')
  expect(await result(row)).toEqual(row)
  await claim(1, 'I want 2')
  await wa(2, 'Which item?', 'out')
  await wa(3, job)
  await claim(3, job)
  expect(await result(row)).toEqual(row)
  expect(await result(whatsapp(job,3))).toEqual({ ...whatsapp(job,3), recruitment:true })
  await wa(4, 'I want to buy a fan')
  await claim(4, 'I want to buy a fan')
  expect(await result(whatsapp('I want to buy a fan',4))).toEqual(whatsapp('I want to buy a fan',4))
})

it.each(['Apply now', 'Hello, I want to apply now', 'Can I apply now as a delivery rider?'])(
  'shows the current registered WhatsApp opening only in private Recruitment, before and after scanning · %s', async text => {
    const row=await incoming(text,'registered')
    async function verify() {
      const item=await result(row)
      expect(item).toEqual({...row,recruitment:true})
      const thread=fromWhatsApp(item)
      expect(privateRecruitmentWaiting(thread)).toBe(true)
      expect(leadWaiting24h(thread)).toBe(false)
    }
    await verify()
    await pg.query(`insert into recruitment.applicants (business,channel,contact,name)
      values ('MBM','whatsapp',$1,'Example')`,[unscanned])
    await pg.query(`insert into recruitment.turns (channel, inbound_id, applicant_id, received, body)
      select channel,'new',id,$1,$2 from recruitment.applicants where contact=$3`,[row.lastMessageAt,text,unscanned])
    await verify()
    await pg.exec(`update whatsapp_messages set raw = raw - 'referral', ad_id = null`)
    const uncertain=fromWhatsApp(await result(row))
    expect(leadWaiting24h(uncertain)).toBe(true)
    expect(privateRecruitmentWaiting(uncertain)).toBe(false)
  })

it.each([['Apply now',undefined], ['Apply now','product'], ['Interested for rider helmet',undefined],
  ['Interested for rider, I also need to cancel an order',undefined], ['Apply now for a discount','registered']])(
  'keeps unverified buttons and mixed requests in Leads · %s / %s', async (text,source) => {
    expect(await list(await incoming(text,source))).toBeUndefined()
  })

it.each(['Interested for rider', 'Hello, any job vacancies?', 'Mo interese pou travay kouma livreur'])(
  'recognises an unambiguous direct application without ad metadata · %s', async text => {
    const row=await incoming(text)
    expect(await list(row)).toBe(true)
    await pg.query(`insert into whatsapp_messages values
      ($1,$2,'other','in','How much is the wallet?',now()-interval '1 minute','text',null)`,[phoneNumberId,unscanned])
    expect(await list(row)).toBeUndefined()
  })

it('accepts empty Messenger attachment lists but never a conflicting referral, recipient, deletion or media', async () => {
  const text='Apply now'
  const row=await incoming(text)
  const raw={sender:{id:unscanned},recipient:{id:pageId},message:{mid:'m',text,attachments:[],referral:{ad_id:'registered'}}}
  await pg.query(`insert into messenger_messages values ($1,$2,'m','in',$3,$4,'{"data":[]}', $5)`,
    [pageId,unscanned,text,row.lastMessageAt,JSON.stringify(raw)])
  const msg={...messenger,id:'thread',customer:{id:unscanned},snippet:text,updatedTime:row.lastMessageAt}
  const read=async()=>fromMessenger((await withRecruitmentOwnership('messenger',[msg]))[0])
  expect(privateRecruitmentWaiting(await read())).toBe(true)
  expect(leadWaiting24h(await read())).toBe(false)
  for (const change of [{recipient:{id:'wrong'}}, {referral:{ad_id:'other'}}, {message:{...raw.message,is_deleted:true}},
    {message:{...raw.message,attachments:[{type:'photo'}]}}]) {
    await pg.query("update messenger_messages set raw=$1",[JSON.stringify({...raw,...change})])
    expect(leadWaiting24h(await read())).toBe(true)
  }
})

async function adReviewFixture() {
  const text='Apply now'
  await pg.exec(`update recruitment.control set settings='{"adIds":["111"]}'`)
  await wa(1,text)
  await pg.query("update whatsapp_messages set status=null,ad_id='111',raw=$1 where id='1'", [
    {id:'1',from:person,type:'text',text:{body:text},referral:{source_type:'ad',source_id:'111'},_inbox:{contentSource:'webhook'}}])
}

async function reviewMessage(body:string,kind='text',extra:Record<string,unknown>={},n=3) {
  await wa(n,body,'in',kind)
  await pg.query('update whatsapp_messages set status=null, raw=$1 where id=$2', [
    {type:kind,id:String(n),from:person,...(kind==='text'?{text:{body}}:{}),_inbox:{contentSource:'webhook'},...extra},String(n)])
  return whatsapp(body || '['+kind+']',n)
}

it.each(['Yes','How much do you pay?','What are the shifts?','Do you have a company vehicle?','Can I get more info on this?'])(
  'adds only a review hint to a verified ad exchange, without claiming it · %s',async text=>{
    await adReviewFixture()
    const row=await reviewMessage(text)
    expect(await result(row)).toEqual({...row,jobAdReview:true})
    for(const stale of [{...row,lastSnippet:'Other'},{...row,lastMessageAt:when(1)},{...row,lastFromCustomer:false},
      {...row,phoneNumberId:B.destockage.phoneNumberId},{...row,waId:'23051111999'}])
      expect(await result(stale)).toEqual(stale)
  })
it.each(['I have a valid driving licence','Can I get more info about the delivery driver job?','Replying to your rider application'])(
  'distinguishes an exact confirmed employment follow-up from an unclaimed message · %s',async text=>{
    await adReviewFixture()
    const row=await reviewMessage(text)
    expect(await result(row)).toEqual({...row,jobAdReview:true})
    await claim(3,text)
    expect(await result(row)).toEqual({...row,jobAdFollowup:true})
    await claim(1,'Apply now')
    expect(await result(row)).toEqual({...row,recruitment:true})
  })
it('requires a registered webhook for an older unclaimed opening',async()=>{
  await adReviewFixture()
  const row=whatsapp('Apply now')
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  await pg.exec("update recruitment.control set settings='{}'")
  expect(await result(row)).toEqual(row)
})
it.each(['Stop','not interested','I want one','Can I buy this?','When is my delivery?','Where is my order?',
  'I need a refund','It is broken','Can I apply as a rider and return this?', 'I have a driving licence and need a wallet',
  'Price?', 'How much?', 'I want to cancel','My customer is waiting','Do not reply'])(
  'keeps a sales, opt-out or uncertain message in customer review even before another short line · %s',async text=>{
    await adReviewFixture()
    const first=await reviewMessage(text,'text',{},2)
    expect(await result(first)).toEqual(first)
    const row=await reviewMessage('Okay')
    expect(await result(row)).toEqual(row)
  })
it.each([
  "update whatsapp_messages set ad_id='product' where id='1'",
  "update whatsapp_messages set ad_id='product' where id='3'",
  "update whatsapp_messages set ad_id=null where id='1'",
  "update whatsapp_messages set wa_id='other' where id='1'",
  "update whatsapp_messages set phone_number_id='other' where id='1'",
  "update whatsapp_messages set created_at=created_at-interval '24 hours' where id='1'",
  "update whatsapp_messages set raw=raw||'{\"imported\":true}' where id='3'",
  "update whatsapp_messages set raw=raw||'{\"from\":\"other\"}' where id='3'",
  "update whatsapp_messages set raw=raw||'{\"image\":{}}' where id='3'",
  "update whatsapp_messages set raw=raw||'{\"text\":{\"body\":\"Stop\"}}' where id='3'",
])('drops the display hint on absent evidence or competing sources · %#',async sql=>{
  await adReviewFixture()
  const row=await reviewMessage('Yes')
  await pg.exec(sql)
  expect(await result(row)).toEqual(row)
})
it('rejects restricted applications and preceding sales',async()=>{
  await adReviewFixture()
  const row=await reviewMessage('Yes')
  await wa(0,'Price?')
  expect(await result(row)).toEqual(row)
  await pg.exec("delete from whatsapp_messages where id='0'")
  await claim(1,'[Recruitment and customer enquiry]',true)
  expect(await result(row)).toEqual(row)
})
it.each(['reaction','edit','revoke','quote'])('checks the exact linked %s while preserving existing context', async kind=>{
  await adReviewFixture()
  await claim(1,'Apply now')
  await wa(2,question,'out')
  await pg.query("update recruitment.turns set status='sent', outbound_id='2',reply=$1",[question])
  const row=kind==='quote'?await reviewMessage('Yes','text',{context:{id:'2'}}):
    await reviewMessage('',kind,kind==='reaction'?{reaction:{message_id:'2',emoji:'👍'}}:
      kind==='edit'?{edit:{original_message_id:'1',message:{type:'text',text:{body:'Full time'}}}}:
        {revoke:{original_message_id:'1'}})
  if(kind!=='quote') await claim(3,'[Attachment]')
  const visible=kind==='quote'?row:{...row,recruitmentContext:true}
  expect(await result(row)).toEqual({...visible,jobAdReview:true})
  if(kind==='edit'){
    await pg.exec(`update whatsapp_messages set raw=jsonb_set(raw,'{edit,message,text,body}','"My order"') where id='3'`)
    expect(await result(row)).toEqual(visible)
  }
  await pg.exec("update whatsapp_messages set raw='{}' where id='3'")
  expect(await result(row)).toEqual(visible)
})
it.each(['Yes, I have my own motorcycle and a valid driving licence','I can work full time on weekdays'])(
  'recognises earlier typed details only after the matching reply has been verified · %s',async text=>{
    await adReviewFixture()
    await claim(1,'Apply now')
    await reviewMessage(text,'text',{},2)
    await claim(2,text)
    await wa(3,question,'out')
    await pg.query("update recruitment.turns set status='sent', outbound_id='3',reply=$1 where inbound_id='2'",[question])
    const row=await reviewMessage('How much do you pay?','text',{},4)
    expect(await result(row)).toEqual({...row,jobAdReview:true})
    await pg.query("update whatsapp_messages set body='Other reply' where id='3'")
    expect(await result(row)).toEqual(row)
  })
it.each(['My order is late. I have a driving licence','I would like to apply for the job and buy a wallet','Refund for my car please','Do not contact me about this job'])(
  'keeps earlier customer issues and protected exchanges visible · %s',async text=>{
    await adReviewFixture()
    await claim(1,'Apply now')
    await reviewMessage(text,'text',{},2)
    await claim(2,text)
    await wa(3,question,'out')
    await pg.query("update recruitment.turns set status='sent', outbound_id='3',reply=$1 where inbound_id='2'",[question])
    const row=await reviewMessage('How much do you pay?','text',{},4)
    expect(await result(row)).toEqual(row)
  })

// These are display tests only. The source ad is missing or too far back,
// and a reply to a tracked Recruitment prompt needs a visible destination.
async function trackedPrompt(body = 'Thanks for the details. Do you have a valid driving licence?') {
  await wa(1,job)
  await claim(1,job)
  await wa(2,body,'out','text','read')
  await pg.query("update recruitment.turns set status='sent', outbound_id='2', reply=$1, sent_at=$2 where inbound_id='1'",[body,when(2)])
}
async function trackedReaction(n:number, target='2') {
  const row=await reviewMessage('','reaction',{reaction:{message_id:target,emoji:'👍'}},n)
  await claim(n,'[Attachment]')
  return row
}
it.each(['Yes','Centre','Thank you... 🖤','Yes 10 years plus','If possible','What are the shifts?'])(
  'preserves ownership for a verified reply and leaves an unclaimed quote alone · %s',async text=>{
    await trackedPrompt()
    const row=await reviewMessage(text,'text',{context:{id:'2'}})
    await claim(3,text)
    // A clean, already owned exchange keeps the normal Recruitment path.
    expect(await result(row)).toEqual({...row,recruitment:true})
    await pg.query("delete from recruitment.turns where inbound_id='3'")
    expect(await result(row)).toEqual(row)
  })
it('keeps a separate recorded reaction visible without interpreting it as a confirmed appointment',async()=>{
  await trackedPrompt('Thanks, your rider interview is confirmed for Tuesday.')
  await trackedReaction(3)
  const row=await trackedReaction(4)
  const snapshot=await result(row)
  expect(snapshot).toEqual({...row,recruitmentContext:true,jobAdReview:true})
  const thread=fromWhatsApp(snapshot)
  expect(leadWaiting24h(thread,Date.parse(when(5)))).toBe(false)
  expect(privateRecruitmentWaiting(thread)).toBe(false)
  expect(thread.recruitment).toBeUndefined()
  expect(thread.recruitmentAnswered).toBeUndefined()
  const counts=await pg.query("select count(*)::int as n from recruitment.turns where status='sent'")
  expect(counts.rows).toEqual([{n:1}])
})
it('sorts the question even after an earlier reaction and an old ad lost from history',async()=>{
  await trackedPrompt()
  await trackedReaction(3)
  const row=await reviewMessage('I have a valid driving licence','text',{},4)
  await claim(4,'I have a valid driving licence')
  expect(await result(row)).toEqual({...row,jobAdFollowup:true})
  await pg.query("update recruitment.turns set status='unknown' where inbound_id='4'")
  expect(await result(row)).toEqual({...row,jobAdReview:true})
})
it('keeps a verified edit on the work answer in checks and a changed product question in customer replies',async()=>{
  await trackedPrompt()
  await reviewMessage('Full time','text',{},3)
  await claim(3,'Full time')
  const row=await reviewMessage('','edit',{edit:{original_message_id:'3',message:{type:'text',text:{body:'Part time work. My driving license is valid'}}}},4)
  await claim(4,'[Attachment]')
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  await pg.exec('update whatsapp_messages set raw=jsonb_set(raw,\'{edit,message,text,body}\',\'"Where is my order?"\') where id=\'4\'')
  expect(await result(row)).toEqual(row)
})
it.each([
  "update whatsapp_messages set status='sent' where id='2'",
  "update whatsapp_messages set raw='{\"_inbox\":{\"receipts\":{\"failed\":true}}}' where id='2'",
  "update whatsapp_messages set raw='{\"imported\":true}' where id='2'",
  "update whatsapp_messages set raw='{}' where id='3'",
  "update whatsapp_messages set ad_id='product' where id='3'",
  "update whatsapp_messages set raw=jsonb_set(raw,'{reaction,message_id}','\"99\"') where id='3'",
  "update whatsapp_messages set created_at=created_at-interval '1 day' where id in ('1','2')",
  "update recruitment.turns set restricted=true where inbound_id='1'",
  "update recruitment.turns set status='failed' where inbound_id='1'",
  "update recruitment.turns set resolved=true where inbound_id='3'",
  "update recruitment.turns set reply='Another reply' where inbound_id='1'",
  "update recruitment.turns set outbound_id='99' where inbound_id='1'",
])('requires consistent channel and application evidence for the latest job question · %#',async sql=>{
  await trackedPrompt()
  const row=await trackedReaction(3)
  await pg.exec(sql)
  expect((await result(row)).jobAdReview).toBeUndefined()
})
it.each(['How much for a fan?','I want 2','Do not contact me','I need a refund','Where is my order?',
  'Interested as a driver and want a wallet','The item broke','My address changed','How much?'])(
  'a later reaction does not take a customer or ambiguous exchange out of customer replies · %s',async text=>{
    await trackedPrompt()
    await reviewMessage(text)
    await claim(3,text)
    const row=await trackedReaction(4)
    expect(await result(row)).toEqual(row)
  })
it('does not route reactions to an earlier product or an unverified intervening reply',async()=>{
  await trackedPrompt()
  await wa(3,'Do you want this product?','out','text','read')
  const row=await trackedReaction(4)
  expect(await result(row)).toEqual(row)
})
it('checks a short new answer to the exact licence prompt but never uses it to book or claim',async()=>{
  const lastOutboundText='Thanks for the details. Do you have a valid driving licence?'
  await trackedPrompt(lastOutboundText)
  const row={...await reviewMessage('Yes'),lastOutboundText}
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  const stale={...row,lastOutboundText:'Your order is ready.'}
  expect(await result(stale)).toEqual(stale)
  await pg.exec("update whatsapp_messages set created_at=created_at-interval '1 millisecond' where id='3'")
  expect(await result(row)).toEqual(row)
})
it('keeps a thanks after several reactions in checks instead of closing the interview',async()=>{
  await trackedPrompt('You’re invited to a rider interview.')
  await trackedReaction(3)
  await trackedReaction(4)
  const row=await reviewMessage('Thank you... 🖤','text',{},5)
  await claim(5,'Thank you... 🖤')
  expect(await result(row)).toEqual({...row,jobAdReview:true})
})
it('does not move a generic yes following a product enquiry or a staff message',async()=>{
  await trackedPrompt('Do you want to purchase this?')
  const row=await reviewMessage('Yes')
  expect(await result(row)).toEqual(row)
  await pg.exec("update whatsapp_messages set body='Do you have your own vehicle?' where id='2'")
  expect(await result(row)).toEqual(row)
})
it.each([
  ['I’m sorry you had to ask twice. Working hours and the number of days per week haven’t been confirmed yet. Which days and hours would work for you?', 'From 17h to 21h monday to friday?', 'Rs 75 per colis delivered?\nOr Rs 75 for all colis received to deliver per day'],
  ['Thanks. I’ve noted your own transport and Nouvelle France. Do you have a valid driving licence, and are you looking for full-time or part-time work?', 'Yes driving licence ok', 'Provide me the details and price, i’ll confirm whether full time or part time'],
])('sorts an exact pay exchange for checking, preserving the uncertain send · %#', async(prompt,first,second)=>{
  await trackedPrompt(prompt)
  await reviewMessage(first)
  await claim(3,first)
  const row=await reviewMessage(second,'text',{context:{id:'2'}},4)
  await claim(4,second)
  await pg.exec("update recruitment.turns set status='unknown' where inbound_id='4'")
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  const current=await pg.query("select status from recruitment.turns where inbound_id='4'")
  expect(current.rows).toEqual([{status:'unknown'}])
  await pg.exec("update whatsapp_messages set body='How can we help?' where id='2'")
  expect(await result(row)).toEqual(row)
})

it.each(['No im asking for the work application','No, I’ve seen the post for delivery driver!'])(
  'shows an explicit correction to a product campaign without assigning sales ownership · %s',async body=>{
    const row=await reviewMessage(body,'text',{referral:{source_type:'ad',source_id:'product'}})
    await pg.exec("update whatsapp_messages set ad_id='product' where id='3'")
    expect(await result(row)).toEqual({...row,jobAdCorrection:true,jobAdFollowup:true})
    await pg.exec("update whatsapp_messages set raw=raw||'{\"imported\":true}'")
    expect(await result(row)).toEqual(row)
    await pg.exec("update whatsapp_messages set raw=raw-'imported'")
    await wa(1,'How much is this?')
    expect(await result(row)).toEqual(row)
  })

it.each(['Apply now','Interested I have a van','No im asking for the work application and a tape',
  'I need to cancel my order','I want two','How much?'])('never overrides a product with a vague or mixed message · %s',async body=>{
    const row=await reviewMessage(body,'text',{referral:{source_type:'ad',source_id:'product'}})
    await pg.exec("update whatsapp_messages set ad_id='product' where id='3'")
    expect(await result(row)).toEqual(row)
  })

it('keeps a captured WhatsApp Apply now under job checks only with a delivered job prompt and matching quote',async()=>{
  await trackedPrompt()
  const row=await reviewMessage('Apply now','text',{context:{id:'2'}})
  await claim(3,'Apply now')
  const existing={...row,recruitment:true,recruitmentCustomerReview:true}
  expect(await result(row)).toEqual({...existing,jobAdReview:true,jobAdPrompt:true})
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"other\"') where id='3'")
  expect(await result(row)).toEqual(existing)
  await pg.exec("update whatsapp_messages set raw=raw-'context' where id='3'; update whatsapp_messages set status='pending' where id='2'")
  expect(await result(row)).toEqual(existing)
})

async function messengerBurst(body:string,ad='registered') {
  await pg.exec(`update recruitment.control set settings='{"adIds":["registered"]}'`)
  const raw=(id:string,text:string)=>({sender:{id:person},recipient:{id:pageId},message:{mid:id,text}})
  const greeting='Hello! Can I get more info on this?'
  await pg.query(`insert into messenger_messages values ($1,$2,'1','in',$3,$4,null,$5), ($1,$2,'2','in',$6,$7,null,$8)`,
    [pageId,person,greeting,when(1),{...raw('1',greeting),referral:{ad_id:ad}},body,when(2),raw('2',body)])
  await claim(2,body,false,'messenger')
  const row={...messenger,updatedTime:when(2),snippet:body,snapshotMid:'2'}
  return {row,read:async()=> (await withRecruitmentOwnership('messenger',[row]))[0]}
}
it.each(['Apply now','Interested I have a van','How much do you pay?'])(
  'checks a captured Messenger reply against the registered referral of the same burst · %s',async text=>{
    const {read,row}=await messengerBurst(text)
    expect(await read()).toEqual({...row,jobAdReview:true})
    await pg.exec("update messenger_messages set raw=jsonb_set(raw,'{recipient,id}','\"other\"') where mid='2'")
    expect(await read()).toEqual(row)
  })
it.each(['I want one','When can I get my order?','Can I apply for a job and get the price?', 'Stop','How much?'])(
  'a Messenger job referral cannot override a product, complaint or opt-out · %s',async text=>{
    const {read,row}=await messengerBurst(text)
    expect(await read()).toEqual(row)
  })
it('verifies an explicit Messenger correction against sender, page, text and original referral',async()=>{
  const body='No im asking for the work application'
  const {read,row}=await messengerBurst(body,'product')
  await pg.exec("delete from messenger_messages where mid='1'; update messenger_messages set raw=raw||'{\"referral\":{\"ad_id\":\"product\"}}'")
  expect(await read()).toMatchObject({...row,jobAdCorrection:true,jobAdFollowup:true})
  await pg.exec("update messenger_messages set raw=jsonb_set(raw,'{message,text}','\"price?\"')")
  expect((await read()).jobAdCorrection).toBeUndefined()
})

it('reuses the overview closing evidence for an exact courtesy only and reopens on a question',async()=>{
  const body='What about fuel?', answer='I don’t have confirmed details about fuel yet.'
  const input=async(n:number,text:string)=>{
    const row=await reviewMessage(text,'text',{timestamp:String(Date.parse(when(n))/1000)},n)
    await claim(n,text)
    return row
  }
  await input(1,body)
  await wa(2,answer,'out','text','read')
  await pg.query("update recruitment.turns set status='sent',claimed=received+interval '1 ms',sent_at=$1,reply=$2,outbound_id='2'",[when(2),answer])
  await pg.exec("update whatsapp_messages set raw='{}' where id='2'")
  const row=await input(3,'Thanks a lot!')
  vi.useFakeTimers({toFake:['Date']})
  vi.setSystemTime(new Date(when(8)))
  try {
    expect(await result(row)).toEqual({...row,recruitment:true,jobAdFinished:true})
    await pg.exec("update whatsapp_messages set status='failed' where id='2'")
    expect((await result(row)).jobAdFinished).toBeUndefined()
    await pg.exec("update whatsapp_messages set status='read' where id='2'")
    expect((await result(await input(4,'Thanks, what about shifts?'))).jobAdFinished).toBeUndefined()
  } finally { vi.useRealTimers() }
})

// An unclaimed opening can be older than the scanner grace period. Exercise
// the same native lookup, channel conversion and list selectors as Lead Desk.
async function storedOpening(channel:'whatsapp'|'messenger',body:string,source?:string) {
  const at=new Date(Date.now()-45*60000).toISOString()
  await pg.exec(`update recruitment.control set settings='{"adIds":["registered"]}',
    installed_at=now()-interval '1 day',last_scan=now()`)
  const whatsappRow={...whatsapp(body),waId:unscanned,lastMessageAt:at}
  const messengerRow={...messenger,id:'thread',customer:{id:unscanned},updatedTime:at,snippet:body,snapshotMid:'stored'}
  if (channel==='whatsapp') {
    const raw={id:'stored',from:unscanned,type:'text',text:{body},_inbox:{contentSource:'webhook'},
      ...(source ? {referral:{source_id:source,source_type:'ad'}} : {})}
    await pg.query(`insert into whatsapp_messages values ($1,$2,'stored','in',$3,$4,'text',null,$5,$6)`,
      [phoneNumberId,unscanned,body,at,source??null,raw])
  } else {
    const raw={sender:{id:unscanned},recipient:{id:pageId},message:{mid:'stored',text:body},
      ...(source ? {referral:{ad_id:source}} : {})}
    await pg.query(`insert into messenger_messages values ($1,$2,'stored','in',$3,$4,null,$5)`,[pageId,unscanned,body,at,raw])
  }
  return {
    read:async()=>channel==='whatsapp'
      ? fromWhatsApp((await withRecruitmentOwnership(channel,[whatsappRow]))[0])
      : fromMessenger((await withRecruitmentOwnership(channel,[messengerRow]))[0]),
    register:async(restricted=false)=>{
      await pg.query(`insert into recruitment.applicants(business,channel,contact,name)
        values ('MBM',$1,$2,'Example')`,[channel,unscanned])
      await pg.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,restricted)
        select channel,'stored',id,$1,$2,$3 from recruitment.applicants where contact=$4`,[at,body,restricted,unscanned])
    },
  }
}

for (const channel of ['messenger','whatsapp'] as const) {
  it.each(['Interested for delivery have own car','I want to apply for a delivery job','Interested for rider'])(
    'shows an older direct private application without an ad, with and without a captured form · '+channel+' · %s',async text=>{
      const {read,register}=await storedOpening(channel,text)
      const check=async()=>{
        const thread=await read()
        expect(privateRecruitmentWaiting(thread)).toBe(true)
        expect(leadWaiting24h(thread)).toBe(false)
        expect(thread.recruitmentAnswered).not.toBe(true)
        expect(thread.jobAdFinished).toBeUndefined()
        expect(newestConversations([thread],'recruitment')).toEqual([thread])
        expect(newestConversations([thread],'needs-reply-24h')).toEqual([])
        expect(newestConversations([thread],'all')).toEqual([thread])
        return thread
      }
      const hint=await check()
      expect(hint.jobAdFollowup).toBe(true)
      expect(hint.recruitment).toBeUndefined()
      expect((await pg.query('select inbound_id from recruitment.turns')).rows).toEqual([])
      await register()
      expect((await check()).recruitment).toBe(true)
    })

  it.each(['I am interested. I have my own car. Thanks.', 'Am interested I have my own car',
    'Hi....you are looking for delivery....', 'Part time delivery service'])(
    'shows a first work enquiry without an ad in checks only · '+channel+' · %s',async text=>{
      const {read}=await storedOpening(channel,text)
      const thread=await read()
      expect(thread.jobAdReview).toBe(true)
      expect(thread.recruitment).toBeUndefined()
      expect(thread.recruitmentAnswered).not.toBe(true)
      expect(leadWaiting24h(thread)).toBe(false)
      expect(newestConversations([thread],'job-review')).toEqual([thread])
      expect((await pg.query('select inbound_id from recruitment.turns')).rows).toEqual([])
    })

  it.each(['Part time','Hi.please inbox.Have my own car.thanks','Full-time','I have my own motorcycle','Apply now'])(
    'keeps a verified older ad opening visible in checks until Recruitment captures it · '+channel+' · %s',async text=>{
      const {read,register}=await storedOpening(channel,text,'registered')
      const hint=await read()
      expect(hint.jobAdReview).toBe(true)
      expect(hint.recruitment).toBeUndefined()
      expect(newestConversations([hint],'job-review')).toEqual([hint])
      expect(leadWaiting24h(hint)).toBe(false)
      expect(privateRecruitmentWaiting(hint)).toBe(false)
      await register()
      const captured=await read()
      expect(privateRecruitmentWaiting(captured)).toBe(true)
      expect(captured.recruitmentAnswered).not.toBe(true)
    })

  it.each([
    ['Part time',undefined],['Hi.please inbox.Have my own car.thanks','product'],
    ['Hi.please inbox.Have my own car.thanks',undefined],['I am interested',undefined],
    ['I am interested in the fan. I have my own car',undefined],['Valid driving licence',undefined],
    ['Am interested I have my own car','product'],['For delivery driver',undefined],
    ['Interested for delivery of the fan. I have my own car','registered'],
    ['Interested for delivery have own car. Cancel my order','registered'],
    ['Part-time and 2 wallets please','registered'],['Delivery to my workplace?','registered'],
    ['I work part time. When will my order arrive?','registered'],
    ['How much for delivery?','registered'],['I want to apply. Stop calling me','registered'],
  ])('keeps a product, mixed or uncertain request visible with customers · '+channel+' · %s',async(text,source)=>{
    const {read}=await storedOpening(channel,text,source)
    const thread=await read()
    expect(leadWaiting24h(thread)).toBe(true)
    expect(privateRecruitmentWaiting(thread)).toBe(false)
    expect(thread.jobAdReview).toBeUndefined()
  })

  it('retains an earlier customer question in a burst and respects a restricted turn · '+channel,async()=>{
    const {read,register}=await storedOpening(channel,'Interested for delivery have own car')
    const table=channel==='messenger'?'messenger_messages':'whatsapp_messages'
    const key=channel==='messenger'?'mid':'id'
    if (channel==='messenger') await pg.exec(`insert into messenger_messages
      select page_id,psid,'before','in','Where is my order?',created_at-interval '1 second',null,null from messenger_messages`)
    else await pg.exec(`insert into whatsapp_messages
      select phone_number_id,wa_id,'before','in','Where is my order?',created_at-interval '1 second','text',null,null,null from whatsapp_messages`)
    expect(leadWaiting24h(await read())).toBe(true)
    await pg.exec(`delete from ${table} where ${key}='before'`)
    await register(true)
    expect(leadWaiting24h(await read())).toBe(true)
  })
}

it.each(['Part time','Hi.please inbox.Have my own car.thanks'])(
  'retains ad evidence on an earlier opening in the same unanswered burst · %s',async body=>{
    const {read}=await storedOpening('whatsapp',body)
    const ad={id:'first',from:unscanned,type:'text',text:{body:'Apply now'},_inbox:{contentSource:'webhook'},
      referral:{source_id:'registered',source_type:'ad'}}
    await pg.query(`insert into whatsapp_messages select phone_number_id,wa_id,'first','in','Apply now',
      created_at-interval '1 minute','text',null,'registered',$1 from whatsapp_messages`,[ad])
    expect((await read()).jobAdReview).toBe(true)
    await pg.exec("update whatsapp_messages set raw=raw-'referral' where id='first'")
    expect(leadWaiting24h(await read())).toBe(true)
  })

it('keeps an untouched older application eligible for its display hint, never an altered or forwarded one',async()=>{
  const {read}=await storedOpening('whatsapp','Interested for delivery have own car')
  for (const patch of [{_inbox:{contentSource:'other'}}, {text:{body:'Other request'}},
    {context:{forwarded:true}}, {image:{id:'attachment'}}, {imported:true}, {from:'other person'}]) {
    const raw={id:'stored',from:unscanned,type:'text',text:{body:'Interested for delivery have own car'},_inbox:{contentSource:'webhook'}}
    await pg.query("update whatsapp_messages set raw=$1 where id='stored'",[{...raw,...patch}])
    expect(leadWaiting24h(await read())).toBe(true)
    await pg.query("update whatsapp_messages set raw=$1 where id='stored'",[raw])
    expect(privateRecruitmentWaiting(await read())).toBe(true)
  }
})

const applicationReceiptText='Thanks, we’ve received your application here in the chat. I’ve noted that you’re looking for full-time work.\n\nYou’re invited to a rider interview on Tuesday.'
const areasPrompt='Thanks, your rider interview is confirmed for Tuesday, 29 December 2026, 10:00–12:00.\nOffice\n\nWhere would you prefer to work? If you like, choose one or more of the following areas – North, Centre, West, South or East.'
const afterAd={product:'APPLY NOW',productId:null,latestAdId:'111',latestAdAt:when(1)}
async function jobReplies(previous:string,messages:string[]) {
  await adReviewFixture()
  await wa(2,previous,'out','text','read')
  let row=whatsapp()
  for(const [i,body] of messages.entries()) {
    if (body==='[revoke]') row=await reviewMessage('','revoke',{revoke:{original_message_id:String(i+2)}},i+3)
    else row=await reviewMessage(body,'text',{},i+3)
  }
  return {...row,...afterAd,lastOutboundText:previous}
}
const carFirst='But I prefer to buy my car first then we can fixed an appointment please'
it.each<[string,string[]]>([
  [applicationReceiptText,['Ok I will let you know',carFirst]],
  [areasPrompt,['Plaine Wilhems','Rose Hill Quatre Bornes','Eben','If possible issible','[revoke]','If possible']],
  [areasPrompt,['Central','[revoke]','Centre']],
  ['Will get back to you',['Okay']],
  ['Will get back to you',['Let me know if i can start as soon as possible']],
  ['Full timers only',['Ok, thank u']],
  ['Full time only',['Ahh ok']],
  ['Thanks for the details. Do you have a valid driving licence?',['Yes 10 years plus']],
  ['I’m sorry you had to ask twice. Working hours and the number of days per week haven’t been confirmed yet. Which days and hours would work for you?',
    ['From 17h to 21h monday to friday?', 'Rs 75 per colis delivered? Or Rs 75 for all colis received to deliver per day']],
])('keeps an ad follow-up waiting in job checks without inventing a reply or consent · %#',async(previous,body)=>{
  const row=await jobReplies(previous,body)
  const snapshot=await result(row)
  expect(snapshot).toEqual({...row,jobAdReview:true})
  const thread=fromWhatsApp(snapshot)
  expect(newestConversations([thread],'job-review',Date.parse(when(20)))).toEqual([thread])
  expect(leadWaiting24h(thread,Date.parse(when(20)))).toBe(false)
  expect((await pg.query('select * from recruitment.turns')).rows).toHaveLength(0)
})
it.each<[string,string[]]>([
  [applicationReceiptText,[carFirst+' and a wallet']],
  [applicationReceiptText,['Where is my order?',carFirst]],
  [applicationReceiptText,['I want to buy a fan','[revoke]',carFirst]],
  [areasPrompt,['Please deliver to my workplace','Centre']],
  [areasPrompt,['I want two','If possible']],
  [areasPrompt,['Stop','If possible']],
  [areasPrompt,['I want to cancel', 'Plaine Wilhems']],
  ['Would you like to order one?',['If possible']],
  ['Your order is confirmed for tomorrow.',['?']],
  ['Will get back to you',['I want my money back','Okay']],
  ['Yes',['Ok']],
  ['Full time only',['Where is my parcel?']],
])('a customer request anywhere in the current exchange stays visible · %#',async(previous,body)=>{
  const row=await jobReplies(previous,body)
  expect(await result(row)).toEqual(row)
})
it('requires current original source evidence, exact reply and no takeover for the extra review path',async()=>{
  const row=await jobReplies(applicationReceiptText,[carFirst])
  for (const edit of [{latestAdId:'other'}, {latestAdAt:when(0)}, {latestAdAt:when(4)}, {product:'Fan'}, {productId:'sku'},
    {lastOutboundText:'Your order is ready'}, {orderOnFileAt:when(2)}, {lastSnippet:'If possible'}]){
    const input={...row,...edit}
    expect(await result(input)).toEqual(input)
  }
  await pg.exec("update recruitment.applicants set owner_name='Agent'")
  try { expect(await result(row)).toEqual(row) }
  finally { await pg.exec("update recruitment.applicants set owner_name=null") }
  await pg.exec("update whatsapp_messages set raw=raw-'referral' where id='1'")
  expect(await result(row)).toEqual(row)
})
it('a new registered greeting after an old product offer needs a check even on a merged placeholder',async()=>{
  const body='Hello! Can I get more info on this?'
  const previous='Would you like to order the fan?'
  await wa(1,previous,'out','text','read')
  await pg.exec('update recruitment.control set settings=\'{"adIds":["111"]}\'')
  const raw={type:'unsupported',id:'2',from:person,text:{body},timestamp:String(Date.parse(when(2))/1000),
    _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false},
    unsupported:{type:'unknown',raw_type:'unknown'},errors:[{code:131060}],referral:{source_type:'post',source_id:'111'}}
  await wa(2,body,'in','unsupported')
  await pg.query("update whatsapp_messages set status=null,ad_id='111',raw=$1 where id='2'",[raw])
  const row={...whatsapp(body,2),...afterAd,latestAdAt:when(2),lastOutboundText:previous}
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  await pg.exec("update whatsapp_messages set raw=raw-'text' where id='2'")
  expect(await result(row)).toEqual(row)
})

it('checks a labelled application file after the exact questionnaire without inferring its contents',async()=>{
  await jobReplies(LEGACY_STAFF_FORM,[])
  const filename='Delivery Driver Applicant Profile - sample.pdf'
  const file=await reviewMessage(filename,'document',{document:{filename}},3)
  const row={...file,...afterAd,lastOutboundText:LEGACY_STAFF_FORM}
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{document,caption}','\"I want two\"') where id='3'")
  expect(await result(row)).toEqual(row)
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw-'document','{document}','{\"filename\":\"order.pdf\"}') where id='3'")
  expect(await result(row)).toEqual(row)
})
it.each([
  ['Thanks for sending your rider application. I can’t confirm evening shifts yet. Do you have experience?','Yes 10 years plus'],
  ['Which days and hours would work for you?','Rs 75 per colis delivered? Or Rs 75 for all colis received to deliver per day'],
  [LEGACY_STAFF_FORM, 'Let me know if i can start as soon as possible'],
])('uses the hiring exchange to review a job answer without marking it resolved · %#',async(previous,body)=>{
  const row=await jobReplies(previous,[body])
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  await pg.exec("update whatsapp_messages set body='Your order has been confirmed!' where id='2'")
  const customer={...row,lastOutboundText:'Your order has been confirmed!'}
  expect(await result(customer)).toEqual(customer)
})

it.each(['edit','revoke'])('shows a verified %s of an earlier application answer, never an order or a missing target',async kind=>{
  await adReviewFixture()
  const previous='Thanks for getting in touch about rider recruitment. Do you have your own vehicle?'
  await reviewMessage('Full time','text',{},2)
  await claim(2,'Full time')
  await wa(3,previous,'out','text','read')
  const payload={original_message_id:'2',...(kind==='edit'?{message:{type:'text',text:{body:'Part time'}}}:{})}
  const row={...await reviewMessage('',kind,{[kind]:payload},4),...afterAd,lastOutboundText:previous}
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  if(kind==='edit') {
    await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{edit,message,text,body}','\"I need a refund\"') where id='4'")
    expect(await result(row)).toEqual(row)
    await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{edit,message,text,body}','\"Part time\"') where id='4'")
  }
  await pg.exec("update whatsapp_messages set body='Where is my order?' where id='2'")
  expect(await result(row)).toEqual(row)
  await pg.exec("delete from whatsapp_messages where id='2'")
  expect(await result(row)).toEqual(row)
})

const hoursPrompt='I’m sorry you had to ask twice. Working hours and the number of days per week haven’t been confirmed yet. Which days and hours would work for you?'
const yearsPrompt='Thanks for sending your rider application. I can’t confirm evening shifts yet. Do you have a valid driving licence?'
const startingPrompt='Will get back to you'
const jobSequences=[
  {prompt:yearsPrompt, lines:['Yes overdose 10 years','[revoke]','Yes 10 years plus']},
  {prompt:hoursPrompt, lines:['From 17h to 21h monday to friday?', 'Rs 75 per colis delivered?\nOr Rs 75 for all colis received to deliver per day']},
  {prompt:startingPrompt, lines:['Thanks youu','Let me know if i can start as soon as possible']},
]
async function questionnaireExchange(prompt:string,lines:string[]) {
  await adReviewFixture()
  await wa(2,LEGACY_STAFF_FORM,'out','text','read')
  await reviewMessage('Part time','text',{},3)
  await wa(4,'Noted','out','text','read')
  await wa(5,prompt,'out','text','read')
  let row=whatsapp()
  for (const [i,body] of lines.entries()) {
    row=body==='[revoke]' ? await reviewMessage('','revoke',{revoke:{original_message_id:String(i+5)}},i+6)
      : await reviewMessage(body,'text',{},i+6)
  }
  return {...row,...afterAd,lastOutboundText:prompt}
}
it.each(jobSequences)('keeps the full staff form follow-up visible in checks only · %#',async({prompt,lines})=>{
  const row=await questionnaireExchange(prompt,lines)
  const check=await result(row)
  expect(check).toEqual({...row,jobAdReview:true})
  const thread=fromWhatsApp(check)
  expect(newestConversations([thread],'job-review',Date.parse(when(20)))).toEqual([thread])
  expect(leadWaiting24h(thread,Date.parse(when(20)))).toBe(false)
  expect(thread.recruitmentAnswered).not.toBe(true)
  expect((await pg.query('select * from recruitment.turns')).rows).toHaveLength(0)
  for (const change of [{orderOnFileAt:when(1)}, {latestAdId:'newer'}, {lastOutboundText:'Your order is confirmed'}]) {
    const updated={...row,...change}
    expect(await result(updated)).toEqual(updated)
  }
  await pg.exec("update recruitment.applicants set owner_name='Agent'")
  try { expect(await result(row)).toEqual(row) }
  finally { await pg.exec('update recruitment.applicants set owner_name=null') }
})
it.each(jobSequences)('keeps any intervening request for a refund with the customer team · %#',async({prompt,lines})=>{
  const row=await questionnaireExchange(prompt,['Please refund my order',...lines])
  expect(await result(row)).toEqual(row)
})
it.each([
  ['Yes I ordered 10', '[revoke]', 'Yes 10 years plus'],
  ['Yes overdose 10 years', '[revoke]', 'Yes 12 years plus'],
  ['Yes overdose 10 years', '[revoke]', 'Yes 10 years plus. Cancel my order'],
])('does not infer a correction from an unrelated deletion · %#',async(a,b,c)=>{
  const row=await questionnaireExchange(yearsPrompt,[a,b,c])
  expect(await result(row)).toEqual(row)
})
it('needs the matching deletion and the questionnaire from this exchange',async()=>{
  const row=await questionnaireExchange(yearsPrompt,jobSequences[0].lines)
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{revoke,original_message_id}','\"3\"') where id='7'")
  expect(await result(row)).toEqual(row)
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{revoke,original_message_id}','\"6\"') where id='7'; delete from whatsapp_messages where id='2'")
  expect(await result(row)).toEqual(row)
})

it('checks a masked pay question against the original hours and pay pair while keeping the restriction',async()=>{
  const {prompt,lines}=jobSequences[1]
  const row=await questionnaireExchange(prompt,lines)
  const id=lines.length+5
  await claim(id,'[Recruitment and customer enquiry]',true)
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  expect((await pg.query("select restricted,resolved,status from recruitment.turns")).rows)
    .toEqual([{restricted:true,resolved:false,status:null}])
  await pg.exec("update recruitment.turns set body='different history'")
  expect(await result(row)).toEqual(row)
})

it('recognises the two-line rider pay question quoting only the delivered questionnaire',async()=>{
  const row=await questionnaireExchange(hoursPrompt,jobSequences[1].lines)
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{context}','{\"id\":\"2\"}') where id='7'")
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  await claim(7,'[Recruitment and customer enquiry]',true)
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  await pg.exec("update whatsapp_messages set status='failed' where id='2'")
  expect(await result(row)).toEqual(row)
  await pg.exec("update whatsapp_messages set status='read' where id='2'; update whatsapp_messages set raw=jsonb_set(raw,'{context,id}','\"4\"') where id='7'")
  expect(await result(row)).toEqual(row)
})

const hiringGreeting='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const formAcknowledgement='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
const basicForm='Sample Applicant\n30\nRose Belle\n50000000\nD/licence both\nOwn vehicle\nSmall family car\nPart time'
const correctedForm=basicForm.replace('30','30 yrs')
async function amendForm(ack:boolean,original:string,edit:string) {
  await adReviewFixture()
  await wa(2,LEGACY_STAFF_FORM,'out','text','read')
  await reviewMessage(original,'text',{},3)
  if(ack) await wa(4,formAcknowledgement,'out','text','read')
  const row=await reviewMessage('','edit',{edit:{original_message_id:'3',message:{type:'text',text:{body:edit}}}},5)
  return {...row,...afterAd,lastOutboundText:ack?formAcknowledgement:LEGACY_STAFF_FORM}
}
it.each([true,false])('reviews the complete form and its short edit, with a receipt %s',async ack=>{
  const row=await amendForm(ack,basicForm,correctedForm)
  expect(await result(row)).toEqual({...row,jobAdReview:true})
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{edit,original_message_id}','\"other\"') where id='5'")
  expect(await result(row)).toEqual(row)
})
it.each([[basicForm,correctedForm+'\nWhere is my order?'],['A parcel for me',correctedForm],
  [basicForm+'\nI want a fan',correctedForm],[basicForm,'Stop contacting me'],[basicForm,correctedForm+'\nI want to cancel']])(
  'preserves customer questions on either version of a form · %#',async(a,b)=>{
    const row=await amendForm(true,a,b)
    expect(await result(row)).toEqual(row)
  })
async function withdrawJob(prompt:string,a:string,b:string) {
  await adReviewFixture()
  await wa(2,hiringGreeting,'out','text','read')
  if(prompt!==hiringGreeting) await wa(3,prompt,'out','text','read')
  await reviewMessage(a,'text',{},4)
  await reviewMessage(b,'text',{},5)
  const row=await reviewMessage('','revoke',{revoke:{original_message_id:'5'}},6)
  return {...row,...afterAd,lastOutboundText:prompt}
}
it.each([
  [hiringGreeting,'No vehicle','Example road Rose Hill'],
  ['Thanks for the details. Which town or village do you live in? Do you have a valid driving licence?',
    'Yes I have my driving licence','Lived in plaine Wilhems curepipe'],
  ['Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?',
    'Currently jobless. Have a degree in business. Anything would be suitable for the moment.','No vehicle'],
])('keeps the deleted job answer visible without claiming or reviving it · %#',async(prompt,a,b)=>{
  const row=await withdrawJob(prompt,a,b)
  const view=await result(row)
  expect(view).toEqual({...row,jobAdReview:true})
  expect(await pg.query('select * from recruitment.turns')).toMatchObject({rows:[]})
  await pg.exec("update whatsapp_messages set raw=jsonb_set(raw,'{revoke,original_message_id}','\"other\"') where id='6'")
  expect(await result(row)).toEqual(row)
})
it.each(['Deliver to Example road','I want my order','Refund','Road fan','Stop','Cancel my order','Do you ship to Bath Road?'])(
  'customer issues stay visible when a later message is withdrawn · %#',async text=>{
    const row=await withdrawJob(hiringGreeting,'No vehicle',text)
    expect(await result(row)).toEqual(row)
  })
