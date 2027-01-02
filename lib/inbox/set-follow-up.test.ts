import { afterEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/inbox/ai-assist/route'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'
import { decide } from '@/lib/inbox-ai-agent/gate'
import { checkSalesAction, salesPriceIssue } from '@/lib/inbox-ai-agent/sales-policy'
import { isOrderConfirmationMessage } from './assist-prompt'
import { currentPurchaseConsent, isOrderConfirmation } from './confirmation-gate'
import { isAfterSalesMessage, isExchangeThread, wantsDifferentItem } from './after-sales'
import { setFollowUp } from './set-follow-up'

const tray = { id: 'ice', name: 'Ice Tray Mold', price: 0, bundle_prices: { 3: '475.00' } }
const fan = { id: 'fan', name: 'Portable Fan', price: 875, bundle_prices: { 2: '1500.00' } }
const solar = { ...fan, id: 'solar', name: 'Solar Powered LED Wall Light - Set of 3' }
const solarRequest = 'hi can I get 3 solar light plz .the sensor detection'
const funnel = { id: 'funnel', name: 'Funnel', price: 475, is_b1g1: true }
const customer = (text: string) => ({ from: 'customer' as const, text })
const business = (text: string) => ({ from: 'business' as const, text })
const invitation = business('Ice Tray Mold (Set of 3) is Rs 475, including free home delivery. Would you like to order one?')
const check = business('Just to check, you’d like two sets of three ice trays, six trays altogether, correct? Which town or village should we deliver to?')
const turns = [invitation, customer('I need 3 sets please'), customer('50000000'), customer('2 x sets of 3'),
  check, customer('Yes, two sets of three.'), customer('Poste lafayette')]
const input = { turns, product: tray, verified: true, competingProduct: () => false,
  needsInvitation: true, phone: '50000000', locality: 'Poste Lafayette', day: '2026-12-29', french: false }

it('keeps the latest explicit count, and asks only for the missing fact', () => {
  for (const text of ['2 x sets of 3', '2 × sets of 3', 'Yes, two sets of three.', '2 sets please']) {
    const quote = setFollowUp({ ...input, turns: [invitation, customer(text)], locality: null })
    expect(quote).toMatchObject({ qty: 6, missing: ['locality'], reply: expect.stringMatching(/2 sets of 3 .*6 pieces.*Rs 950.*Where/) })
  }
  const quote = setFollowUp({ ...input, phone: null })
  expect(quote).toMatchObject({ qty: 6, missing: ['phone'], reply: expect.stringMatching(/Rs 950.*Contact number/) })
  if (!quote || !('reply' in quote)) throw Error('Missing quote')
  expect(isOrderConfirmationMessage(quote.reply)).toBe(false)
  expect(quote.reply).not.toMatch(/locality|Tuesday|order one/i)
})

it('carries only a verified detail through a separate delivery question', () => {
  const before = [invitation, customer('2 x sets of 3'), business('Which town or village should we deliver to?')]
  expect(setFollowUp({ ...input, turns: [...before, customer('Poste Lafayette')] })).toMatchObject({ qty: 6 })
  expect(setFollowUp({ ...input, turns: [...before, customer('A different one')] })).toBeNull()
  expect(setFollowUp({ ...input, turns: [...before, customer('Yes')] })).toBeNull()
  expect(setFollowUp({ ...input, turns: [...before, customer('1 set only')] })).toBeNull()
  expect(setFollowUp({ ...input, turns: [customer('2 sets')], needsInvitation: false })).toBeNull()
})

it('never prices a mixed request, unclear B1G1, wrong pack size, unsafe tier or later correction as one set', () => {
  for (const change of [
    { turns: [customer('2 different products')] }, { competingProduct: () => true },
    { turns: [customer('I want 2')], product: funnel }, { turns: [customer('two sets of five')] },
    { turns: [customer('2 sets and one towel')] }, { turns: [customer('20 sets of 3')] },
    { turns: [...turns, customer('actually 1 only')] }, { product: { ...tray, bundle_prices: { 3: 475, 6: 850 } } },
    { product: { ...tray, sold_out: true } }, { product: { ...tray, price: 475 } }, { product: null },
    { product: { ...tray, has_variants: true } }, { verified: false }, { day: undefined },
  ]) expect(setFollowUp({ ...input, ...change })).toHaveProperty('review')
})

it('does not copy business quantities or reopen old requests on a new topic or consent', () => {
  for (const text of ['Yes', '1 set please', 'No thank you', 'Not 2 sets', 'Cancel', 'Can I have a fan instead?']) {
    expect(setFollowUp({ ...input, turns: [...turns, business('Would you like to order these sets?'), customer(text)] })).toBeNull()
  }
})

const fanPitch = business('Portable Fan is Rs 875 with free delivery. Would you like to order one?')
const fanInput = { ...input, product: fan, turns: [fanPitch, customer('I want two')] }
it('uses the catalogue multi-buy total for verified unit counts and asks for a missing detail only', () => {
  for (const text of ['I want two', 'Can I have 2', 'Can I have 2?', '2 please', 'Two units', '2 pcs']) {
    const quote = setFollowUp({ ...fanInput, turns: [fanPitch, customer(text)], phone: null })
    expect(quote).toMatchObject({ qty: 2, missing: ['phone'], reply: expect.stringMatching(/2 × Portable Fan.*Rs 1,500.*Contact number/) })
    if (!quote || !('reply' in quote)) throw Error('Missing quantity quote')
    expect(quote.reply).not.toMatch(/order one|confirmed|875|1,750/i)
    expect(isOrderConfirmationMessage(quote.reply)).toBe(false)
  }
  expect(setFollowUp({ ...fanInput, turns: [customer('3 please')] })).toMatchObject({ qty: 3, reply: expect.stringContaining('Rs 2,375') })
  expect(setFollowUp({ ...fanInput, needsInvitation: false, orderQty: 2 })).toBeNull()
  expect(setFollowUp({ ...fanInput, needsInvitation: false, orderQty: 1 })).toMatchObject({ qty: 2 })
  expect(setFollowUp({ ...fanInput, turns: [fanPitch, customer('I want 1')] })).toBeNull()
})

it('cannot turn a pack, free gift, mixed basket, unsafe price or unrelated number into a unit quote', () => {
  for (const change of [
    { product: tray }, { product: funnel }, { product: { ...fan, has_variants: true } }, { verified: false },
    { product: { ...fan, name: 'Portable Fan - Set of 3' } }, { product: { ...fan, price: '875.999' } },
    { product: { ...fan, bundle_prices: { 2: 'bad' } } }, { turns: [fanPitch, customer('Can I have 2 packs?')] },
    { turns: [customer('51 please')] }, { turns: [business('What time?'), customer('2 please')] },
    { turns: [fanPitch, customer('I want two'), customer('And a second product')] }, { competingProduct: () => true },
  ]) expect(setFollowUp({ ...fanInput, ...change })).toHaveProperty('review')
})

const hat = { id: 'hat', name: 'Bamboo Folding Hat', price: 475 }
let openLines: { id: string, products: string, qty: number }[] = []
let linked: typeof fan | typeof tray | typeof hat = tray
let modelQty = 3
let modelOverride: Record<string, unknown> = {}
const clickedAt = '2026-12-28T04:00:00Z'
const db = {
  auth: { getUser: async () => ({ data: { user: { email: AI_AGENT_EMAIL } } }) },
  rpc: async () => ({ data: openLines.map(line => ({ ...line, delivery_date: '2026-12-29', medium: 'DBM', locality: 'Poste Lafayette', amount: 875 })) }),
  from(table: string) {
    const data = table === 'products' ? [tray, funnel, fan, hat, solar] : table === 'localities' ? [{ name: 'Poste Lafayette' }] :
      table === 'page_post_ads' ? [{ product_id: linked.id, product: linked.name, match_confidence: 'strong', ad_name: linked.name }] : []
    return { data, select() { return this }, eq() { return this }, not() { return this }, order() { return this },
      in() { return { data: openLines.map(line => ({ id: line.id, status: 'assigned', delivery_date: '2026-12-29', active_date: '2026-12-29' })) } },
      single() { return { data: {} } }, limit() { return this } }
  },
}
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db, createAdminClient: () => db }))
vi.mock('@/lib/inbox/ad-post-link', () => ({ getAdPostLink: async () => null }))
vi.mock('@/lib/inbox/attachment-reader', () => ({ readCustomerAttachments: async (_page: string, turns: object[]) =>
  ({ turns, latestUnread: 0, latestUnreadable: 0, latestShares: [] }) }))
