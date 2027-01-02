import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { AI_AGENT_BUSINESSES } from '../inbox-ai-agent/contract'
import { loadRoundChatReview } from './round-chat-review'

const booked = '2026-01-06T03:00:00Z'
const called = '2026-01-06T04:00:00Z'
const after = '2026-01-06T05:00:00Z'
const line = { id: 'item', created_at: booked, contact_1: '50000001', wrongNumberAt: called }
const wa = { owner: '11111', customer: '22222', created_at: after, direction: 'in' }
const msg = { ...wa, owner: '33333' }
const link = { delivery_id: line.id, thread_key: 'whatsapp:11111:22222', region: 'North' }
const other = { ...link, delivery_id: 'second', thread_key: 'messenger:33333:22222' }
const second = { ...line, id: other.delivery_id }

function fixture(tables: Record<string, object[] | Error>) {
  const queries: string[] = []
  const db = {
    from(name: string) {
      queries.push(name)
      return {
        select() { return this }, order() { return this }, gt() { return this },
        like(key: string, value: string) { queries.push(key, value); return this },
        or(condition: string) { queries.push(condition); return this },
        in(_key: string, ids: string[]) { queries.push(ids.join(',')); return this },
        async limit(n: number) {
          const data = tables[name]
          if (data instanceof Error) throw data
          return data ? { data: data.slice(0, n), error: null } : { data: null, error: { message: 'failed' } }
        },
      }
    },
  } as unknown as SupabaseClient
  return { db, queries }
}

async function check(messages: object[], order: Parameters<typeof loadRoundChatReview>[1][number] = line) {
  const { db } = fixture({ inbox_ai_agent_actions: [link], whatsapp_messages: messages })
  return (await loadRoundChatReview(db, [order])).flags.get(order.id)
}

