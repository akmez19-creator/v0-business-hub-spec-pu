import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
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

describe('chat hints for orders outside the round', () => {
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
    expect(await loadRoundChatReview(db, [line, second])).toEqual({ flags: new Map([['second', 'number']]), unavailable: true })
    expect((await loadRoundChatReview(fixture({}).db, [line])).unavailable).toBe(true)
    const limited = fixture({ inbox_ai_agent_actions: [link], whatsapp_messages: Array(401).fill(wa) })
    expect((await loadRoundChatReview(limited.db, [line])).unavailable).toBe(true)
  })
})