vi.mock('@/lib/inbox/draft-recruitment', () => ({ applicantUploads: async () => new Set(), messengerRecruitmentGreeting: async () => false }))
vi.mock('@/lib/messenger/ad-refs', () => ({ getAdClickHistory: async () => new Map([['654000', [{ adId: '654321', clickedAt }]]]) }))
vi.mock('@/lib/inbox/product-facts-store', () => ({ loadProductFacts: async () => null }))
vi.mock('@/lib/ai/standby', () => ({
  standbyNotice: () => null, standbyTiersOf: () => [], describeProviderFailure: () => '',
  withStandbyModel: async () => ({ tier: 'test', value: { experimental_output: {
    productName: linked.name, qty: modelQty, customerRequestedProduct: null, locality: 'Poste Lafayette', readyToOrder: true,
    reply: linked === tray ? 'ORDER CONFIRMATION\n1 x Ice Tray Mold - Rs 475' : fanPitch.text, intent: 'ready_to_order', missing: [], ...modelOverride,
  } } }),
}))

afterEach(() => {
  vi.useRealTimers()
  linked = tray
  openLines = []
  modelQty = 3
  modelOverride = {}
})

async function messenger(conversation: typeof turns, first = false) {
  vi.setSystemTime(new Date('2026-12-28T05:00:00Z'))
  const messages = (first ? conversation : [customer('Hello! Can I get more info on this?'), ...conversation])
    .map((t, i) => ({ ...t, id: 'm' + i, createdAt: new Date(Date.parse(clickedAt) + i * 60_000).toISOString() }))
  const res = await POST(new Request('https://example.test/api/inbox/ai-assist', { method: 'POST',
    body: JSON.stringify({ channel: 'messenger', pageId: '123456', adId: '654321', business: 'DBM', customerId: '654000', messages }) }))
  return res.json()
}