describe('chat hints for scheduled and excluded orders', () => {
  it('flags unsaved promises without interpreting free pieces or packs as extra orders', async () => {
    const lamp = { ...wa, direction: 'out', body: 'Noted, we will change your order to 1 Multi-Function Camping Lamp.' }
    const towels = { ...wa, direction: 'out', body: "Noted, 6 Hair Towels all in Nude Pink. We'll update your order and deliver to Bambous on Monday as planned." }
    expect(await check([lamp], { ...line, qty: 2 })).toBe('quantity')
    expect(await check([lamp], { ...line, qty: 1 })).toBeUndefined()
    expect(await check([towels], { ...line, qty: 2, list_product: 'Hair Towel - B1G1' })).toBe('quantity')
    expect(await check([towels], { ...line, qty: 3, list_product: 'Hair Towel - B1G1' })).toBeUndefined()
    expect(await check([lamp, { ...wa, body: 'Please cancel' }], { ...line, qty: 2 })).toBe('cancellation')
  })
  it('looks up exact booking pairs and returns no phone or message data', async () => {
    const { db, queries } = fixture({
      inbox_ai_agent_actions: [{ ...link, region: null, thread_key: other.thread_key }, link, other],
      whatsapp_messages: [{ ...wa, body: 'Don’t deliver plz' }],
      messenger_messages: [{ ...msg, body: '+230 5000 0002' }],
    })
    const result = await loadRoundChatReview(db, [line, second])
    expect(result).toEqual({ flags: new Map([['item', 'cancellation'], ['second', 'number']]), unavailable: false })
    expect(queries).toContain('and(phone_number_id.eq.11111,wa_id.eq.22222)')
    expect(queries).toContain('and(page_id.eq.33333,psid.eq.22222)')
    expect(queries.filter(s => s === 'inbox_ai_agent_actions')).toHaveLength(1)
  })

  it('flags a cancellation claim even when a more recent number appears', async () => {
    expect(await check([{ ...wa, body: '50000002' }, { ...wa, direction: 'out', body: 'Order cancelled as requested.' }])).toBe('cancellation')
    expect(await check([{ ...wa, body: 'Please cancel my order' }])).toBe('cancellation')
  })

  it('ignores pre-booking messages, cross-page matches, reschedules and external history', async () => {
    expect(await check([
      { ...wa, created_at: booked, body: 'Cancel please' },
      { ...wa, owner: '44444', body: 'Cancel please' },
      { ...wa, customer: '44444', body: 'Cancel please' },
      { ...wa, body: 'Cancel Wednesday, deliver Friday instead' },
      { ...wa, body: "Don't deliver before 4" }, { ...wa, body: 'Please do not cancel' },
      { ...wa, body: 'Pa livre zordi. Demin svp' }, { ...wa, direction: 'out', body: 'Order is not cancelled' },
      { ...wa, type: 'external', body: 'Cancel' }, { ...wa, imported: 'true', body: 'Cancel' },
    ])).toBeUndefined()
  })

  it('requires a different standalone inbound local number after the wrong-number call', async () => {
    expect(await check([{ ...wa, body: '50000002' }], { ...line, wrongNumberAt: null })).toBeUndefined()
    expect(await check([
      { ...wa, body: '50000002', created_at: called }, { ...wa, body: '50000002', direction: 'out' },
      { ...wa, body: 'Transfer 50000002' }, { ...wa, body: '+230 5000-0001' },
      { ...wa, body: '50000002' },
    ])).toBeUndefined()
    expect(await check([{ ...wa, body: '80000002' }, { ...wa, body: '5000000' }])).toBeUndefined()
    expect(await check([{ ...wa, body: '230 212 3456' }])).toBe('number')
  })

  it('does not load any conversation on missing, malformed, or amendment-only links', async () => {
    const { db, queries } = fixture({ inbox_ai_agent_actions: [
      { ...link, region: null }, { ...link, thread_key: 'whatsapp:11111:22222,or(true)' },
    ] })
    expect((await loadRoundChatReview(db, [])).flags.size).toBe(0)
    expect(queries).toEqual([])
    expect((await loadRoundChatReview(db, [line])).flags.size).toBe(0)
    expect(queries).toEqual(['inbox_ai_agent_actions', 'item'])
  })

  it('batches a large queue and matches shared chats to each booking time', async () => {
    const list = Array.from({ length: 76 }, (_, i) => ({ ...line, id: String(i), created_at: i % 2 === 0 ? booked : after }))
    const { db, queries } = fixture({
      inbox_ai_agent_actions: list.map(o => ({ ...link, delivery_id: o.id })),
      whatsapp_messages: [{ ...wa, body: 'Please cancel my order' }],
    })
    const result = await loadRoundChatReview(db, list)
    expect(result.unavailable).toBe(false)
    expect(result.flags.size).toBe(38)
    expect(result.flags.get('74')).toBe('cancellation')
    expect(result.flags.has('75')).toBe(false)
    expect(queries.filter(s => s === 'inbox_ai_agent_actions')).toHaveLength(4)
    expect(queries.filter(s => s === 'whatsapp_messages')).toHaveLength(4)
  })

  it('makes partial results explicit without discarding findings from another channel', async () => {
    const { db } = fixture({
      inbox_ai_agent_actions: [link, other], whatsapp_messages: new Error('network'),
      messenger_messages: [{ ...msg, body: '50000002' }],
    })
    const incomplete = new Set<string>()
    expect(await loadRoundChatReview(db, [line, second], incomplete)).toEqual({ flags: new Map([['second', 'number']]), unavailable: true })
    expect([...incomplete]).toEqual([line.id])
    expect((await loadRoundChatReview(fixture({}).db, [line])).unavailable).toBe(true)
    const limited = fixture({ inbox_ai_agent_actions: [link, { ...link, delivery_id: second.id }], whatsapp_messages: Array(401).fill(wa) })
    const truncated = new Set<string>()
    expect((await loadRoundChatReview(limited.db, [line, { ...second, created_at: after }], truncated)).unavailable).toBe(true)
    expect([...truncated]).toEqual([line.id])
  })
})

const manual = { id: line.id, created_by: 'agent', created_at: booked, medium: 'MBM', reply_token: '12345678-1234-1234-1234-1234567890ab' }
const audit = {
  thread_key: link.thread_key, created_at: '2026-01-06T03:00:03Z', business: 'MBM', user_id: 'agent',
  sent_text: 'Here is your order confirmation: https://www.madebymoris.co/reply/' + manual.reply_token,
}
const stopped = { ...wa, body: 'Pas grave cancel it', created_at: '2026-01-06T02:53:20Z' }
const agreed = { ...wa, direction: 'out', body: 'Ok, your order is cancelled as requested.', created_at: '2026-01-06T02:53:40Z' }

