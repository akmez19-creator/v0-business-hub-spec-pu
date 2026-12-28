import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { listSalesCachedMessages } from '@/lib/messenger/cache'
import { listSalesMessages } from '@/lib/whatsapp/store'
import { normaliseMessages } from '@/lib/inbox/lead-actions'
import type { UnifiedThread } from '@/lib/inbox/unified'
import { priceFor, setSize, type QuickOrderProduct } from '@/lib/orders/quick-order'
import { HOLD_LABELS, type ActionRow } from './contract'
import { toAction } from './store'

/**
 * The admin timeline joins stored conversation events with the existing
 * staff, AI, order and call history. Older messages never supply extra phone
 * numbers or links to orders.
 */
export type HistoryEvent =
  | { kind: 'message'; at: string; from: 'customer' | 'business'; text: string; attachments: number; note: string | null }
  | { kind: 'ad'; at: string; adName: string | null; adId: string; product: string | null; linked: boolean; price: number | null; setSize: number; isB1g1: boolean; adStatus: string | null }
  | { kind: 'ai'; at: string; decision: ActionRow['decision']; reason: string | null; detail: string | null; customerText: string | null; reply: string | null; deliveryId: string | null; flagged: boolean; flagNote: string | null }
  | { kind: 'human'; at: string; who: string; text: string; origin: string | null; editedDraft: boolean; orderAction: string | null }
  | { kind: 'order'; at: string; id: string; code: string | null; products: string; qty: number; amount: number; locality: string | null; deliveryDate: string | null; activeDate: string | null; status: string | null; salesType: string | null; createdBy: string }
  | { kind: 'change'; at: string; deliveryId: string; field: string; from: string | null; to: string | null; by: string; reason: string | null }
  | { kind: 'call'; at: string; deliveryId: string; outcome: string; by: string | null; note: string | null }

export type ThreadHistory = {
  threadKey: string
  channel: 'messenger' | 'whatsapp' | 'comment'
  phones: string[]
  events: HistoryEvent[]
  /** Parts of the picture that could not be read, named so nobody assumes they are empty. */
  gaps: string[]
}

function parseKey(threadKey: string): { channel: 'messenger'; pageId: string; psid: string } | { channel: 'whatsapp'; phoneNumberId: string; waId: string } | { channel: 'comment' } {
  const m = /^messenger:(\d+):(\d+)$/.exec(threadKey)
  if (m) return { channel: 'messenger', pageId: m[1], psid: m[2] }
  const w = /^whatsapp:(\d+):(\d+)$/.exec(threadKey)
  if (w) return { channel: 'whatsapp', phoneNumberId: w[1], waId: w[2] }
  return { channel: 'comment' }
}

/** Mauritian numbers as the orders store them (8 digits) plus the international form. */
function phoneForms(digits: string): string[] {
  const d = digits.replace(/\D/g, '')
  const local = d.startsWith('230') && d.length === 11 ? d.slice(3) : d.length === 8 ? d : null
  return local ? [...new Set([local, `230${local}`, `+230${local}`])] : d ? [d] : []
}

const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? null : String(v))