it('replays a corrected set count in Messenger through the route, price and dispatch gates without an order', async () => {
  const assist = await messenger(turns)
  expect(assist).toMatchObject({ success: true, readyToOrder: false, order: null, addition: false, missing: [],
    salesScope: { kind: 'offer', productId: tray.id, qty: 6, amount: 950, requiredAdId: '654321' } })
  expect(assist.reply).toMatch(/2 sets of 3 .*6 pieces.*Rs 950.*Poste Lafayette on Tue 29 Dec\?$/)
  expect(assist.reply).not.toMatch(/confirmed|order one|Rs 475|50000000/i)
  expect(isOrderConfirmation(assist.reply)).toBe(false)
  expect(decide({ channel: 'messenger', business: 'DBM', thread: { outsideWindow: false, adId: '654321' },
    openOrders: 0, today: '2026-12-28', previousOutbound: null, ordersEnabled: true, assist }))
    .toEqual({ kind: 'send', order: null, reply: assist.reply })
  expect(await checkSalesAction(assist.salesScope, null, false, async s => salesPriceIssue(tray, s.qty, s.amount))).toBeNull()
  expect(await checkSalesAction(assist.salesScope, null, false, async () => 'ad unavailable')).toBe('ad unavailable')
  const later = currentPurchaseConsent([business(assist.reply), customer('Yes')], text => text.includes(tray.name) ? tray.id : null)
  expect(later).toMatchObject({ consent: true, productId: tray.id })
})

it('replaces a one-fan pitch without placing an order, preserving an ordinary matching sale', async () => {
  linked = fan
  modelQty = 1
  const result = await messenger([fanPitch, customer('Can I have 2?'), customer('Poste Lafayette')])
  expect(result).toMatchObject({ success: true, order: null, readyToOrder: false, missing: ['phone'],
    salesScope: { kind: 'offer', productId: fan.id, qty: 2, amount: 1500 } })
  expect(result.reply).toMatch(/2 × Portable Fan.*Rs 1,500.*Contact number/)
  const complete = [fanPitch, customer('I want two'), customer('50000000'), customer('Poste Lafayette')]
  const wrong = await messenger(complete)
  expect(wrong).toMatchObject({ order: null, readyToOrder: false, salesScope: { qty: 2, amount: 1500 } })
  modelQty = 2
  const matching = await messenger(complete)
  expect(matching).toMatchObject({ readyToOrder: true, order: { productId: fan.id, qty: 2, amount: 1500 } })
})

