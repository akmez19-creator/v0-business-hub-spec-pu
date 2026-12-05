import { SYSTEM_LIVE_FROM } from '@/lib/business-date'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { ContractorMobileLayout } from '@/components/contractor/mobile-layout'
import { CloseRoundContent } from '@/components/contractor/close-round-content'
import { loadRouteOrders, withLateStops } from '@/lib/route-order'

/**
 * "Close the round": the contractor records Delivered / CMS / Postpone for
 * every order of a finished day that still has no outcome - the in-app
 * version of the rider's result sheet. Defaults to the most recent day with
 * open work on his vans (yesterday's round when he opens it in the morning).
 */
export default async function CloseRoundPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const params = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await supabase.from('profiles').select('*').eq('id', user.id).single()
  if (!profile) redirect('/dashboard')

  const { data: byProfile } = await supabase.from('contractors').select('*').eq('profile_id', user.id).maybeSingle()
  const contractor = byProfile ?? (profile.contractor_id ? (await supabase.from('contractors').select('*').eq('id', profile.contractor_id).single()).data : null)
  if (!contractor) redirect('/dashboard')

  const { data: riders } = await supabase.from('riders').select('id, name').eq('contractor_id', contractor.id).eq('is_active', true).order('name')
  const riderIds = (riders ?? []).map((r) => r.id)
  const today = muToday()

  // Days (up to today) that still have open work on his vans.
  const { data: openDays } = riderIds.length
    ? await supabase.from('deliveries').select('active_date').in('rider_id', riderIds).in('status', ['pending', 'assigned']).gte('active_date', SYSTEM_LIVE_FROM).lte('active_date', today)
    : { data: [] }
  const days = [...new Set((openDays ?? []).map((d) => d.active_date as string))].sort().reverse()
  // Open on the OLDEST unfinished round (yesterday's results come before today's), not the newest.
  const selectedDate = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : days[days.length - 1] ?? today

  const { data: orders } = riderIds.length
    ? await supabase
        .from('deliveries')
        .select('id, order_code, customer_name, contact_1, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, products, qty, amount, sales_type, notes, status, rider_id, active_date, payment_method, delivered_at, rescheduled_to, delivery_notes, status_updated_at, rte, list_product, reschedule_by, reschedule_reason, reschedule_at')
        .in('rider_id', riderIds)
        .eq('active_date', selectedDate)
        .neq('status', 'cancelled')
        .order('rte')
    : { data: [] }

  // Orders postponed OFF this round: every postponement leaves a `delivery_attempts` row dated the round it
  // failed, so that history (not `delivery_date`, which may be later than the round) says which belong here.
  const { data: attempts } = await supabase.from('delivery_attempts').select('delivery_id').eq('attempt_date', selectedDate).in('rider_id', riderIds)
  const attemptIds = [...new Set((attempts ?? []).map((a) => a.delivery_id as string))]
  const { data: postponedAway } = riderIds.length && attemptIds.length
    ? await supabase
        .from('deliveries')
        .select('id, order_code, customer_name, contact_1, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, products, qty, amount, sales_type, notes, status, rider_id, active_date, payment_method, delivered_at, rescheduled_to, delivery_notes, status_updated_at, rte, list_product, reschedule_by, reschedule_reason, reschedule_at')
        .in('id', attemptIds)
        .gt('rescheduled_to', selectedDate)
        .in('status', ['pending', 'assigned'])
    : { data: [] }

  // Catalogue for the "client took another product" case. `products` has no SELECT policy for contractors,
  // so it is read server-side with the service role (names + prices only, nothing sensitive).
  const { data: products } = await createAdminClient().from('products').select('id, name, price, bundle_prices').eq('is_active', true).order('name')
  const { data: localities } = await createAdminClient().from('localities').select('name').eq('is_active', true).order('name')

  // The store's count of this round, so the sheet ends on the same figure as the shortage calendar.
  const { data: count } = await createAdminClient().from('cash_collection_sessions').select('expected_cash, collected_cash').eq('contractor_id', contractor.id).eq('collection_date', selectedDate).maybeSingle()

  const seen = new Set((orders ?? []).map((o) => o.id))
  const all = [...(orders ?? []), ...(postponedAway ?? []).filter((o) => !seen.has(o.id))]

  return (
    <ContractorMobileLayout profile={{ name: profile.name, email: profile.email }} companyName={contractor.name} photoUrl={contractor.photo_url}>
      <CloseRoundContent
        selectedDate={selectedDate}
        availableDates={days.includes(selectedDate) ? days : [selectedDate, ...days]}
        today={today}
        currentUserId={user.id}
        riders={riders ?? []}
        stopOrders={withLateStops(await loadRouteOrders(createAdminClient(), selectedDate, riderIds), all)}
        orders={all.map((o) => ({ ...o, amount: Number(o.amount ?? 0), qty: Number(o.qty ?? 1) }))}
        products={(products ?? []).map((p) => ({ id: p.id, name: p.name, price: Number(p.price ?? 0), bundle_prices: (p.bundle_prices as Record<string, number | string> | null) ?? null }))}
        localities={(localities ?? []).map((l) => l.name)}
        storeCount={count ? { expected: Number(count.expected_cash || 0), counted: Number(count.collected_cash || 0) } : null}
      />
    </ContractorMobileLayout>
  )
}
