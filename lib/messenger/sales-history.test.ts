import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { listCachedMessages, listSalesCachedMessages } from './cache'

const pg = new PGlite()
const end = vi.fn(async () => {})
const query = vi.fn((sql: string, args: unknown[]) => pg.query(sql, args))
vi.mock('./pg', () => ({ connectInboxDatabase: async () => ({ query, end }) }))
const limit = vi.fn(async (_count: number) => ({ data: [], error: null }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({
  from: () => ({
    select() { return this }, eq() { return this }, order() { return this }, limit,
  }),
}) }))

beforeAll(async () => {
  await pg.exec(`
    create table messenger_messages(page_id text, psid text, mid text primary key,
      direction text, body text, attachments jsonb, created_at timestamptz not null);
    insert into messenger_messages values
      ('B','1','other-page','in','unrelated',null,now()),
      ('A','2','other-contact','in','unrelated',null,now()),
      ('A','1','in1','in',null,'{"data":[{"type":"share","payload":{"title":"Fan"}}]}','2026-01-10 18:00:00.123456+04'),
      ('A','1','out1','out','Reply',null,'2026-01-10 18:00:00.123457+04');
    insert into messenger_messages
      select 'A','3',lpad(i::text,5,'0'),'in',i::text,null,'2026-01-10 09:00:00Z'
      from generate_series(1,5000) as n(i);
  `)
})
beforeEach(() => { vi.clearAllMocks() })
afterAll(() => pg.close())

it('scopes the read to the page and contact and preserves timestamp precision and attachment captions', async () => {
  expect(await listSalesCachedMessages('A', '1')).toEqual({
    messages: [
      { id: 'in1', text: '', fromPage: false, fromName: '', createdTime: '2026-01-10T14:00:00.123456Z',
        attachments: [{ type: 'share', title: 'Fan', url: null }] },
      { id: 'out1', text: 'Reply', fromPage: true, fromName: 'Page', createdTime: '2026-01-10T14:00:00.123457Z', attachments: [] },
    ],
    hasMore: false,
  })
  expect(query).toHaveBeenCalledTimes(1)
  expect(end).toHaveBeenCalledTimes(1)
  expect(limit).not.toHaveBeenCalled()
})

it('uses the newest 5000 in order, including tied timestamps, and flags only a real older row', async () => {
  const full = await listSalesCachedMessages('A', '3')
  expect(full.hasMore).toBe(false)
  expect(full.messages).toHaveLength(5000)
  expect(full.messages[0].id).toBe('00001')
  expect(full.messages.at(-1)?.id).toBe('05000')
  await pg.exec(`insert into messenger_messages values ('A','3','05001','out','reply',null,'2026-01-10 09:00:00Z')`)
  const more = await listSalesCachedMessages('A', '3')
  expect(more.hasMore).toBe(true)
  expect(more.messages.map(m => m.id)).toEqual(Array.from({ length: 5000 }, (_, i) => String(i + 2).padStart(5, '0')))
  expect(query).toHaveBeenCalledTimes(2)
})

it('does not mistake a database failure for an empty conversation', async () => {
  expect(await listSalesCachedMessages('A', 'unknown')).toEqual({ messages: [], hasMore: false })
  query.mockRejectedValueOnce(new Error('private detail'))
  await expect(listSalesCachedMessages('A', '1')).rejects.toThrow(/^Could not read cached Messenger messages$/)
  expect(end).toHaveBeenCalledTimes(2)
})

it('keeps the shared Lead Desk and Recruitment transcript at 500', async () => {
  expect(await listCachedMessages('A', '1')).toEqual([])
  expect(limit).toHaveBeenCalledWith(500)
  expect(query).not.toHaveBeenCalled()
})
