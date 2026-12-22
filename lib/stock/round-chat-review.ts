import type { SupabaseClient } from '@supabase/supabase-js'
import { isCancellationRequest, hasCancellationClaim } from '../inbox/cancellation-review'
import { localDigits } from '../inbox/number-in-text'

type Order = { id: string; created_at: string; contact_1: string | null; wrongNumberAt: string | null }
type Flag = 'cancellation' | 'number'
type Message = {
  owner: string; customer: string; direction: string; body: string | null; created_at: string
  type?: string; imported?: string
}

const THREAD = /^(messenger|whatsapp):(\d{5,30}):(\d{5,30})$/
const PHONE = /^(?:\+?230[ .-]?)?(?:5(?:[ .-]?\d){7}|[2-4](?:[ .-]?\d){6,7})$/
const BATCH = 24
const LIMIT = 400

// Messages arrive newest first. Use only the most recent standalone number
// after the failed call. A cancellation in the same chat takes precedence.
function review(order: Order, messages: Message[]): Flag | undefined {
  const booked = Date.parse(order.created_at)
  const called = Date.parse(order.wrongNumberAt ?? '')
  let number: string | undefined
  for (const message of messages) {
    const time = Date.parse(message.created_at)
    const text = message.body?.trim()
    if (!(time > booked) || !text || message.type === 'external' || message.imported === 'true') continue
    if (message.direction === 'out' && hasCancellationClaim(text)) return 'cancellation'
    if (message.direction !== 'in') continue
    if (isCancellationRequest(text)) return 'cancellation'
    if (!number && time > called && PHONE.test(text)) number = localDigits(text)
  }
  if (number && number !== localDigits(order.contact_1)) return 'number'
}

// Staff review only. A thread can cover multiple items, so these hints never
// establish a cancellation, change a phone number or decide who gets a rider.
export async function loadRoundChatReview(db: SupabaseClient, orders: Order[]) {
  const flags = new Map<string, Flag>()
  let unavailable = false
  async function scanBatch(batch: Order[]) {
    try {
      const { data: links, error } = await db.from('inbox_ai_agent_actions')
        .select('delivery_id,thread_key,region:order->>region')
        .in('delivery_id', batch.map(o => o.id)).order('id').limit(LIMIT + 1)
      if (error || !links) { unavailable = true; return }
      if (links.length > LIMIT) unavailable = true
      const linked = new Map<string, string>()
      for (const link of links) {
        // Only the original booking has a plan. An amendment is not a new link.
        if (!link.region || linked.has(link.delivery_id)) continue
        linked.set(link.delivery_id, link.thread_key)
      }
      await Promise.all((['messenger', 'whatsapp'] as const).map(async channel => {
        const wa = channel === 'whatsapp'
        const owner = wa ? 'phone_number_id' : 'page_id'
        const customer = wa ? 'wa_id' : 'psid'
        const pairs = new Set<string>()
        const relevant = batch.filter(order => {
          const match = THREAD.exec(linked.get(order.id) ?? '')
          if (!match || match[1] !== channel || (wa && match[3].length > 20)) return false
          if (!Number.isFinite(Date.parse(order.created_at))) { unavailable = true; return false }
          pairs.add(`and(${owner}.eq.${match[2]},${customer}.eq.${match[3]})`)
          return true
        })
        if (!relevant.length) return
        const since = new Date(Math.min(...relevant.map(o => Date.parse(o.created_at)))).toISOString()
        try {
          const query = wa
            ? db.from('whatsapp_messages').select('owner:phone_number_id,customer:wa_id,direction,body,created_at,type,imported:raw->>imported')
            : db.from('messenger_messages').select('owner:page_id,customer:psid,direction,body,created_at')
          const { data, error } = await query.or([...pairs].join(',')).gt('created_at', since)
            .order('created_at', { ascending: false }).order(wa ? 'id' : 'mid', { ascending: false }).limit(LIMIT + 1)
          if (error || !data) { unavailable = true; return }
          if (data.length > LIMIT) unavailable = true
          for (const order of relevant) {
            const messages = data.filter(m => `${channel}:${m.owner}:${m.customer}` === linked.get(order.id))
            const flag = review(order, messages)
            if (flag) flags.set(order.id, flag)
          }
        } catch { unavailable = true }
      }))
    } catch { unavailable = true }
  }
  // A morning with hundreds of calls outstanding should not produce a
  // waterfall or send a burst of unrestricted requests to the inbox.
  let next = 0
  const worker = async () => {
    while (next < orders.length) {
      const start = next
      next += BATCH
      await scanBatch(orders.slice(start, next))
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, Math.ceil(orders.length / BATCH)) }, worker))
  return { flags, unavailable }
}