async function fromStaff(messages: object[], audits: object[] = [audit]) {
  const { db, queries } = fixture({
    inbox_ai_agent_actions: [], deliveries: [manual], inbox_reply_audits: audits, whatsapp_messages: messages,
  })
  const result = await loadRoundChatReview(db, [line])
  return { result, queries }
}

describe('manual Quick Order links', () => {
  it('matches only an exact proforma link without returning its contents or putting it in filters', async () => {
    const { result, queries } = await fromStaff([{ ...wa, body: 'Cancel' }])
    expect(result).toEqual({ flags: new Map([['item', 'cancellation']]), unavailable: false })
    expect(queries.join(' ')).not.toContain(manual.reply_token)
    expect(queries).toContain('and(created_at.gte.2026-01-06T03:00:00.000Z,created_at.lte.2026-01-06T03:10:00.000Z)')
    expect(queries).toContain('and(phone_number_id.eq.11111,wa_id.eq.22222)')
  })

  it('skips unrelated, late, ambiguous and forged links before loading a conversation', async () => {
    for (const audits of [
      [audit, { ...audit, thread_key: other.thread_key }],
      [{ ...audit, user_id: 'other' }], [{ ...audit, business: 'DBM' }],
      [{ ...audit, created_at: after }], [{ ...audit, created_at: stopped.created_at }],
      [{ ...audit, sent_text: audit.sent_text + 'a' }],
      [{ ...audit, sent_text: audit.sent_text + ' ' + audit.sent_text }],
      [{ ...audit, sent_text: audit.sent_text.replace('www.madebymoris.co', 'foreign.invalid') }],
      [{ ...audit, sent_text: 'Order for 50000001' }],
      [{ ...audit, thread_key: 'whatsapp:11111:22222,or(true)' }],
    ]) {
      const { result, queries } = await fromStaff([{ ...wa, body: 'Cancel' }], audits)
      expect(result.flags.size).toBe(0)
      expect(queries).not.toContain('whatsapp_messages')
    }
  })

  it('detects a cancellation approved just before manual creation, never from a single earlier turn', async () => {
    const revoked = { ...wa, created_at: '2026-01-06T02:54:00Z', type: 'revoke', body: '' }
    expect((await fromStaff([revoked, agreed, stopped])).result.flags.get(line.id)).toBe('cancellation')
    for (const messages of [
      [agreed], [stopped], [agreed, { ...stopped, created_at: '2026-01-06T02:30:00Z' }],
      [{ ...revoked, type: 'text', body: 'Actually I would like it after all.' }, agreed, stopped],
      [{ ...wa, body: 'I changed my mind, please deliver it.' }, agreed, stopped],
      [agreed, { ...stopped, imported: 'true' }], [{ ...agreed, type: 'external' }, stopped],
    ]) expect((await fromStaff(messages)).result.flags.size).toBe(0)
    expect(await check([agreed, stopped])).toBeUndefined()
  })

  it('still reports the AI-linked cancellation if the manual-order query fails', async () => {
    const { db } = fixture({
      inbox_ai_agent_actions: [link], deliveries: new Error('offline'), whatsapp_messages: [{ ...wa, body: 'Cancel' }],
    })
    const incomplete = new Set<string>()
    expect(await loadRoundChatReview(db, [line, second], incomplete)).toEqual({ flags: new Map([['item', 'cancellation']]), unavailable: true })
    expect([...incomplete]).toEqual([second.id])
  })

  it('does not trust partial proforma audits or infer an order from a matching phone', async () => {
    const oversized = await fromStaff([{ ...wa, body: 'Cancel' }], Array(401).fill(audit))
    expect(oversized.result).toEqual({ flags: new Map(), unavailable: true })
    expect(oversized.queries).not.toContain('whatsapp_messages')
    const { db, queries } = fixture({
      inbox_ai_agent_actions: [], deliveries: [{ ...manual, reply_token: null }],
      inbox_reply_audits: [{ ...audit, sent_order: { contact1: line.contact_1 } }], whatsapp_messages: [{ ...wa, body: 'Cancel' }],
    })
    expect(await loadRoundChatReview(db, [line])).toEqual({ flags: new Map(), unavailable: false })
    expect(queries).not.toContain('whatsapp_messages')
  })
})

