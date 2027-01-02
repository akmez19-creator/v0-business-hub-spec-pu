import { expect, it, vi } from 'vitest'
import { POST } from '@/app/api/inbox/ai-assist/route'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'
import { decide } from '@/lib/inbox-ai-agent/gate'
import { checkSalesAction } from '@/lib/inbox-ai-agent/sales-policy'
import { adCallback } from './ad-callback'

const product = { id: 'set', name: 'Soap Dispenser Scrubber - Set of 3', price: 475 }
const clickedAt = '2026-12-28T08:30:00Z'
const message = { id: 'msg', from: 'customer', text: 'can i have the dish washer dispenser, call me on 50000000', createdAt: '2026-12-28T08:30:04Z' }
const input = { message, pageId: '123456', adId: '654321', clickedAt, earlier: [], savedProduct: product, adLabel: product.name, catalogue: [product] }
const openOrder = vi.fn(async () => ({ data: [{ id: 'unrelated', products: 'Other product', locality: 'Private address',
  customer_name: 'Other person', delivery_date: '2099-01-01', medium: 'MBM', amount: 700 }] }))
const db = {
  auth: { getUser: async () => ({ data: { user: { email: AI_AGENT_EMAIL } } }) },
  rpc: openOrder,
  from(table: string) {
    const data = table === 'products' ? [product] : table === 'page_post_ads'
      ? [{ product_id: product.id, product: product.name, match_confidence: 'strong', ad_name: product.name }] : []
    return { data, select() { return this }, eq() { return this }, not() { return this }, order() { return this },
      in() { return { data: [{ id: 'unrelated', status: 'pending', delivery_date: '2099-01-01', active_date: '2099-01-01' }] } },
      single() { return { data: {} } }, limit() { return this } }
  },
}
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db, createAdminClient: () => db }))
vi.mock('@/lib/inbox/ad-post-link', () => ({ getAdPostLink: async () => null }))
vi.mock('@/lib/inbox/attachment-reader', () => ({ readCustomerAttachments: async (_page: string, turns: object[]) =>
  ({ turns, latestUnread: 0, latestUnreadable: 0, latestShares: [] }) }))
vi.mock('@/lib/inbox/draft-recruitment', () => ({ applicantUploads: async () => new Set(), messengerRecruitmentGreeting: async () => false }))
vi.mock('@/lib/messenger/ad-refs', () => ({ getAdClickHistory: async () => new Map([['654000', [{ adId: input.adId, clickedAt }]]]) }))

it('only drafts a callback acknowledgement and product question even if the phone matches a different open order', async () => {
  const messages = [{ id: 'old', from: 'business', createdAt: '2026-12-20T10:00:00Z',
    text: 'ORDER CONFIRMATION\n1 x Watermelon Slicer - Rs 500' }, message]
  const response = await POST(new Request('https://example.test/api/inbox/ai-assist', { method: 'POST',
    body: JSON.stringify({ channel: 'messenger', pageId: input.pageId, adId: input.adId, business: 'MBM', customerId: '654000', messages }) }))
  const assist = await response.json()
  expect(openOrder).toHaveBeenCalledWith('get_client_open_orders', { p_phone: '50000000' })
  expect(assist).toMatchObject({ success: true, replyOnly: true, order: null, readyToOrder: false, addition: false,
    salesScope: { kind: 'offer', productId: 'set', qty: 1, amount: 475, requiredAdId: input.adId } })
  expect(assist.reply).toMatch(/request for a call.*Soap Dispenser Scrubber set of 3.*\?$/)
  expect(JSON.stringify(assist)).not.toMatch(/50000000|unrelated|private address|other person|other product|watermelon|will call|existing order/i)
  const gate = { channel: 'messenger' as const, business: 'MBM' as const, thread: { outsideWindow: false, adId: input.adId },
    openOrders: 1, today: '2026-12-28', previousOutbound: null, ordersEnabled: true, assist }
  expect(decide(gate)).toEqual({ kind: 'send', reply: assist.reply, order: null })
  expect(decide({ ...gate, previousOutbound: assist.reply }).kind).toBe('hold')
  expect(decide({ ...gate, thread: { ...gate.thread, outsideWindow: true } }).kind).toBe('hold')
  expect(await checkSalesAction(assist.salesScope, null, false, async () => 'unverified')).toBe('unverified')
})

it('rejects unrelated, weak, stale, competing or unavailable ad evidence', () => {
  for (const change of [{ savedProduct: null }, { pageId: null }, { adId: null }, { clickedAt: null },
    { clickedAt: '2026-12-27T08:30:00Z' }, { clickedAt: '2026-12-28T08:40:00Z' }, { earlier: [{ clickedAt }] },
    { adLabel: 'Other' }, { savedProduct: { ...product, name: 'Other' } }, { savedProduct: { ...product, sold_out: true } },
    { savedProduct: { ...product, price: 0 } }, { catalogue: [product, { ...product, id: 'another', name: 'Dish washer dispenser' }] }])
    expect(adCallback({ ...input, ...change })).toMatchObject({ reply: '', replyOnly: true, order: null, readyToOrder: false })
})

it('requires one complete request with its own mobile number and no other instructions', () => {
  for (const text of ['call me on 50000000', 'can i have the dish washer dispenser', message.text.slice(0, -1),
    'Cancel. ' + message.text, message.text + ' about my broken item', message.text + '. Add that to my order.',
    message.text + ' or 51000000', message.text.replace('dish washer', 'water')])
    expect(adCallback({ ...input, message: { ...message, text } })).toBeNull()
  expect(adCallback({ ...input, message: { ...message, attachments: [{ type: 'image', url: null }] } })).toBeNull()
})