export async function loadThreadHistory(threadKey: string): Promise<ThreadHistory> {
  const db = createAdminClient()
  const key = parseKey(threadKey)
  const events: HistoryEvent[] = []
  const gaps: string[] = []

  // 1. The conversation itself.
  if (key.channel === 'messenger') {
    const thread = { channel: 'messenger', pageId: key.pageId, recipientId: key.psid, nativeId: key.psid } as unknown as UnifiedThread
    try {
      const { messages, hasMore } = await listSalesCachedMessages(key.pageId, key.psid)
      if (hasMore) gaps.push(`Older messages exist. The timeline includes the newest ${messages.length.toLocaleString('en-GB')} Messenger messages.`)
      for (const m of normaliseMessages(thread, { messages })) {
        if (!m.createdAt) continue
        events.push({ kind: 'message', at: m.createdAt, from: m.fromBusiness ? 'business' : 'customer', text: m.text, attachments: m.attachments.length, note: null })
      }
    } catch {
      gaps.push('Messenger messages could not be read.')
    }
  } else if (key.channel === 'whatsapp') {
    const thread = { channel: 'whatsapp', phoneNumberId: key.phoneNumberId, recipientId: key.waId, nativeId: key.waId } as unknown as UnifiedThread
    try {
      const { messages, hasMore } = await listSalesMessages(key.waId, key.phoneNumberId)
      for (const m of normaliseMessages(thread, { messages })) {
        if (!m.createdAt) continue
        const note = m.deleted ? 'deleted by the customer' : m.unavailable ? 'unreadable (reaction, view-once or unsupported)' : m.edited ? 'edited - these are the final words' : m.reaction ? `reacted ${m.reaction}` : null
        events.push({ kind: 'message', at: m.createdAt, from: m.fromBusiness ? 'business' : 'customer', text: m.text, attachments: m.attachments.length, note })
      }
      if (hasMore) gaps.push(`Older messages exist. The timeline includes the newest ${messages.length.toLocaleString('en-GB')} WhatsApp messages.`)
    } catch {
      gaps.push('WhatsApp messages could not be read.')
    }
  } else {
    gaps.push('A comment thread has no message history beyond the comment and the replies below.')
  }

  // 1b. Every ad the customer came in from, with the product the Ads hub links it
  // to and that product's price today - the AI's starting point on each visit.
  if (key.channel !== 'comment') {
    const customerId = key.channel === 'messenger' ? key.psid : key.waId
    const { data: clicks, error: clicksError } = await db.from('inbox_ad_clicks').select('ad_id, ad_name, clicked_at, created_at').eq('channel', key.channel).eq('customer_id', customerId).order('clicked_at', { ascending: true }).limit(50)
    if (clicksError) gaps.push(`Ad clicks could not be read: ${clicksError.message}`)
    const adIds = [...new Set((clicks ?? []).map((c) => String(c.ad_id)).filter(Boolean))]
    if (adIds.length) {
      const { data: links } = await db.from('page_post_ads').select('ad_id, product, product_id, ad_status').in('ad_id', adIds)
      const linkByAd = new Map((links ?? []).map((l) => [String(l.ad_id), l]))
      const productIds = [...new Set((links ?? []).map((l) => l.product_id).filter((id): id is string => typeof id === 'string'))]
      const { data: products } = productIds.length ? await db.from('products').select('id, name, price, bundle_prices, is_b1g1').in('id', productIds) : { data: [] }
      const productById = new Map((products ?? []).map((p) => [String(p.id), p]))
      for (const click of clicks ?? []) {
        const link = linkByAd.get(String(click.ad_id))
        const product = link?.product_id ? productById.get(String(link.product_id)) : undefined
        const pack = product ? setSize(product as QuickOrderProduct) : 0
        events.push({
          kind: 'ad', at: String(click.clicked_at ?? click.created_at), adId: String(click.ad_id), adName: str(click.ad_name),
          product: product ? String(product.name) : str(link?.product), linked: Boolean(product),
          price: product ? priceFor(product as QuickOrderProduct, pack || 1) : null, setSize: pack, isB1g1: Boolean(product?.is_b1g1), adStatus: str(link?.ad_status),
        })
      }
    }
  }

  // 2. Every AI verdict on the thread.
  const { data: actionRows, error: actionsError } = await db.from('inbox_ai_agent_actions').select('*').eq('thread_key', threadKey).neq('decision', 'pending').order('created_at', { ascending: true }).limit(300)
  if (actionsError) gaps.push(`AI decisions could not be read: ${actionsError.message}`)
  const actions = ((actionRows ?? []) as Parameters<typeof toAction>[0][]).map(toAction)
  for (const a of actions) {
    events.push({
      kind: 'ai', at: a.decidedAt ?? a.createdAt, decision: a.decision, reason: a.reason ? HOLD_LABELS[a.reason] ?? a.reason : null, detail: a.reasonDetail,
      customerText: a.customerText, reply: a.replyText, deliveryId: a.deliveryId, flagged: Boolean(a.flaggedAt), flagNote: a.flagNote,
    })
  }

  // 3. What people sent from the inbox, and who.
  const { data: audits, error: auditsError } = await db.from('inbox_reply_audits').select('id, created_at, user_id, sent_text, ai_draft, origin, order_action').eq('thread_key', threadKey).order('created_at', { ascending: true }).limit(300)
  if (auditsError) gaps.push(`Inbox replies could not be read: ${auditsError.message}`)
  const userIds = new Set<string>()
  for (const row of audits ?? []) if (row.user_id) userIds.add(String(row.user_id))

  // 4. Orders on the customer's phone(s): the WhatsApp id, plus any number the AI read.
  const phones = new Set<string>()
  if (key.channel === 'whatsapp') for (const p of phoneForms(key.waId)) phones.add(p)
  for (const a of actions) {
    const contact = a.order?.contact1 ?? a.assist?.order?.contact1
    if (contact) for (const p of phoneForms(contact)) phones.add(p)
  }
  type DeliveryRow = { id: string; order_code: string | null; customer_name: string | null; products: string | null; qty: number | null; amount: number | string | null; locality: string | null; delivery_date: string | null; active_date: string | null; status: string | null; sales_type: string | null; created_at: string; created_by: string | null; medium: string | null }
  let deliveries: DeliveryRow[] = []
  if (phones.size) {
    const { data, error } = await db.from('deliveries').select('id, order_code, customer_name, products, qty, amount, locality, delivery_date, active_date, status, sales_type, created_at, created_by, medium')
      .or([...phones].flatMap((p) => [`contact_1.eq.${p}`, `contact_2.eq.${p}`]).join(',')).order('created_at', { ascending: true }).limit(50)
    if (error) gaps.push(`Orders could not be read: ${error.message}`)
    deliveries = (data ?? []) as DeliveryRow[]
  }
  const byAction = new Set(deliveries.map((d) => d.id))
  for (const a of actions) if (a.deliveryId && !byAction.has(a.deliveryId)) {
    const { data } = await db.from('deliveries').select('id, order_code, customer_name, products, qty, amount, locality, delivery_date, active_date, status, sales_type, created_at, created_by, medium').eq('id', a.deliveryId).maybeSingle()
    if (data) deliveries.push(data as DeliveryRow)
  }
  for (const d of deliveries) if (d.created_by) userIds.add(d.created_by)

  const deliveryIds = deliveries.map((d) => d.id)
  let changes: { delivery_id: string; changed_by: string | null; field: string; old_value: string | null; new_value: string | null; reason: string | null; created_at: string }[] = []
  let calls: { delivery_id: string; outcome: string | null; called_by_name: string | null; called_at: string | null; note: string | null }[] = []
  if (deliveryIds.length) {
    const [{ data: changeRows, error: changesError }, { data: callRows, error: callsError }] = await Promise.all([
      db.from('delivery_change_log').select('delivery_id, changed_by, field, old_value, new_value, reason, created_at').in('delivery_id', deliveryIds).order('created_at', { ascending: true }).limit(300),
      db.from('order_confirmation_calls').select('delivery_id, outcome, called_by_name, called_at, note').in('delivery_id', deliveryIds),
    ])
    if (changesError) gaps.push(`Order changes could not be read: ${changesError.message}`)
    if (callsError) gaps.push(`Confirmation calls could not be read: ${callsError.message}`)
    changes = (changeRows ?? []) as typeof changes
    calls = (callRows ?? []) as typeof calls
    for (const c of changes) if (c.changed_by) userIds.add(c.changed_by)
  }

  // Names for every person involved, in one read.
  const names = new Map<string, string>()
  if (userIds.size) {
    const { data: profiles } = await db.from('profiles').select('id, name, email').in('id', [...userIds])
    for (const p of profiles ?? []) names.set(String(p.id), String(p.name || p.email || 'Staff'))
  }
  const who = (id: string | null | undefined) => (id ? names.get(id) ?? 'Staff' : 'Unknown')

  for (const row of audits ?? []) {
    const sent = str(row.sent_text) ?? ''
    const draft = str(row.ai_draft) ?? ''
    events.push({ kind: 'human', at: String(row.created_at), who: who(str(row.user_id)), text: sent, origin: str(row.origin), editedDraft: Boolean(draft) && Boolean(sent) && draft.trim() !== sent.trim(), orderAction: str(row.order_action) })
  }
  for (const d of deliveries) {
    events.push({
      kind: 'order', at: d.created_at, id: d.id, code: d.order_code, products: d.products ?? '', qty: Number(d.qty ?? 0), amount: Number(d.amount ?? 0), locality: d.locality,
      deliveryDate: d.delivery_date, activeDate: d.active_date, status: d.status, salesType: d.sales_type, createdBy: d.medium === 'ai' ? 'AI Agent' : who(d.created_by),
    })
  }
  for (const c of changes) events.push({ kind: 'change', at: c.created_at, deliveryId: c.delivery_id, field: c.field, from: c.old_value, to: c.new_value, by: who(c.changed_by), reason: c.reason })
  for (const c of calls) if (c.called_at) events.push({ kind: 'call', at: c.called_at, deliveryId: c.delivery_id, outcome: c.outcome ?? 'unknown', by: c.called_by_name, note: c.note })

  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return { threadKey, channel: key.channel, phones: [...phones].filter((p) => p.length === 8), events, gaps }
}

// The admin dialog asks for one page at a time. The list starts on the
// newest page and retains chronological order, including tied timestamps.
// A stable upper bound keeps fresh messages from shifting older pages.
export function historyPage(history: ThreadHistory, requested: number, until?: number) {
  const size = 120
  const events = until === undefined ? history.events : history.events.filter(e => Date.parse(e.at) <= until)
  const total = events.length
  const pages = Math.max(1, Math.ceil(total / size))
  const page = Math.min(pages - 1, Math.max(0, requested))
  const end = total - size * page
  const start = Math.max(0, end - size)
  const counts = { ads: 0, messages: 0, ai: 0, human: 0, orders: 0 }
  for (const e of events) {
    if (e.kind === 'ad') counts.ads++
    if (e.kind === 'message') counts.messages++
    if (e.kind === 'ai') counts.ai++
    if (e.kind === 'human') counts.human++
    if (e.kind === 'order') counts.orders++
  }
  return {
    ...history, events: events.slice(start, end), counts, page, pages, total,
    pageSize: size,
    until: until ?? (total ? Date.parse(events[total - 1].at) : Date.now()),
  }
}

export type ThreadHistoryPage = ReturnType<typeof historyPage>
