import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, afterAll, expect, it, vi } from 'vitest'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { loadWhatsAppDraftContext } from '@/lib/whatsapp/draft-context'
import { messengerRecruitmentGreeting } from '@/lib/inbox/draft-recruitment'
import { POST } from '@/app/api/inbox/ai-assist/route'

const pg = new PGlite()
const catalogue = vi.fn()
vi.mock('server-only', () => ({}))
vi.mock('@/lib/messenger/pg', () => ({
  connectInboxDatabase: async () => ({ query: (sql: string, args?: unknown[]) => pg.query(sql, args), end: async () => {} }),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { email: 'agent@example.test' } } }) }, from: catalogue }),
  createAdminClient: () => ({ from: catalogue }),
}))
vi.mock('@/lib/whatsapp/number-scope', () => ({
  validateWhatsAppScope: vi.fn(), requireWhatsAppInboxUser: vi.fn(), requireWhatsAppNumber: vi.fn(), WhatsAppScopeError: Error,
}))
vi.mock('@/lib/whatsapp/draft-readiness', () => ({ getDraftReadiness: async () => ({ draftReasons: [], contextVersion: 1 }) }))

const { pageId, phoneNumberId } = AUTOPILOT_BUSINESSES.made_by_moris
const contact = '23050000000'
const greeting = 'Hello! Can I get more info on this?'
const draft = (payload: object) => POST(new Request('https://example.test/api/inbox/ai-assist', {
  method: 'POST', body: JSON.stringify(payload),
}))
const whatsapp = () => loadWhatsAppDraftContext(contact, phoneNumberId, 1, { checkRecruitment: true })
async function incoming(id: string, body: string, ad: string | null, number = phoneNumberId as string) {
  await pg.query(`insert into whatsapp_messages(id,phone_number_id,wa_id,direction,type,body,ad_id,created_at)
    values ($1,$2,$3,'in','text',$4,$5,now())`, [id, number, contact, body, ad])
}
beforeAll(async () => {
  await pg.exec(`create schema recruitment;
    create table recruitment.control(settings jsonb);
    insert into recruitment.control values ('{"adIds":["101","102"]}');
    create table recruitment.turns(channel text,inbound_id text,outbound_id text);
    create table inbox_ad_clicks(channel text,page_id text,customer_id text,ad_id text,ad_name text,clicked_at timestamptz);
    create table messenger_messages(mid text,page_id text,psid text,body text,raw jsonb,created_at timestamptz,direction text);
    create table whatsapp_conversations(wa_id text,phone_number_id text,activity_version int);
    create table whatsapp_messages(id text,phone_number_id text,wa_id text,direction text,type text,body text,
      ad_id text,ad_headline text,created_at timestamptz,media_id text);`)
  await pg.query('insert into whatsapp_conversations values ($1,$2,1)', [contact, phoneNumberId])
}, 30000)
beforeEach(async () => {
  catalogue.mockClear()
  await pg.exec('truncate recruitment.turns, whatsapp_messages, messenger_messages, inbox_ad_clicks')
})
afterAll(() => pg.close())

it.each([
  [greeting, '101'], ['Bonjour ! Puis-je en savoir plus à ce sujet ?', '102'], ['Hello i’m interested', '101'],
])('stops a draft before product lookup on a verified WhatsApp recruitment referral: %s', async (text, ad) => {
  await incoming('new', text, ad)
  const res = await draft({ channel: 'whatsapp', waId: contact, phoneNumberId, expectedContextVersion: 1, adId: '999' })
  expect(res.status).toBe(422)
  expect(await res.json()).toMatchObject({ code: 'RECRUITMENT_REVIEW' })
  expect(catalogue).not.toHaveBeenCalled()
})
it.each(['I want to buy a fan', 'Please cancel my order', 'Where is my delivery rider?'])('still drafts sales requests: %s', async text => {
  await incoming('new', text, '101')
  expect((await whatsapp()).recruitmentReview).toBe(false)
})
it('protects an applicant detail already received by Recruitment without carrying it onto another ad', async () => {
  await incoming('a', 'I have my own vehicle', null)
  await pg.exec("insert into recruitment.turns values ('whatsapp','a',null)")
  expect((await whatsapp()).recruitmentReview).toBe(true)
  await incoming('b', greeting, '999')
  await incoming('c', greeting, '101', AUTOPILOT_BUSINESSES.destockage.phoneNumberId)
  expect((await whatsapp()).recruitmentReview).toBe(false)
})
it('verifies the latest Messenger page, sender and message before inspecting its referral', async () => {
  const turn = { id: 'm', from: 'customer', text: greeting }
  await pg.query(`insert into messenger_messages values ('m',$1,$2,$3,'{"referral":{"ad_id":"101"}}',now(),'in')`, [pageId, contact, greeting])
  const res = await draft({ channel: 'messenger', pageId, customerId: contact, messages: [turn] })
  expect(await res.json()).toMatchObject({ code: 'RECRUITMENT_REVIEW' })
  expect(catalogue).not.toHaveBeenCalled()
  expect(await messengerRecruitmentGreeting(pageId, '23050000001', turn)).toBe(false)
  expect(await messengerRecruitmentGreeting(AUTOPILOT_BUSINESSES.destockage.pageId, contact, turn)).toBe(false)
  await pg.query(`insert into messenger_messages values ('new',$1,$2,$3,'{}',now()+interval '1 minute','in')`, [pageId, contact, greeting])
  expect(await messengerRecruitmentGreeting(pageId, contact, turn)).toBe(false)
  expect(await messengerRecruitmentGreeting(pageId, contact, { ...turn, id: 'new' })).toBe(false)
})