const correction = 'Existing is one. I will take two instead of ine'
it.each([correction, 'Two instead of one.', 'I will take 2 instead of 1'])('treats only a count correction as such (%s)', text => {
  expect(isAfterSalesMessage(text)).toBe(false)
  expect(wantsDifferentItem(text)).toBe(false)
  expect(isExchangeThread('Customer: ' + text)).toBe(false)
  expect(isExchangeThread('Customer: It is broken\nBusiness: We can arrange an exchange\nCustomer: ' + text)).toBe(true)
})
it.each(['They sent grip tape instead of the fan', 'I received two instead of one', 'Two instead of one. It is broken.',
  'I need an exchange. Two instead of one.', 'I will take two instead of ine', 'Two instead of one, wrong size'])
('keeps reports about a different delivery in after-sales (%s)', text => {
  expect(isAfterSalesMessage(text)).toBe(true)
})

it.each([correction, 'Two instead of one'])('checks a single existing sale without an exchange, confirmation or booking (%s)', async text => {
  linked = fan
  modelQty = 1
  openLines = [{ id: 'original', products: fan.name, qty: 1 }]
  const result = await messenger([fanPitch, customer('50000000'), business('Existing order or a new one?'), customer(text)])
  expect(result).toMatchObject({ success: true, quantityCorrection: true, replyOnly: true, order: null, afterSales: false,
    readyToOrder: false, addition: false, salesScope: { kind: 'support' } })
  expect(result.reply).toMatch(/two in total.*existing order.*\?$/)
  expect(result.reply).not.toMatch(/updated|confirmed|exchange|order one|Rs/i)
  expect(decide({ channel: 'messenger', business: 'DBM', thread: { outsideWindow: false, adId: '654321' },
    openOrders: 1, today: '2026-12-28', previousOutbound: null, ordersEnabled: true, assist: result }))
    .toEqual({ kind: 'send', order: null, reply: result.reply })
})
it('holds a conflicting count without a new booking or exchange', async () => {
  linked = fan
  openLines = [{ id: 'original', products: fan.name, qty: 3 }]
  const result = await messenger([fanPitch, customer('50000000'), business('Existing order or a new one?'), customer(correction)])
  expect(result).toMatchObject({ reply: '', order: null, readyToOrder: false, salesScope: { kind: 'review' } })
})

it.each([
  { product: fan, text: 'Two please! How much will it cost?', line: '2 × Portable Fan for Rs 1,500 in total.', qty: 2, amount: 1500 },
  { product: tray, text: 'Need 2 set', line: '2 sets of 3 (6 pieces) for Rs 950', qty: 6, amount: 950 },
  { product: hat, text: 'Need 2 bamboo folding hat', line: '2 × Bamboo Folding Hat for Rs 950', qty: 2, amount: 950 },
])('answers a fresh verified $text without repeating a one-item offer', async ({ product, text, line, qty, amount }) => {
  linked = product
  modelQty = 1
  const result = await messenger([business(product.name + ' is available. Would you like to order one?'), customer(text)])
  expect(result).toMatchObject({ success: true, order: null, readyToOrder: false, addition: false,
    salesScope: { kind: 'offer', productId: product.id, qty, amount } })
  expect(result.reply).toContain(line)
  expect(result.reply).not.toMatch(/order one|confirmed|exchange/i)
  expect(isOrderConfirmationMessage(result.reply)).toBe(false)
  expect(await checkSalesAction(result.salesScope, null, false, async s => salesPriceIssue(product, s.qty, s.amount))).toBeNull()
})

it.each([
  { product: fan, text: 'Two please! How much will it cost?', qty: 2, amount: 1500 },
  { product: tray, text: 'Need 2 set', qty: 6, amount: 950 },
  { product: hat, text: 'Need 2 bamboo folding hat', qty: 2, amount: 950 },
])('handles a direct ad question without relying on any earlier staff quote ($text)', async ({ product, text, qty, amount }) => {
  linked = product
  modelQty = 1
  const result = await messenger([customer(text)])
  expect(result).toMatchObject({ success: true, order: null, readyToOrder: false, addition: false,
    salesScope: { kind: 'offer', productId: product.id, qty, amount } })
  expect(result.reply).not.toMatch(/order one|confirmed|exchange/i)
})

