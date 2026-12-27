import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/inbox/ai-assist/route'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { loadWhatsAppDraftContext } from '@/lib/whatsapp/draft-context'
import { applicantUploads } from './draft-recruitment'

const pg = new PGlite()
const reader = vi.fn(async () => ({ latestUnread: 1 }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/messenger/pg', () => ({
  connectInboxDatabase: async () => ({ query: (sql: string, args?: unknown[]) => pg.query(sql, args), end: async () => {} }),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { email: 'agent@example.test' } } }) } }),
  createAdminClient: vi.fn(),
}))
vi.mock('@/lib/inbox/attachment-reader', () => ({ readCustomerAttachments: (...args: []) => reader(...args) }))
vi.mock('@/lib/whatsapp/number-scope', () => ({
  validateWhatsAppScope: vi.fn(), requireWhatsAppInboxUser: vi.fn(), requireWhatsAppNumber: vi.fn(), WhatsAppScopeError: Error,
}))
vi.mock('@/lib/whatsapp/draft-readiness', () => ({ getDraftReadiness: async () => ({ draftReasons: ['UNSUPPORTED_CONTENT'], contextVersion: 1 }) }))

const { pageId, phoneNumberId } = AUTOPILOT_BUSINESSES.made_by_moris
const contact = '23050000000'
const at = new Date('2026-01-01T10:00:00.000Z')
const mockImage = (id: string) => ({ id, from: 'customer', text: '', attachments: [{ type: 'image', url: 'https://example.test/' + id }] })
const photo = mockImage('upload')
const sales = { ...mockImage('sale'), text: 'I want to buy a fan' }
const draft = (messages: object[]) => POST(new Request('https://example.test/api/inbox/ai-assist', {
  method: 'POST', body: JSON.stringify({ channel: 'messenger', pageId, customerId: contact, messages }),
}))
const reviewed = () => loadWhatsAppDraftContext(contact, phoneNumberId, 1, { attachmentsReviewed: true, checkRecruitment: true })

beforeAll(async () => {
  await pg.exec(`create schema recruitment;
    create table recruitment.applicants(id text, channel text, contact text, business text);
    create table recruitment.turns(applicant_id text, channel text, inbound_id text, received timestamptz,
      body text, restricted boolean default false, outbound_id text);
    create table messenger_messages(mid text, page_id text, psid text, body text, raw jsonb, created_at timestamptz, direction text, attachments jsonb);
    create table whatsapp_conversations(wa_id text, phone_number_id text, activity_version int);
    create table whatsapp_messages(id text, phone_number_id text, wa_id text, direction text, type text, body text,
      ad_id text, status text, created_at timestamptz, media_id text, raw jsonb);`)
  await pg.query("insert into recruitment.applicants values ('a','messenger',$1,'MBM'),('b','whatsapp',$1,'MBM')", [contact])
  await pg.query('insert into whatsapp_conversations values ($1,$2,1)', [contact, phoneNumberId])
}, 30000)
beforeEach(async () => {
  reader.mockClear()
  await pg.exec('truncate recruitment.turns, whatsapp_messages, messenger_messages')
})
afterAll(() => pg.close())

async function upload() {
  const attachments = [{ type: 'image', payload: { url: photo.attachments[0].url } }]
  const raw = { sender: { id: contact }, recipient: { id: pageId }, timestamp: +at, message: { mid: photo.id, attachments } }
  await pg.query(`insert into messenger_messages values ('upload',$1,$2,null,$3,$4,'in',$5)`, [pageId, contact, raw, at, JSON.stringify(attachments)])
  await pg.query(`insert into recruitment.turns values ('a','messenger','upload',$1,'[Attachment]')`, [at])
}

it('stops a current applicant upload before the image reader and preserves later sales media', async () => {
  await upload()
  expect(await (await draft([photo])).json()).toMatchObject({ code: 'RECRUITMENT_REVIEW' })
  expect(reader).not.toHaveBeenCalled()
  expect(await (await draft([photo, sales])).json()).toMatchObject({ code: 'ATTACHMENT_UNREAD' })
  expect(reader).toHaveBeenCalledWith(pageId, [sales])
})
it('requires exactly this business, contact, timestamp, native upload and non-mixed turn', async () => {
  await upload()
  const check = (owner: string = pageId, customer = contact) => applicantUploads('messenger', owner, customer, [photo.id])
  expect(await check()).toEqual(new Set([photo.id]))
  expect(await check(AUTOPILOT_BUSINESSES.destockage.pageId)).toEqual(new Set())
  expect(await check(pageId, '23050000001')).toEqual(new Set())
  await pg.exec("update recruitment.turns set restricted=true")
  expect(await check()).toEqual(new Set())
  await pg.exec("update recruitment.turns set restricted=false,received=received+interval '1 second'")
  expect(await check()).toEqual(new Set())
  await pg.exec("update recruitment.turns set received=received-interval '1 second'; update messenger_messages set body='my order'")
  expect(await check()).toEqual(new Set())
})
it('keeps reviewed WhatsApp media markers, sales filenames and actual snapshot checks intact', async () => {
  for (const [id, filename] of [['sale','receipt.pdf'], ['upload','private.pdf']]) {
    const raw = { id, type: 'document', from: contact, timestamp: String(+at / 1000),
      document: { id: '123', mime_type: 'application/pdf', filename },
      _inbox: { contentSource: 'webhook', provisionalTimestamp: false, receiptOnly: false } }
    await pg.query(`insert into whatsapp_messages values ($1,$2,$3,'in','document',$4,null,null,$5,'123',$6)`,
      [id, phoneNumberId, contact, filename, at, raw])
  }
  await pg.query("insert into recruitment.turns values ('b','whatsapp','upload',$1,'private.pdf')", [at])
  const current = await reviewed()
  expect(current.recruitmentReview).toBe(true)
  expect(current.attachmentCount).toBe(2)
  expect(current.transcript).toContain('receipt.pdf')
  expect(current.transcript).not.toContain('private.pdf')
  expect(JSON.stringify(current.turns)).not.toContain('private.pdf')
  await expect(loadWhatsAppDraftContext(contact, phoneNumberId, 1)).rejects.toMatchObject({ code: 'CONTEXT_INCOMPLETE' })
  await pg.exec("delete from recruitment.turns")
  const unowned = await reviewed()
  expect(unowned.transcript).toContain('private.pdf')
  expect(unowned.fingerprint).toBe(current.fingerprint)
})
