import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { findHeldMessengerConversation, listCachedMessages, listSalesCachedMessages } from './cache'

vi.mock('server-only', () => ({}))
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

it('hydrates only the exact held Messenger thread, including conflicting clicks and missing evidence', async () => {
  await pg.exec(`
    create table messenger_conversations(page_id text, psid text, conversation_id text, page_name text, customer_name text,
      last_message_at timestamptz, last_snippet text, last_from_customer boolean, last_outbound_text text, message_count int,
      unread_count int, ad_id text, ad_name text, product text, product_id text, campaign_id text, campaign_name text, done_at timestamptz);
    insert into messenger_conversations(page_id,psid,customer_name,last_message_at,ad_id,product,product_id)
      values ('A','1','Example','2026-01-10 18:00:00.123+04','10','Lamp','11'),
             ('A','2','Example',now(),'20','Fan','22'),('B','1','Example',now(),'20','Fan','22');
    create table inbox_ad_clicks(channel text, page_id text, customer_id text, ad_id text, ad_name text, clicked_at timestamptz);
    insert into inbox_ad_clicks values
      ('messenger','B','1','20','Fan',now()), ('messenger','A','2','20','Fan',now()),
      ('whatsapp','A','1','20','Fan',now());
  `)
  expect(await findHeldMessengerConversation('A','3')).toBeNull()
  expect(await findHeldMessengerConversation('A','1')).toMatchObject({adClickedAt:null,adHistory:[]})
  await pg.exec("insert into inbox_ad_clicks values ('messenger','A','1','10','Lamp','2026-01-10 18:00:00.123+04')")
  const row = await findHeldMessengerConversation('A','1')
  expect(row).toMatchObject({pageId:'A',customer:{id:'1'},productId:'11',updatedTime:'2026-01-10T14:00:00.123Z',
    adHistory:[{adId:'10',product:'Lamp',productId:'11',adName:'Lamp'}]})
  expect(new Date(row!.adClickedAt!).toISOString()).toBe(row!.updatedTime)
  await pg.exec("insert into inbox_ad_clicks values ('messenger','A','1','20','Apply Now','2026-01-11 10:00:00Z')")
  expect(await findHeldMessengerConversation('A','1')).toMatchObject({adClickedAt:null,
    adHistory:[{adId:'20',adName:'Apply Now',productId:null},{adId:'10',productId:'11'}]})
  await pg.exec("insert into inbox_ad_clicks select 'messenger','A','1','10','Lamp',now() from generate_series(1,64)")
  expect(await findHeldMessengerConversation('A','1')).toBeNull()
})