it.each(['default', 'requested', 'proposed', 'relative', 'confirmed', 'open'])('only identifies a date filled automatically for a quote (%s)', async mode => {
  linked = fan
  const reply = mode === 'proposed' ? 'We can deliver Tuesday 29 December.' : mode === 'relative' ? 'We can deliver tomorrow.'
    : mode === 'confirmed' ? 'ORDER CONFIRMATION\n2 x Portable Fan - Rs 1,500' : 'Which town or village should we deliver to?'
  modelOverride = { reply,
    locality: null, qty: 2, readyToOrder: false, intent: 'other', missing: ['phone', 'locality'] }
  if (mode === 'open') openLines = [{ id: 'other', products: fan.name, qty: 1 }]
  const text = mode === 'requested' ? 'I want to buy two for Tuesday' : mode === 'open' ? 'I want to buy two 50000000' : 'I want to buy two'
  const result = await messenger([customer(text)], true)
  expect(result.success).toBe(true)
  if (mode === 'default') {
    expect(result.order?.deliveryDate).toBe('2026-12-29')
    expect(result.quoteDefaultDate).toBe(result.deliveryOptions[0])
  } else expect(result.quoteDefaultDate).toBeUndefined()
})


it('asks for the actual count before accepting a matching number of lights as paid sets', async () => {
  const request = [customer(solarRequest)]
  const check = setFollowUp({ ...input, turns: request, product: solar, needsInvitation: false, orderQty: 3 })
  if (!check || !('reply' in check)) throw Error('Missing question')
  expect(check.reply).toMatch(/3 pieces in total .*1 set.* or 3 sets .*9 pieces in total/)
  expect(check.reply).not.toMatch(/Rs|confirm|deliver/i)
  linked = solar
  modelOverride = { locality: null }
  const assist = await messenger(request, true)
  expect(assist).toMatchObject({ success: true, readyToOrder: false, order: null, reply: check.reply })
  expect(decide({ channel: 'messenger', business: 'DBM', thread: { outsideWindow: false, adId: '654321' },
    openOrders: 0, today: '2026-12-28', previousOutbound: null, ordersEnabled: true, assist }))
    .toEqual({ kind: 'send', order: null, reply: check.reply })
  for (const [answer, qty, amount] of [['3 pieces', 1, 875], ['3 pieces in total', 1, 875], ['one set', 1, 875], ['3 sets', 3, 2375], ['9 pieces', 3, 2375]] as const) {
    const exchange = [...request, business(check.reply), customer(answer)]
    expect(setFollowUp({ ...input, product: solar, turns: exchange, orderQty: qty, needsInvitation: false })).toMatchObject({ qty })
    const response = await messenger(exchange, true)
    expect(response).toMatchObject({ readyToOrder: false, order: null, salesScope: { productId: solar.id, qty, amount } })
    expect(response.reply).not.toMatch(/do you mean|confirmed/i)
  }
  for (const answer of ['Yes', 'three', '3 pieces?', '3 sets and a hat', '3 pieces https://example.test']) {
    expect(setFollowUp({ ...input, product: solar, turns: [...request, business(check.reply), customer(answer)] })).toHaveProperty('review')
  }
  for (const change of [{ verified: false }, { competingProduct: () => true }, { product: { ...solar, sold_out: true } },
    { turns: [...request, customer('and a hat')] }]) {
    expect(setFollowUp({ ...input, turns: request, product: solar, ...change })).toHaveProperty('review')
  }
})

it('counts explicit paid sets without multiplying the catalogue price by the number of pieces', () => {
  for (const [qty, total] of [[1, '875'], [2, '1,500'], [3, '2,375']] as const) {
    const quote = setFollowUp({ ...input, product: solar, turns: [customer(qty + ' sets of 3')] })
    expect(quote).toMatchObject({ qty, reply: expect.stringContaining('(' + qty * 3 + ' pieces) for Rs ' + total) })
  }
  expect(setFollowUp({ ...input, product: solar, turns: [customer('2 sets of 4')] })).toHaveProperty('review')
  for (const product of [tray, funnel, { ...solar, is_b1g1: true }, { ...solar, has_variants: true }]) {
    expect(setFollowUp({ ...input, product, turns: [customer(solarRequest)] })).toBeNull()
  }
})
