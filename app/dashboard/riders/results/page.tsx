import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday, SYSTEM_LIVE_FROM } from '@/lib/business-date'
import { RiderMobileLayout } from '@/components/rider/mobile-layout'
import { CloseRoundContent } from '@/components/contractor/close-round-content'
import { loadRouteOrders, withLateStops } from '@/lib/route-order'

/**
 * The rider's own "Close the round" (Kheyur under Hishaam): same screen and same logic as the contractor's
 * Results page - Delivered / Other item / CMS / Postpone / No stock - limited to HIS orders. Money, stock,
 * hand-backs and the van panel are written exactly as when the contractor records them.
 */
export default async function RiderResultsPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const params = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('*').eq('id', user.id).single()
  if (!profile) redirect('/auth/login')
  const { data: rider } = await db.from('riders').select('id, name').eq('profile_id', user.id).maybeSingle()
  if (!rider) redirect('/dashboard/riders')

  const today = muToday()
  const { data: openDays } = await db.from('deliveries').select('active_date').eq('rider_id', rider.id).in('status', ['pending', 'assigned']).gte('active_date', SYSTEM_LIVE_FROM).lte('active_date', today)
  const days = [...new Set((openDays ?? []).map((d) => d.active_date as string))].sort().reverse()
  const selectedDate = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : days[days.length - 1] ?? today

  const cols = 'id, order_code, customer_name, contact_1, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, products, qty, amount, sales_type, notes, status, rider_id, active_date, payment_method, delivered_at, rescheduled_to, delivery_notes, status_updated_at, rte, list_product, reschedule_by, reschedule_reason, reschedule_at'
  const { data: orders } = await db.from('deliveries').select(cols).eq('rider_id', rider.id).eq('active_date', selectedDate).neq('status', 'cancelled').order('rte')
  const { data: attempts } = await db.from('delivery_attempts').select('delivery_id').eq('attempt_date', selectedDate).eq('rider_id', rider.id)
  const attemptIds = [...new Set((attempts ?? []).map((a) => a.delivery_id as string))]
  const { data: postponedAway } = attemptIds.length
    ? await db.from('deliveries').select(cols).in('id', attemptIds).gt('rescheduled_to', selectedDate).in('status', ['pending', 'assigned'])
    : { data: [] }
  const { data: products } = await db.from('products').select('id, name, price, bundle_prices').eq('is_active', true).order('name')
  const { data: localities } = await db.from('localities').select('name').eq('is_active', true).order('name')

  const seen = new Set((orders ?? []).map((o) => o.id))
  const all = [...(orders ?? []), ...(postponedAway ?? []).filter((o) => !seen.has(o.id))]

  return (
    <RiderMobileLayout profile={profile}>
      <CloseRoundContent
        selectedDate={selectedDate}
        availableDates={days.includes(selectedDate) ? days : [selectedDate, ...days]}
        today={today}
        currentUserId={user.id}
        riders={[rider]}
        stopOrders={withLateStops(await loadRouteOrders(db, selectedDate, [rider.id]), all)}
        orders={all.map((o) => ({ ...o, amount: Number(o.amount ?? 0), qty: Number(o.qty ?? 1) }))}
        products={(products ?? []).map((p) => ({ id: p.id, name: p.name, price: Number(p.price ?? 0), bundle_prices: (p.bundle_prices as Record<string, number | string> | null) ?? null }))}
        localities={(localities ?? []).map((l) => l.name)}
        basePath="/dashboard/riders/results"
        title="My results"
      />
    </RiderMobileLayout>
  )
}
