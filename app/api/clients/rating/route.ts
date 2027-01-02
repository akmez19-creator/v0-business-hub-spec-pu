import { openOrderDays, type OrderDates } from '@/lib/inbox/open-order-day'
import { quantityDispatch } from '@/lib/inbox/quantity-dispatch'
import { customerReplyUrl } from '@/lib/customer-brand'
import { mayReuseLastAddress } from '@/lib/inbox/address-history'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { getBadSeverity } from '@/lib/types'
import { NextRequest, NextResponse } from 'next/server'

// CORS headers so the Chrome extension can call this endpoint
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Refresh-Token',
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders })
}

function normalizePhone(raw: string): string {
  let digits = raw.replace(/\D/g, '')
  if (digits.length === 11 && digits.startsWith('230')) digits = digits.slice(3)
  return digits
}

// GET /api/clients/rating?phone=59864326
// Instant rating lookup via the unique phone index — a single indexed point read.
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const rawPhone = searchParams.get('phone') || ''
  let phone = normalizePhone(rawPhone)
  // Messenger threads carry no phone number, so a customer who has ordered
  // before looked like a stranger and their open order was invisible - that is
  // how Ashvin Allock's pending Grip Tape order could not be found while he was
  // asking for a second product. The name is the only key such a thread has.
  const rawName = (searchParams.get('name') || '').trim()

  if (phone.length < 7 && !rawName) {
    return NextResponse.json({ error: 'Invalid phone number' }, { status: 400, headers: corsHeaders })
  }

  const adminDb = createAdminClient()

  // Auth: Bearer token (extension) or cookie session (dashboard)
  let authenticated = false
  const authHeader = request.headers.get('Authorization')
  if (authHeader?.startsWith('Bearer ')) {
    const { data: { user } } = await adminDb.auth.getUser(authHeader.replace('Bearer ', ''))
    authenticated = !!user
  }
  if (!authenticated) {
    const cookieSupabase = await createClient()
    const { data: { user } } = await cookieSupabase.auth.getUser()
    authenticated = !!user
  }
  if (!authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders })
  }

  // A name identifies a customer only when it leads to exactly ONE number.
  // Measured 23 Sep: of 2,287 messenger names present in deliveries, 2,265
  // resolve to a single phone and 22 do not. For those 22 the name is two
  // different people, so the lookup is abandoned rather than guessed - showing
  // a stranger's order on this thread would be far worse than showing none.
  let matchedByName = false
  if (phone.length < 7 && rawName) {
    const { data: byName } = await adminDb
      .from('deliveries')
      .select('contact_1')
      .ilike('customer_name', rawName)
      .not('contact_1', 'is', null)
      .limit(200)
    const numbers = [...new Set((byName || []).map((r: { contact_1: string | null }) => normalizePhone(String(r.contact_1 || ''))).filter((p) => p.length >= 7))]
    if (numbers.length !== 1) {
      return NextResponse.json(
        { found: false, phone: '', rating: 'new', openOrders: [], lastDelivery: null, nameAmbiguous: numbers.length > 1 },
        { headers: corsHeaders },
      )
    }
    phone = numbers[0]
    matchedByName = true
  }

  // Only the Quick Order quantity editor needs a current rider-sheet check.
  const quantityOrder = searchParams.get('quantityOrder')
  if (quantityOrder) {
    const state = await quantityDispatch(adminDb, phone, quantityOrder)
    return NextResponse.json({ state }, { headers: { ...corsHeaders, 'Cache-Control': 'private, no-store' } })
  }

  // Orders still in flight, looked up from deliveries directly rather than from
  // the clients rollup. The rollup's total_orders counts only delivered+CMS
  // (delivery_contribution() scores pending as 0), which is right for RATING a
  // client but reads as "0 orders" on the order form - that is what let two
  // agents each create the same Rs 475 order 55 minutes apart. Rating and
  // "have we seen this person today" are different questions; the second one
  // is answered here.
  // Goes through the RPC, not a .eq() on contact_1: 127 open deliveries store
  // the number with spaces ('5820 7097'), and a literal match would report
  // "no open orders" for precisely the clients most at risk of a duplicate.
  const [{ data: openRows, error: openError }, { data: lastRows }] = await Promise.all([
    adminDb.rpc('get_client_open_orders', { p_phone: phone }),
    // Preserve the actual last drop for history. Reuse is checked separately.
    adminDb.rpc('get_client_last_delivery', { p_phone: phone }),
  ])

  const unavailable = () => NextResponse.json({ error: 'Could not verify current delivery dates. Refresh before changing an order.' },
    { status: 503, headers: corsHeaders })
  if (openError || !Array.isArray(openRows)) return unavailable()

  const last = (lastRows as {
    id: string; customer_name: string | null; contact_2: string | null; locality: string | null
    delivery_notes: string | null; products: string | null; status: string; created_at: string; past_orders: number
  }[] | null)?.[0]
  const lastDelivery = last ? {
    id: last.id,
    customerName: last.customer_name,
    contact2: last.contact_2,
    locality: last.locality,
    addressReusable: await mayReuseLastAddress(adminDb, last),
    notes: last.delivery_notes,
    products: last.products,
    status: last.status,
    createdAt: last.created_at,
    pastOrders: Number(last.past_orders || 0),
  } : null

  const openOrders = (openRows || []).map((o: {
    id: string
    products: string | null
    qty: number | null
    amount: number | null
    delivery_date: string | null
    status: string
    created_at: string
    agent: string | null
    customer_name: string | null
    contact_2: string | null
    locality: string | null
    notes: string | null
    medium: string | null
    parent_delivery_id: string | null
  }) => ({
    id: o.id,
    products: o.products,
    qty: o.qty,
    amount: Number(o.amount || 0),
    createdAt: o.created_at,
    status: o.status,
    agent: o.agent,
    customerName: o.customer_name,
    contact2: o.contact_2,
    locality: o.locality,
    notes: o.notes,
    business: o.medium,
    parentDeliveryId: o.parent_delivery_id,
  }))

  // The customer-facing receipt for each order the card shows. Same public
  // /reply/[token] page the rider shares: a proforma before delivery, an
  // invoice once delivered. The RPCs above do not return the token, so it is
  // read here by id rather than duplicating their phone-normalising logic.
  const openOrderIds = (openOrders as { id: string }[]).map((o) => o.id)
  const receiptIds = [...new Set([...openOrderIds, ...(last ? [last.id as string] : [])])]
  const receipts = new Map<string, string>()
  let dates: OrderDates[] = []
  if (receiptIds.length) {
    const { data: tokenRows, error: readError } = await adminDb
      .from('deliveries')
      .select('id, reply_token, status, delivery_date, active_date, rescheduled_to, reschedule_requested_to, reschedule_validated_at')
      .in('id', receiptIds)
    if (readError && openOrderIds.length) return unavailable()
    dates = tokenRows ?? []
    for (const row of (tokenRows || []) as { id: string; reply_token: string | null }[]) {
      if (row.reply_token) receipts.set(row.id, customerReplyUrl(row.reply_token))
    }
  }
  const days = openOrderDays(openOrderIds, dates)
  if (!days) return unavailable()
  const withReceipts = openOrders.map(o => ({ ...o, ...days.get(o.id), receiptUrl: receipts.get(o.id) ?? null }))
  const lastWithReceipt = lastDelivery ? { ...lastDelivery, receiptUrl: receipts.get(lastDelivery.id) ?? null } : null

  const { data: client } = await adminDb
    .from('clients')
    .select('id, name, phone, region, city, client_status, total_orders, delivered_orders, cms_orders, total_sales, last_order_date')
    .eq('phone', phone)
    .maybeSingle()

  if (!client) {
    // No rollup row yet, but there may still be open orders - a client created
    // minutes ago is exactly the duplicate-prone case, so report them anyway.
    return NextResponse.json({ found: false, phone, rating: 'new', openOrders: withReceipts, lastDelivery: lastWithReceipt, matchedByName }, { headers: corsHeaders })
  }

  const rated = (client.delivered_orders || 0) + (client.cms_orders || 0)
  const deliveredPct = rated > 0 ? Math.round(((client.delivered_orders || 0) / rated) * 100) : null

  // For bad clients, grade how bad by the number of failed (CMS) orders
  const badSeverity = client.client_status === 'bad'
    ? getBadSeverity(client.cms_orders || 0)
    : null

  return NextResponse.json({
    found: true,
    phone,
    // True when the thread had no number and the customer was identified by
    // name, so the panel can say which number the history belongs to.
    matchedByName,
    rating: client.client_status || 'new',
    name: client.name,
    region: client.region || client.city,
    totalOrders: client.total_orders || 0,
    delivered: client.delivered_orders || 0,
    cms: client.cms_orders || 0,
    deliveredPct,
    totalSales: Number(client.total_sales || 0),
    lastOrderDate: client.last_order_date,
    badSeverity,
    // Separate from totalOrders on purpose: totalOrders is the rating figure
    // (delivered + CMS only), these are orders still in flight.
    openOrders: withReceipts,
    lastDelivery: lastWithReceipt,
  }, { headers: corsHeaders })
}
