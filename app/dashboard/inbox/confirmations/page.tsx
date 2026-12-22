import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { exactProductId } from '@/lib/orders/product-identity'
import { mauritiusNow } from '@/lib/business-date'
import { cmsQuote } from '@/lib/cms/quote'
import { upcomingDeliveryDates, type Holiday, type QuickOrderProduct } from '@/lib/orders/quick-order'
import { hhmm, windowLabel } from '@/lib/time-windows'
import { confirmationQueueScope, HOTLINE, isEarlierRoundConfirmation, type ConfirmCallRecord, type ConfirmOutcome } from '@/lib/confirmation-calls'
import { ConfirmationCalls, type ConfirmOrder } from '@/components/inbox/confirmation-calls'
import { hasUsableDeliveryPin, verifiedAddress } from '@/lib/delivery-address'
import { loadAddressReviews } from '@/lib/dispatch-address'
import { isAiAgent } from '@/lib/inbox-ai-agent/identity'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Confirmation calls | Lead Desk' }

const ROLES = ['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office']

/**
 * Lead Desk includes new or postponed bookings and unresolved call retries for still-open orders,
 * even when the original delivery day passed before the retry became due.
 */
export default async function ConfirmationsPage({ searchParams }: { searchParams: Promise<{ day?: string | string[]; focus?: string | string[] }> }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, name, approved').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role) || (!profile.approved && profile.role !== 'admin') || await isAiAgent(user.id)) redirect('/dashboard')

  const loadedAt = Date.now()
  const { today, earliestDay, filter } = confirmationQueueScope(loadedAt)
  const { day, focus } = await searchParams
  const focusId = focus === undefined ? undefined : typeof focus === 'string' && /^[a-f0-9-]{36}$/i.test(focus) ? focus.toLowerCase() : ''
  const roundDay = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T00:00:00Z`).toJSON()?.slice(0, 10) === day ? day : null
  const query = db
    .from('deliveries')
    .select('id, order_code, customer_name, contact_1, contact_2, products, product_id, qty, amount, locality, active_date, delivery_date, reschedule_at, medium, status, sales_type, created_at, created_by, client_lat, client_lng, location_source, address_pin_recheck, delivery_verified_addresses(detail, locality, verified_at), updated_at, rider_id, notes, stock_out, payment_status, payment_method, followup:order_confirmation_calls()')
    .in('status', ['pending', 'assigned'])
    .or('sales_type.is.null,sales_type.neq.refund')
    .order('active_date')
    .order('created_at')
    .order('id')
    .limit(800)
  if (roundDay) query.eq('active_date', roundDay)
  else query.gte('active_date', earliestDay).in('followup.outcome', ['no_answer', 'callback']).or(filter)
  const { data: orders, error: ordersError } = await query
  if (ordersError) throw ordersError
  if (roundDay) {
    for (let offset = orders?.length ?? 0; offset > 0 && offset % 800 === 0;) {
      const { data: more, error } = await query.range(offset, offset + 799)
      if (error) throw error
      if (!more?.length) break
      orders!.push(...more)
      offset += more.length
    }
  }

  const ids = (orders ?? []).map((o) => o.id as string)
  const localityNames = [...new Set((orders ?? []).map((o) => String(o.locality ?? '').trim()).filter(Boolean))]
  const productIds = [...new Set((orders ?? []).map((o) => o.product_id as string | null).filter(Boolean))] as string[]
  const creatorIds = [...new Set((orders ?? []).map((o) => o.created_by as string | null).filter(Boolean))] as string[]
  const [callResults, { data: locs }, { data: products }, { data: settings }, { data: creators }, { data: catalogueRows }, addressReviews] = await Promise.all([
    Promise.all(Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => db.from('order_confirmation_calls').select('delivery_id, outcome, attempts, retry_at, called_at, called_by_name, receipt_name, pin_requested, note, result_reason, no_answer_history').in('delivery_id', ids.slice(i * 200, (i + 1) * 200)))),
    localityNames.length ? db.from('localities').select('id, name').in('name', localityNames) : Promise.resolve({ data: [] }),
    productIds.length ? db.from('products').select('id, name, price, bundle_prices, is_b1g1, has_variants, product_variants(attribute_value)').in('id', productIds) : Promise.resolve({ data: [] }),
    db.from('extension_settings').select('page_mappings, holidays, cutoff_time, delivery_day_scheme, pinned_delivery_date').eq('id', 1).maybeSingle(),
    creatorIds.length ? db.from('profiles').select('id, name').in('id', creatorIds) : Promise.resolve({ data: [] }),
    db.from('products').select('id, name, price, bundle_prices, is_b1g1, has_variants, sold_out').eq('is_active', true).order('name'),
    loadAddressReviews(db, orders ?? []),
  ])
  const locIds = (locs ?? []).map((l) => l.id as string)
  const { data: windows } = locIds.length ? await db.from('locality_time_windows').select('locality_id, start_time, end_time').in('locality_id', locIds) : { data: [] }

  const windowByLocality = new Map<string, string>()
  for (const l of locs ?? []) {
    const w = (windows ?? []).find((x) => x.locality_id === l.id)
    if (w) windowByLocality.set(String(l.name).trim().toLowerCase(), windowLabel(hhmm(w.start_time as string), hhmm(w.end_time as string)))
  }
  const pageNames = new Map(((settings?.page_mappings ?? []) as { code?: string; match?: string }[]).filter((m) => m.code).map((m) => [m.code!, m.match || m.code!]))
  const productById = new Map((products ?? []).map((p) => [p.id as string, p as QuickOrderProduct]))
  const creatorName = new Map((creators ?? []).map((p) => [p.id as string, (p.name as string | null) ?? null]))
  const calls = callResults.flatMap(({ data, error }) => {
    if (error) throw error
    return data ?? []
  })
  const requestedPins = new Set(calls.filter((call) => call.pin_requested).map((call) => call.delivery_id))
  const callOf = new Map(calls.map((c) => [c.delivery_id as string, {
    outcome: c.outcome as ConfirmOutcome, attempts: Number(c.attempts) || 1, retryAt: c.retry_at as string | null, calledAt: c.called_at as string,
    calledByName: c.called_by_name as string | null, receiptName: c.receipt_name as string | null, note: c.note as string | null,
    reason: c.result_reason, unansweredHistory: Array.isArray(c.no_answer_history) ? c.no_answer_history : [],
  } satisfies ConfirmCallRecord]))

  const rows: ConfirmOrder[] = (orders ?? []).map((o) => {
    // Historical edits may have changed the ordered text without its catalogue ID.
    const linked = o.product_id ? productById.get(o.product_id as string) : null
    const product = linked && exactProductId(o.products ?? '', [linked]) ? linked : null
    const qty = Math.max(1, Number(o.qty) || 1)
    const amount = Number(o.amount) || 0
    // One more unit, priced with the catalogue's own bundle tiers - the offer the agent can make on the call.
    const quote = product && (o.sales_type ?? 'sale') === 'sale' ? cmsQuote(product, qty + 1) : null
    const plusOne = quote && 'amount' in quote ? quote.amount - amount : 0
    const medium = (o.medium as string | null) ?? ''
    const previousCall = callOf.get(o.id as string) ?? null
    const earlierRound = isEarlierRoundConfirmation(previousCall, o.reschedule_at)
    return {
      id: o.id as string,
      code: o.order_code as string | null,
      customer: (o.customer_name as string | null) ?? '',
      phone: (o.contact_1 as string | null) ?? '',
      phone2: (o.contact_2 as string | null) ?? '',
      product: (o.products as string | null) ?? '',
      productId: product?.id ?? null,
      itemLocked: !!o.stock_out || o.payment_status === 'paid' || o.payment_method === 'already_paid',
      qty,
      amount,
      locality: (o.locality as string | null) ?? '',
      day: o.active_date as string,
      window: windowByLocality.get(String(o.locality ?? '').trim().toLowerCase()) ?? null,
      page: pageNames.get(medium) ?? medium ?? '',
      hotline: HOTLINE[medium] ?? null,
      hasPin: hasUsableDeliveryPin(o),
      pinRecheck: o.address_pin_recheck === true,
      pinRequested: requestedPins.has(o.id),
      address: verifiedAddress(o),
      addressReview: previousCall?.outcome === 'wrong_number' || previousCall?.outcome === 'cancelled' ? undefined : addressReviews.holds.get(o.id),
      revision: { updatedAt: o.updated_at, riderId: o.rider_id, day: o.active_date },
      withRider: !!o.rider_id,
      enteredBy: o.created_by ? creatorName.get(o.created_by as string) ?? null : null,
      salesType: (o.sales_type as string | null) ?? 'sale',
      offer: plusOne > 0 ? { qty: qty + 1, extra: plusOne, total: amount + plusOne } : null,
      // The day it is going out now (a postponed order keeps its first delivery_date).
      deliveryDate: String(o.active_date ?? o.delivery_date ?? '').slice(0, 10),
      notes: (o.notes as string | null) ?? '',
      postponedFrom: o.delivery_date && String(o.delivery_date).slice(0, 10) !== String(o.active_date).slice(0, 10) ? String(o.delivery_date).slice(0, 10) : null,
      earlierRound,
      call: previousCall && earlierRound ? { ...previousCall, outcome: 'callback', attempts: 1, retryAt: null, reason: null, note: 'The previous confirmation was for a different delivery day. Confirm the new date.' } : previousCall,
    }
  })

  const holidays: Holiday[] = Array.isArray(settings?.holidays) ? settings.holidays : []
  const deliveryDays = upcomingDeliveryDates(mauritiusNow(), settings?.cutoff_time ?? '20:00', settings?.delivery_day_scheme ?? {}, holidays, 4, settings?.pinned_delivery_date)
  return <ConfirmationCalls key={focusId} focusId={focusId} addressCheckUnavailable={addressReviews.unavailable} orders={rows} roundDay={roundDay} agentName={(profile.name as string | null) ?? 'the team'} catalogue={(catalogueRows ?? []) as QuickOrderProduct[]} today={today} loadedAt={loadedAt} holidays={holidays} deliveryDays={deliveryDays} />
}
