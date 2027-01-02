import type { SupabaseClient } from '@supabase/supabase-js'
import { AI_AGENT_BUSINESSES } from '../inbox-ai-agent/contract'
import { isCancellationRequest, hasCancellationClaim } from '../inbox/cancellation-review'
import { localDigits } from '../inbox/number-in-text'
import { orderQuantityClaim } from '../inbox/quantity-change-review'
import type { ChatFlag } from './round-review'

type Order = {
  id: string; created_at: string; contact_1: string | null; wrongNumberAt: string | null
  qty?: number | null; list_product?: string | null
}
type Message = {
  owner: string; customer: string; direction: string; body: string | null; created_at: string
  type?: string; imported?: string
}

const THREAD = /^(messenger|whatsapp):(\d{5,30}):(\d{5,30})$/
const PHONE = /^(?:\+?230[ .-]?)?(?:5(?:[ .-]?\d){7}|[2-4](?:[ .-]?\d){6,7})$/
const BATCH = 24
const LIMIT = 400
const TEN_MINUTES = 10 * 60_000
const PAIR_LINK = /(?:^|\s)https:\/\/www\.madebymoris\.co\/reply\/([a-zA-Z0-9_-]{8,100})(?=$|\s)/g
const CONFIRMATION_LINK = /(?:^|\s)https:\/\/(?:(?:www\.)?(?:madebymoris\.co|akmez\.tech)|madebymoris\.vercel\.app)\/reply\/([a-zA-Z0-9_-]{8,100})(?=$|\s|[.,!?](?:\s|$))/g

