import { readFileSync } from 'node:fs'
import type { Client } from 'pg'
import { LEGACY_STAFF_FORM } from './staff-form'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES as B } from '@/lib/inbox-autopilot/contract'
import { withRecruitmentOwnership } from './lead-ownership'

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
  ['Noted', undefined],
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
  for (const change of [{ id: '2' }, { from: '123' }, { text: { body: 'other' } }, { image: {} }, { context: {} }]) {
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