describe('two-product Quick Order receipts', () => {
  const owner = AI_AGENT_BUSINESSES.find(b => b.code === 'MBM')!.phoneNumberId
  const first = { ...manual, parent_delivery_id: null, delivery_date: '2026-01-07', active_date: '2026-01-07',
    products: 'Fan', sales_type: 'sale' }
  const child = { ...first, id: second.id, parent_delivery_id: first.id, products: 'Glass', reply_token: 'second-token' }
  const receipt = { ...audit, thread_key: 'whatsapp:' + owner + ':' + wa.customer, channel: 'whatsapp',
    sent_text: audit.sent_text + '\n\nGlass\nhttps://www.madebymoris.co/reply/' + child.reply_token +
      '\n\nTotal for both products is Rs 950. The rider will call you before delivery.' }

  async function checkPair(changes: object = {}, audits: object[] = [receipt], earlier = 0) {
    const list = Array.from({ length: earlier }, (_, i) => ({ ...line, id: String(i), created_at: stopped.created_at }))
    const { db, queries } = fixture({
      inbox_ai_agent_actions: list.map(o => ({ ...link, delivery_id: o.id })),
      deliveries: [first, { ...child, ...changes }], inbox_reply_audits: audits,
      whatsapp_messages: [{ ...wa, owner, body: 'Please cancel' }],
    })
    const result = await loadRoundChatReview(db, [...list, second, line])
    return { result, queries }
  }

  it('checks both lines together even at the batch boundary, without leaking tokens into filters', async () => {
    const { result, queries } = await checkPair({}, [receipt], 23)
    expect(result).toEqual({ flags: new Map([[line.id, 'cancellation'], [second.id, 'cancellation']]), unavailable: false })
    for (const row of [first, child]) expect(queries.join(' ')).not.toContain(row.reply_token)
  })

  it('requires the same two-product insert and two exact links on one verified thread', async () => {
    const text = receipt.sent_text
    for (const change of [
      { parent_delivery_id: null }, { products: 'Fan' }, { sales_type: 'exchange' },
      { created_by: 'other' }, { medium: 'DBM' }, { created_at: '2026-01-06T03:00:00.000001Z' },
      { delivery_date: '2026-01-08' }, { active_date: '2026-01-08' },
    ]) expect((await checkPair(change)).queries).not.toContain('whatsapp_messages')
    for (const audits of [
      [receipt, { ...receipt, thread_key: 'whatsapp:' + owner + ':77777' }],
      [{ ...receipt, channel: 'messenger' }], [{ ...receipt, thread_key: link.thread_key }],
      [{ ...receipt, user_id: 'other' }], [{ ...receipt, business: 'DBM' }], [{ ...receipt, created_at: after }],
      [{ ...receipt, sent_text: text.replace('Total for both', 'Price for both') }],
      [{ ...receipt, sent_text: text.replace('https://www.madebymoris.co/reply/second-token', '') }],
      [{ ...receipt, sent_text: text.replace('www.madebymoris.co', 'foreign.invalid') }],
      [{ ...receipt, sent_text: text.replace(child.reply_token, first.reply_token) }],
      [{ ...receipt, sent_text: text + ' https://www.madebymoris.co/reply/other-token' }],
      [{ ...receipt, sent_text: text + ' https://foreign.invalid/' }],
    ]) expect((await checkPair({}, audits)).queries).not.toContain('whatsapp_messages')
  })
})

it('flags paid offer mismatches even when the requested count matches the number of free and paid pieces', async () => {
  const order = { ...line, list_product: 'Example Tape - B1G1', qty: 1 }
  const one = { ...wa, direction: 'out', body: 'We will change it to 1 offer at Rs 475, so you will get 2 rolls.' }
  const two = { ...wa, direction: 'out', body: 'We’ll reduce it to two paid offers.' }
  expect(await check([one], { ...order, qty: 2 })).toBe('quantity')
  expect(await check([one], order)).toBeUndefined()
  expect(await check([two], order)).toBe('quantity')
  expect(await check([two], { ...order, qty: 2 })).toBeUndefined()
  expect(await check([{ ...one, body: 'We will change your order to 2 pieces.' }], order)).toBeUndefined()
  expect(await check([two, { ...wa, body: 'Please cancel' }], order)).toBe('cancellation')
})
