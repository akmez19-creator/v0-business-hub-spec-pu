import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/server'
import { loadDeliveryConversation } from '@/lib/inbox/delivery-conversation'
import { sendRequest } from '@/lib/inbox-ai-agent/client'
import type { ReplyAudit } from '@/lib/inbox/reply-audit'

export const dynamic = 'force-dynamic'

const ROLES = ['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office']

/**
 * The order's contact number turned out wrong (Sam Sam, AK-1016728: booked on
 * another Sam Sam's number, the confirmation call reached a stranger, the rider
 * went out with it). Two actions, both by a person:
 *  - ask:   send the customer, on the conversation this order came from, a
 *           message asking for the right number; noted on the call record.
 *  - apply: write the number they gave on the order (through the amendment
 *           route, so it is logged and the call is reopened).
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ success: false, error: 'Not signed in' }, { status: 401 })
  const { data: profile } = await supabase.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !ROLES.includes(String(profile.role)) || !(profile.approved === true || profile.role === 'admin') || user.email?.toLowerCase() === 'ai-agent@akmez.system') {
    return NextResponse.json({ success: false, error: 'Not allowed' }, { status: 403 })
  }
  let body: { action?: string; deliveryId?: string; number?: string }
  try { body = (await request.json()) as typeof body } catch { return NextResponse.json({ success: false, error: 'Invalid body' }, { status: 400 }) }
  const deliveryId = typeof body.deliveryId === 'string' && /^[0-9a-f-]{36}$/i.test(body.deliveryId) ? body.deliveryId : ''
  if (!deliveryId) return NextResponse.json({ success: false, error: 'deliveryId required' }, { status: 400 })

  const admin = createAdminClient()
  const { data: order } = await admin.from('deliveries').select('id, order_code, customer_name, contact_1, status, medium').eq('id', deliveryId).maybeSingle()
  if (!order) return NextResponse.json({ success: false, error: 'Order not found' }, { status: 404 })
  const origin = new URL(request.url).origin
  const forward = { Cookie: request.headers.get('cookie') ?? '', 'Content-Type': 'application/json' }

  if (body.action === 'apply') {
    const res = await fetch(`${origin}/api/inbox/order-amendment`, { method: 'POST', headers: forward, body: JSON.stringify({ id: deliveryId, contact1: order.contact_1, newContact1: body.number ?? '' }) })
    const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string; changed?: string[] }
    if (!res.ok || !json.success) return NextResponse.json({ success: false, error: json.error ?? `HTTP ${res.status}` }, { status: res.ok ? 400 : res.status })
    return NextResponse.json({ success: true, changed: json.changed ?? [] })
  }

  if (body.action !== 'ask') return NextResponse.json({ success: false, error: 'Unknown action' }, { status: 400 })
  // The resolver is read-only and gated for All Deliveries operators; this route already checked the caller.
  const conversation = await loadDeliveryConversation(deliveryId, { email: user.email ?? undefined, role: 'admin', approved: true })
  const thread = conversation.match === 'linked' || (conversation.match === 'phone' && conversation.threads.length === 1) ? conversation.threads[0] : null
  const first = (order.customer_name ?? '').trim().split(/\s+/)[0]
  // Both languages in one short message: the thread's language is not known here.
  const text = `Hello${first ? ` ${first}` : ''}, the number on your order${order.order_code ? ` ${order.order_code}` : ''} is not reaching you. Could you send us your correct contact number for the rider please?\nBonjour, le numéro sur votre commande n'est pas le bon. Pouvez-vous nous envoyer votre bon numéro de contact pour le livreur svp ?`
  if (!thread) {
    // No chat to answer in: hand the team the message and a WhatsApp link per number on the order,
    // to send from the business phone (the app cannot open a new WhatsApp conversation by itself).
    const { data: numbers } = await admin.from('deliveries').select('contact_1, contact_2').eq('id', deliveryId).maybeSingle()
    const links = [...new Set([numbers?.contact_1, numbers?.contact_2].map((p) => String(p ?? '').replace(/\D/g, '').replace(/^230(?=\d{7,8}$)/, '')).filter((p) => /^\d{7,8}$/.test(p)))]
      .map((p) => ({ phone: p, url: `https://wa.me/230${p}?text=${encodeURIComponent(text)}` }))
    return NextResponse.json({
      success: false,
      error: conversation.match === 'name' ? 'Only a name match was found, not this customer for sure - open the Lead Desk and check before writing.' : 'No chat is linked to this order, so the app cannot send it by itself.',
      fallback: { text, links },
    }, { status: 409 })
  }
  const audit: ReplyAudit = {
    customerName: order.customer_name ?? null, customerText: null, business: order.medium ?? null,
    aiDraft: null, aiNotice: null, aiError: null, origin: 'manual', similarity: null,
    orderAction: 'none', salesType: null, aiOrder: null, sentOrder: null, touchedFields: [], amendments: null, hasAttachment: false,
  }
  const req = sendRequest(thread, text, audit)
  if ('error' in req) return NextResponse.json({ success: false, error: req.error }, { status: 409 })
  const res = await fetch(`${origin}${req.path}`, { method: 'POST', headers: forward, body: JSON.stringify(req.body) })
  const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string }
  if (!res.ok || !json.success) return NextResponse.json({ success: false, error: json.error ?? `HTTP ${res.status}` }, { status: res.ok ? 400 : res.status })
  const stamp = new Date().toISOString()
  const { data: call } = await admin.from('order_confirmation_calls').select('note').eq('delivery_id', deliveryId).maybeSingle()
  await admin.from('order_confirmation_calls').update({ note: [call?.note, `Asked for the right number on ${thread.channel === 'whatsapp' ? 'WhatsApp' : 'Messenger'} (${stamp.slice(0, 16).replace('T', ' ')} UTC)`].filter(Boolean).join(' | ').slice(0, 1000) }).eq('delivery_id', deliveryId)
  return NextResponse.json({ success: true, channel: thread.channel })
}
