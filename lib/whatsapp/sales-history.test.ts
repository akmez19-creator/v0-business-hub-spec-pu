import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { listMessages, listSalesMessages } from './store'
import { decodeWhatsAppCursor } from './number-scope'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({}))
vi.mock('@/lib/messenger/pg', () => ({
  connectInboxDatabase: async () => ({ query, end: async () => {} }),
}))

const pg = new PGlite()
const query = vi.fn((sql: string, params?: unknown[]) => pg.query(sql, params))
const wa = '23050000000'
const phone = '12345000'

beforeAll(async () => {
  await pg.exec(`
    create table whatsapp_inbox_numbers(phone_number_id text, can_read boolean);
    insert into whatsapp_inbox_numbers values ('12345000',true),('12345001',true),('12345002',false);
    create table whatsapp_conversations(wa_id text,phone_number_id text,activity_version bigint);
    insert into whatsapp_conversations values
      ('23050000000','12345000',718),('23050000000','12345001',100),('23050000001','12345000',23);
    create table whatsapp_messages(id text primary key,wa_id text,phone_number_id text,direction text,
      type text,body text,media_id text,media_mime text,status text,error text,raw jsonb,created_at timestamptz);
    insert into whatsapp_messages(id,wa_id,phone_number_id,direction,type,body,raw,created_at)
      select lpad(i::text,4,'0'),'23050000000','12345000','in','text','message '||i,'{}','2026-01-01T00:00:00.123456Z'
      from generate_series(1,1001) i;
    update whatsapp_messages set type='edit',body=null,raw='{"edit":{"message":{"text":{"body":"corrected"}}}}' where id='0002';
    update whatsapp_messages set type='reaction',body=null,raw='{"reaction":{"emoji":"👍"}}' where id='1001';
    insert into whatsapp_messages(id,wa_id,phone_number_id,direction,type,body,raw,created_at)
      select 'B'||id,wa_id,'12345001',direction,type,body,raw,created_at from whatsapp_messages where id<>'0001';
    insert into whatsapp_messages(id,wa_id,phone_number_id,direction,type,created_at)
      values ('other','23050000001','12345000','in','text','2026-02-01');
  `)
}, 30_000)
afterAll(() => pg.close())

it('reads 1,000 in chronological order from one scoped snapshot and exposes a real gap', async () => {
  query.mockClear()
  const page = await listSalesMessages(wa, phone)
  expect(page.readVersion).toBe('718')
  expect(page.messages).toHaveLength(1_000)
  expect(page.messages[0]).toMatchObject({ id: '0002', editedBody: 'corrected' })
  expect(page.messages.at(-1)).toMatchObject({ id: '1001', reactionEmoji: '👍' })
  expect(page.messages.every(m => m.waId === wa && m.phoneNumberId === phone)).toBe(true)
  expect(page.hasMore).toBe(true)
  expect(decodeWhatsAppCursor(page.nextCursor!)).toEqual(['2026-01-01T00:00:00.123456Z','0002'])
  expect(query.mock.calls.map(([sql]) => sql)).toEqual([
    expect.stringContaining('FROM whatsapp_inbox_numbers'),
    'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    expect.stringContaining('SELECT activity_version'),
    expect.stringContaining('FROM whatsapp_messages'),
    'COMMIT',
  ])
  expect(query.mock.calls[3][1]).toEqual([wa, phone, null, null, 1_001])
  const earlier = await listMessages(wa, phone, 100, page.nextCursor!)
  expect(earlier.messages.map(m => m.id)).toEqual(['0001'])
})

it('reports no gap at exactly 1,000 or below', async () => {
  const page = await listSalesMessages(wa, '12345001')
  expect(page.messages).toHaveLength(1_000)
  expect(page).toMatchObject({ readVersion: '100', hasMore: false, nextCursor: null })
  const short = await listSalesMessages('23050000001', phone)
  expect(short.messages.map(m => m.id)).toEqual(['other'])
  expect(short).toMatchObject({ readVersion: '23', hasMore: false, nextCursor: null })
})

it('keeps the ordinary inbox at 100 per page including oversized requests', async () => {
  const page = await listMessages(wa, phone)
  expect(page.messages).toHaveLength(100)
  expect(page.messages[0].id).toBe('0902')
  expect(await listMessages(wa, phone, 1_000)).toEqual(page)
  const next = await listMessages(wa, phone, 100, page.nextCursor!)
  expect(next.messages.at(-1)?.id).toBe('0901')
})

it('keeps strict scope, number permissions and missing contact failures', async () => {
  await expect(listSalesMessages(wa, '')).rejects.toMatchObject({ status: 400 })
  await expect(listSalesMessages(wa, '12345002')).rejects.toMatchObject({ status: 403 })
  await expect(listSalesMessages('23050000002', phone)).rejects.toMatchObject({ status: 404 })
})