// Quick Order sends the unique proforma link separately. Match the exact
// outgoing URL to the order in memory. Never put a token in a query URL,
// return one to the caller, or use a phone/name search to select a thread.
async function manualLinks(db: SupabaseClient, missing: Order[], linked: Map<string, string>, exact: Set<string>) {
  if (!missing.length) return
  const { data: rows, error } = await db.from('deliveries')
    .select('id,created_at,created_by,medium,reply_token,parent_delivery_id,delivery_date,active_date,sales_type,products')
    .in('id', missing.map(o => o.id)).limit(missing.length)
  if (error || !rows || rows.length !== missing.length) throw new Error('Could not check manual bookings')
  const booked = rows.filter(row => row.created_by && row.reply_token && Number.isFinite(Date.parse(row.created_at)))
  if (!booked.length) return
  // Sparse old bookings can span months. Limit the read to the ten minutes
  // following each booking, with the existing batch ceiling on filter size.
  const windows = booked.map(row => {
    const start = Date.parse(row.created_at)
    return `and(created_at.gte.${new Date(start).toISOString()},created_at.lte.${new Date(start + TEN_MINUTES).toISOString()})`
  })
  const { data: audits, error: failed } = await db.from('inbox_reply_audits')
    .select('user_id,business,channel,created_at,thread_key,sent_text')
    .in('user_id', [...new Set(booked.map(row => row.created_by))])
    .or([...new Set(windows)].join(','))
    .like('sent_text', '%/reply/%').order('id').limit(LIMIT + 1)
  if (failed || !audits || audits.length > LIMIT) throw new Error('Incomplete booking audits')
  const byToken = new Map(booked.map(row => [row.reply_token, row]))
  const candidates = audits.map(audit => {
    const text: string = audit.sent_text
    const pair = text.includes('Total for both products is Rs ')
    const tokens = [...text.matchAll(pair ? PAIR_LINK : CONFIRMATION_LINK)].map(m => m[1])
    if (!pair) return { audit, tokens: tokens.length === 1 && text.split('/reply/').length === 2 ? tokens : [] }

    // Only the Quick Order parent and its paid second line, in receipt
    // order, may share a two-link audit. Never guess from one valid URL.
    const parent = byToken.get(tokens[0])
    const child = byToken.get(tokens[1])
    const thread = THREAD.exec(audit.thread_key)
    const business = AI_AGENT_BUSINESSES.find(b => b.code === audit.business)
    const valid = tokens.length === 2 && tokens[0] !== tokens[1] && text.split('/reply/').length === 3 &&
      text.match(/https?:\/\//gi)?.length === 2 && business && thread && thread[1] === audit.channel &&
      thread[2] === (thread[1] === 'messenger' ? business.pageId : business.phoneNumberId) &&
      parent && child && parent.parent_delivery_id === null && child.parent_delivery_id === parent.id &&
      parent.created_by === child.created_by && parent.created_at === child.created_at &&
      parent.medium === audit.business && child.medium === parent.medium &&
      parent.delivery_date && child.delivery_date === parent.delivery_date &&
      parent.active_date && child.active_date === parent.active_date &&
      parent.sales_type === 'sale' && child.sales_type === 'sale' && parent.products && child.products &&
      parent.products !== child.products
    return { audit, tokens: valid ? tokens : [] }
  })
  for (const row of booked) {
    const threads = new Set<string>()
    for (const { audit, tokens } of candidates) {
      const elapsed = Date.parse(audit.created_at) - Date.parse(row.created_at)
      if (!(elapsed >= 0 && elapsed <= TEN_MINUTES) || audit.user_id !== row.created_by ||
          (audit.business && audit.business !== row.medium)) continue
      if (tokens.includes(row.reply_token)) threads.add(audit.thread_key)
    }
    if (threads.size !== 1) continue
    linked.set(row.id, [...threads][0])
    exact.add(row.id)
  }
}

// Messages arrive newest first. Use only the most recent standalone number
// after the failed call. A cancellation in the same chat takes precedence.
function review(order: Order, messages: Message[], manualLink: boolean): ChatFlag | undefined {
  const booked = Date.parse(order.created_at)
  const called = Date.parse(order.wrongNumberAt ?? '')
  let number: string | undefined
  let acknowledged = false
  let checkBeforeBooking = manualLink
  let promised: ReturnType<typeof orderQuantityClaim> = null
  for (const message of messages) {
    const time = Date.parse(message.created_at)
    const text = message.body?.trim()
    if (message.type === 'external' || message.imported === 'true' || message.type === 'revoke') continue
    // A manual order can be entered just after staff agreed to cancel. Only
    // flag a request AND a later acknowledgement, with no new customer turn.
    if (time <= booked) {
      if (!checkBeforeBooking || time <= booked - TEN_MINUTES) break
      if (message.direction === 'out' && hasCancellationClaim(text)) acknowledged = true
      if (message.direction !== 'in') continue
      if (acknowledged && isCancellationRequest(text)) return 'cancellation'
      break
    }
    if (!(time > booked)) continue
    if (message.direction === 'in') checkBeforeBooking = false
    if (!text) continue
    if (message.direction === 'out') {
      if (hasCancellationClaim(text)) return 'cancellation'
      if (order.qty && promised === null) promised = orderQuantityClaim(text)
    }
    if (message.direction !== 'in') continue
    if (isCancellationRequest(text)) return 'cancellation'
    if (!number && time > called && PHONE.test(text)) number = localDigits(text)
  }
  if (number && number !== localDigits(order.contact_1)) return 'number'
  // A promise can describe either the packages or their contents. A match
  // to either count is insufficient evidence of a missed amendment.
  if (promised && order.qty && promised.count !== order.qty) {
    if (promised.paidOffers) return 'quantity'
    const label = order.list_product ?? ''
    const pieces = /\bB1G1\b/i.test(label) ? 2 : Number(/\bset of (\d+)\b/i.exec(label)?.[1] ?? 1)
    if (promised.count !== order.qty * pieces) return 'quantity'
  }
}

// Staff review only. A thread can cover multiple items, so these hints never
// establish a cancellation, change a phone number or decide who gets a rider.
export async function loadRoundChatReview(db: SupabaseClient, orders: Order[], unavailableIds?: Set<string>) {
  const flags = new Map<string, ChatFlag>()
  let unavailable = false
  const incomplete = (affected: Order[]) => {
    if (!affected.length) return
    unavailable = true
    for (const o of affected) unavailableIds?.add(o.id)
  }
  async function scanBatch(batch: Order[]) {
    try {
      const { data: links, error } = await db.from('inbox_ai_agent_actions')
        .select('delivery_id,thread_key,region:order->>region')
        .in('delivery_id', batch.map(o => o.id)).order('id').limit(LIMIT + 1)
      if (error || !links) { incomplete(batch); return }
      const linked = new Map<string, string>()
      for (const link of links) {
        // Only the original booking has a plan. An amendment is not a new link.
        if (!link.region || linked.has(link.delivery_id)) continue
        linked.set(link.delivery_id, link.thread_key)
      }
      const exact = new Set<string>()
      const missing = batch.filter(o => !linked.has(o.id))
      if (links.length > LIMIT) incomplete(missing)
      else {
        try { await manualLinks(db, missing, linked, exact) }
        catch { incomplete(missing) }
      }
      const sinceOrder = (o: Order) => Date.parse(o.created_at) - (exact.has(o.id) ? TEN_MINUTES : 0)
      await Promise.all((['messenger', 'whatsapp'] as const).map(async channel => {
        const wa = channel === 'whatsapp'
        const owner = wa ? 'phone_number_id' : 'page_id'
        const customer = wa ? 'wa_id' : 'psid'
        const pairs = new Set<string>()
        const relevant = batch.filter(order => {
          const match = THREAD.exec(linked.get(order.id) ?? '')
          if (!match || match[1] !== channel || (wa && match[3].length > 20)) return false
          if (!Number.isFinite(Date.parse(order.created_at))) { incomplete([order]); return false }
          pairs.add(`and(${owner}.eq.${match[2]},${customer}.eq.${match[3]})`)
          return true
        })
        if (!relevant.length) return
        const since = new Date(Math.min(...relevant.map(sinceOrder))).toISOString()
        try {
          const query = wa
            ? db.from('whatsapp_messages').select('owner:phone_number_id,customer:wa_id,direction,body,created_at,type,imported:raw->>imported')
            : db.from('messenger_messages').select('owner:page_id,customer:psid,direction,body,created_at')
          const { data, error } = await query.or([...pairs].join(',')).gt('created_at', since)
            .order('created_at', { ascending: false }).order(wa ? 'id' : 'mid', { ascending: false }).limit(LIMIT + 1)
          if (error || !data) { incomplete(relevant); return }
          if (data.length > LIMIT) {
            const cutoff = Date.parse(data[LIMIT].created_at)
            incomplete(relevant.filter(o => !Number.isFinite(cutoff) || sinceOrder(o) < cutoff))
          }
          for (const order of relevant) {
            const messages = data.filter(m => `${channel}:${m.owner}:${m.customer}` === linked.get(order.id))
            const flag = review(order, messages, exact.has(order.id))
            if (flag) flags.set(order.id, flag)
          }
        } catch { incomplete(relevant) }
      }))
    } catch { incomplete(batch) }
  }
  // A morning with hundreds of calls outstanding should not produce a
  // waterfall or send a burst of unrestricted requests to the inbox.
  const sorted = [...orders].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  let next = 0
  const worker = async () => {
    while (next < orders.length) {
      const start = next
      next += BATCH
      // Keep an isolated two-row insert together without raising the batch limit.
      if (next < sorted.length && sorted[next - 1].created_at === sorted[next].created_at &&
          sorted[next - 2].created_at !== sorted[next].created_at &&
          sorted[next + 1]?.created_at !== sorted[next].created_at) next--
      await scanBatch(sorted.slice(start, next))
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, Math.ceil(orders.length / BATCH)) }, worker))
  return { flags, unavailable }
}
