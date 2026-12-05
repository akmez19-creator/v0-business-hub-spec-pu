import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { CloseRoundContent } from '@/components/contractor/close-round-content'
import { loadRouteOrders, withLateStops } from '@/lib/route-order'

/**
 * Storekeeper › Adjust a contractor's round. The same Results screen the contractor uses, opened on the
 * storekeeper side so he can correct an entry on the contractor's behalf when the van count disagrees
 * (e.g. a "Delivered" that is really a CMS). Every write is stamped with the storekeeper's name.
 */
export default async function StorekeeperRoundPage({ params, searchParams }: { params: Promise<{ contractorId: string }>; searchParams: Promise<{ date?: string; focus?: string }> }) {
  const { contractorId } = await params
  const sp = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const { data: contractor } = await db.from('contractors').select('id, name').eq('id', contractorId).single()
  if (!contractor) redirect('/dashboard/storekeeper/stock-in')
  const { data: riders } = await db.from('riders').select('id, name').eq('contractor_id', contractorId).eq('is_active', true).order('name')
  const riderIds = (riders ?? []).map((r) => r.id)
  const today = muToday()

  // Rounds the storekeeper may adjust: days (up to today) with any outcome or open work on these vans.
  const { data: dayRows } = riderIds.length
    ? await db.from('deliveries').select('active_date').in('rider_id', riderIds).lte('active_date', today).gte('active_date', new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10)).neq('status', 'cancelled')
    : { data: [] }
  const days = [...new Set((dayRows ?? []).map((d) => d.active_date as string))].sort().reverse()
  // A "Fix" link from the van table names the order: open on the round that order belongs to.
  const focusDay = sp.focus ? (await db.from('deliveries').select('active_date').eq('id', sp.focus).maybeSingle()).data?.active_date as string | undefined : undefined
  const selectedDate = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : focusDay ?? days.find((d) => d < today) ?? days[0] ?? today

  const SELECT = 'id, order_code, customer_name, contact_1, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, products, qty, amount, sales_type, notes, status, rider_id, active_date, payment_method, delivered_at, rescheduled_to, delivery_notes, status_updated_at, rte, list_product'
  const { data: orders } = riderIds.length ? await db.from('deliveries').select(SELECT).in('rider_id', riderIds).eq('active_date', selectedDate).neq('status', 'cancelled').order('rte') : { data: [] }
  const { data: attempts } = await db.from('delivery_attempts').select('delivery_id').eq('attempt_date', selectedDate).in('rider_id', riderIds)
  const attemptIds = [...new Set((attempts ?? []).map((a) => a.delivery_id as string))]
  const { data: postponedAway } = riderIds.length && attemptIds.length
    ? await db.from('deliveries').select(SELECT).in('id', attemptIds).gt('rescheduled_to', selectedDate).in('status', ['pending', 'assigned'])
    : { data: [] }
  const { data: products } = await db.from('products').select('id, name, price, bundle_prices').eq('is_active', true).order('name')
  const { data: localities } = await db.from('localities').select('name').eq('is_active', true).order('name')

  const { data: count } = await db.from('cash_collection_sessions').select('expected_cash, collected_cash').eq('contractor_id', contractorId).eq('collection_date', selectedDate).maybeSingle()

  const seen = new Set((orders ?? []).map((o) => o.id))
  const all = [...(orders ?? []), ...(postponedAway ?? []).filter((o) => !seen.has(o.id))]

  return (
    <div className="max-w-4xl mx-auto px-3">
      <CloseRoundContent
        selectedDate={selectedDate}
        availableDates={days.includes(selectedDate) ? days : [selectedDate, ...days]}
        today={today}
        riders={riders ?? []}
        stopOrders={withLateStops(await loadRouteOrders(db, selectedDate, riderIds), all)}
        orders={all.map((o) => ({ ...o, amount: Number(o.amount ?? 0), qty: Number(o.qty ?? 1) }))}
        products={(products ?? []).map((p) => ({ id: p.id, name: p.name, price: Number(p.price ?? 0), bundle_prices: (p.bundle_prices as Record<string, number | string> | null) ?? null }))}
        localities={(localities ?? []).map((l) => l.name)}
        basePath={`/dashboard/storekeeper/round/${contractorId}`}
        title="Adjust round"
        onBehalfOf={contractor.name}
        storeCount={count ? { expected: Number(count.expected_cash || 0), counted: Number(count.collected_cash || 0) } : null}
      />
      <Link href={`/dashboard/storekeeper/shortages?c=${contractorId}`} className="mt-4 flex min-h-11 items-center justify-between rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-2.5 text-sm">
        <span className="font-medium">Cash shortages of {contractor.name}</span>
        <span className="text-xs text-red-500">Open calendar</span>
      </Link>
    </div>
  )
}
