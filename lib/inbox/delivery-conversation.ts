import 'server-only'

import { fromMessenger, fromWhatsApp, type UnifiedThread } from '@/lib/inbox/unified'
import { findCachedCustomerConversations } from '@/lib/messenger/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { listContacts, listContactsForScopes } from '@/lib/whatsapp/store'

export type DeliveryConversation = {
  orderId: string
  orderCode: string | null
  /** The number the order carries, so the inbox can spot a corrected one in the chat. */
  orderPhone?: string | null
  match: 'linked' | 'phone' | 'name' | 'none' | 'unavailable'
  threads: UnifiedThread[]
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const THREAD_KEY = /^(messenger|whatsapp):(\d{5,30}):(\d{5,30})$/

function comparablePhone(value: string | null): string {
  const digits = (value ?? '').replace(/\D/g, '').replace(/^00/, '')
  return /^230\d{8}$/.test(digits) ? digits.slice(3) : digits
}

export async function loadDeliveryConversation(
  orderId: string,
  viewer: { email?: string; role: string; approved: boolean | null } | null,
): Promise<DeliveryConversation> {
  const empty: DeliveryConversation = { orderId, orderCode: null, match: 'unavailable', threads: [] }
  // The backing reader bypasses RLS, so require the same operator access as All Deliveries.
  if (!UUID.test(orderId) || !viewer || viewer.email?.toLowerCase() === 'ai-agent@akmez.system' ||
      !(viewer.role === 'admin' || viewer.role === 'manager' && viewer.approved)) return empty

  try {
    const db = createAdminClient()
    const { data: order, error } = await db.from('deliveries')
      .select('order_code,customer_name,contact_1,contact_2').eq('id', orderId).maybeSingle()
    if (error || !order) return empty
    empty.orderCode = order.order_code
    empty.orderPhone = order.contact_1

    const { data: actions, error: linkError } = await db.from('inbox_ai_agent_actions')
      .select('thread_key').eq('delivery_id', orderId).order('created_at', { ascending: false }).limit(20)
    if (linkError) return empty
    for (const key of new Set(actions.map((action) => action.thread_key))) {
      const [, channel, owner, customer] = THREAD_KEY.exec(key ?? '') ?? []
      if (channel === 'messenger') {
        const [row] = await findCachedCustomerConversations({ pageId: owner, psid: customer })
        if (row) return { ...empty, match: 'linked', threads: [fromMessenger(row)] }
      } else if (channel === 'whatsapp' && customer.length <= 20) {
        const [row] = await listContactsForScopes([{ phoneNumberId: owner, waId: customer }])
        if (row) return { ...empty, match: 'linked', threads: [fromWhatsApp(row)] }
      }
    }

    const phones = [...new Set([order.contact_1, order.contact_2].map(comparablePhone).filter((p) => /^\d{8,15}$/.test(p)))]
    const [contacts, messenger] = await Promise.all([
      Promise.all(phones.map((phone) => listContacts(100, phone))),
      order.customer_name?.trim() ? findCachedCustomerConversations({ name: order.customer_name.trim() }) : [],
    ])
    const whatsapp = [...new Map(contacts.flat().filter((row) => phones.includes(comparablePhone(row.waId)))
      .map((row) => [`${row.phoneNumberId}:${row.waId}`, fromWhatsApp(row)])).values()]
    if (whatsapp.length) return { ...empty, match: 'phone', threads: whatsapp }
    if (messenger.length) return { ...empty, match: 'name', threads: messenger.map(fromMessenger) }
    return { ...empty, match: 'none' }
  } catch {
    return empty
  }
}
