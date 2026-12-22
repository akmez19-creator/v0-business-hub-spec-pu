import { planningDay } from '@/lib/planning-day'
import { assignPoolLikeLastRound } from '@/lib/pool-assign'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { AssignDayContent } from '@/components/storekeeper/assign-day-content'
import { RoundCallSummary } from '@/components/storekeeper/round-call-summary'
import { loadAddressReviews } from '@/lib/dispatch-address'
import { canDispatchOrder, ROUND_ASSIGNABLE_STATUSES, ROUND_DISPATCH_FIELDS } from '@/lib/stock/live-opening-rows'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'

/**
 * Storekeeper › Assign day. Orders of the chosen day with no rider, grouped by
 * route, each route pre-filled with the rider the weekly scenario names
 * (day exception > standing contractor, via that contractor's self-rider).
 */
export default async function AssignDayPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const params = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const today = muToday()
  // Same rule as Stock Out: once today's round has left, the screen opens on the next working day.
  const { planDay, tomorrow } = await planningDay(db)
  const date = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : planDay
  // Pre-fill ONLY for today onwards, and only when something is actually unassigned. Running it for every browsed
  // date (a) rewrote PAST days' assignments and (b) made each date change slow (29 Oct scenario, 5 Nov).
  if (date >= today) {
    const { count } = await db.from('deliveries').select('id', { count: 'exact', head: true }).eq('active_date', date).is('rider_id', null).in('status', ['pending', 'assigned']).or(`manual_unassigned_on.is.null,manual_unassigned_on.neq.${date}`)
    if ((count ?? 0) > 0) await assignPoolLikeLastRound(db, date, user.id)
  }

  const [dayOrders, { data: localities }, { data: routes }, { data: contractors }, { data: riders }, { data: exceptions }] = await Promise.all([
    fetchAll((from, to) => db.from('deliveries').select(`id, order_code, customer_name, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, products, product_id, list_product, qty, amount, rte, rider_id, stock_out, manual_unassigned_on, created_at, contact_1, riders(name), stock_out_at, replacement_from_van, reschedule_stock_mode, delivery_date, rescheduled_to, ${ROUND_DISPATCH_FIELDS}`).eq('active_date', date).in('status', ROUND_ASSIGNABLE_STATUSES).order('id').range(from, to)),
    db.from('localities').select('id, name, route_id, contractor_id'),
    db.from('delivery_routes').select('id, name, sort_order').eq('is_active', true).order('sort_order'),
    db.from('contractors').select('id, name').eq('is_active', true),
    db.from('riders').select('id, name, contractor_id').eq('is_active', true).order('name'),
    db.from('region_day_assignments').select('locality_id, contractor_id').eq('place_date', date),
  ])

  const ready = date >= today ? dayOrders.filter(canDispatchOrder) : dayOrders
  const addressReviews = date >= today ? await loadAddressReviews(db, ready, date) : null
  const eligible = addressReviews?.holds.size ? ready.filter((row) => !addressReviews.holds.has(row.id)) : ready
  const open = eligible.filter((order) => !order.rider_id)
  const assignedRows = eligible.filter((order) => order.rider_id)
  const { data: daysOff } = await db.from('rider_days_off').select('rider_id').eq('off_date', date)
  const locByName = new Map((localities ?? []).map((l) => [l.name.toLowerCase(), l]))
  const exceptionByLocality = new Map((exceptions ?? []).map((e) => [e.locality_id, e.contractor_id]))
  const contractorName = new Map((contractors ?? []).map((c) => [c.id, c.name]))
  const selfRider = (contractorId: string | null | undefined) => {
    if (!contractorId) return null
    const name = contractorName.get(contractorId)?.toLowerCase()
    return (riders ?? []).find((r) => r.contractor_id === contractorId && r.name.toLowerCase() === name) ?? (riders ?? []).find((r) => r.contractor_id === contractorId) ?? null
  }

  // Group the open orders by route; decide the pre-filled rider per route from the scenario.
  const groups = new Map<string, { routeId: string; routeName: string; orders: typeof open; scenario: string | null; suggestedRiderId: string | null }>()
  for (const o of open ?? []) {
    const loc = locByName.get((o.locality || '').toLowerCase())
    const routeId = (loc?.route_id as string | null) ?? 'none'
    if (!groups.has(routeId)) {
      const route = (routes ?? []).find((r) => r.id === routeId)
      groups.set(routeId, { routeId, routeName: route?.name ?? 'No route', orders: [], scenario: null, suggestedRiderId: null })
    }
    groups.get(routeId)!.orders!.push(o)
  }
  for (const g of groups.values()) {
    // Day exception wins over the standing contractor; the most common answer across the route's orders.
    const votes = new Map<string, number>()
    for (const o of g.orders ?? []) {
      const loc = locByName.get((o.locality || '').toLowerCase())
      const cid = (loc && exceptionByLocality.get(loc.id)) || loc?.contractor_id || null
      if (cid) votes.set(cid, (votes.get(cid) || 0) + 1)
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
    g.scenario = best ? contractorName.get(best) ?? null : null
    g.suggestedRiderId = g.orders?.some((o) => o.manual_unassigned_on === date) ? null : selfRider(best)?.id ?? null
  }

  const loadByRider = new Map<string, number>()
  for (const r of assignedRows ?? []) loadByRider.set(r.rider_id, (loadByRider.get(r.rider_id) || 0) + 1)

  return (
    <AssignDayContent
      date={date}
      today={today}
      tomorrow={tomorrow}
      groups={[...groups.values()].map((g) => ({ ...g, manuallyUnassigned: (g.orders ?? []).filter((o) => o.manual_unassigned_on === date).length, orders: (g.orders ?? []).map((o) => ({
        id: o.id, order_code: o.order_code, customer_name: o.customer_name, locality: o.locality, delivery_verified_addresses: o.delivery_verified_addresses,
        address_pin_recheck: o.address_pin_recheck, products: o.products, rte: o.rte, qty: Number(o.qty ?? 1), amount: Number(o.amount ?? 0),
      })) })).sort((a, b) => b.orders.length - a.orders.length)}
      riders={(riders ?? []).map((r) => ({ id: r.id, name: r.name, contractor: contractorName.get(r.contractor_id) ?? '', load: loadByRider.get(r.id) ?? 0 })).sort((a, b) => b.load - a.load || a.name.localeCompare(b.name))}
      alreadyAssigned={assignedRows.length}
      excludedCount={dayOrders.length - eligible.length}
      callSummary={addressReviews && <RoundCallSummary db={db} date={date}
        assignment={{ orders: dayOrders, reviews: addressReviews }}
        showExceptions={user.email?.toLowerCase() !== AI_AGENT_EMAIL && (profile.role === 'admin' || profile.approved === true)}
        canReview={profile.role === 'admin' || (profile.role === 'manager' && profile.approved === true)} />}
      offRiderIds={(daysOff ?? []).map((o) => o.rider_id as string)}
      localityInfo={Object.fromEntries((localities ?? []).map((l) => [l.name.toLowerCase(), { route: (routes ?? []).find((r) => r.id === l.route_id)?.name ?? 'No route', routeOrder: (routes ?? []).find((r) => r.id === l.route_id)?.sort_order ?? 999, scenario: contractorName.get(exceptionByLocality.get(l.id) ?? l.contractor_id ?? '') ?? null }]))}
      assigned={(assignedRows ?? []).map((o) => ({ id: o.id, order_code: o.order_code, customer_name: o.customer_name, locality: o.locality, delivery_verified_addresses: o.delivery_verified_addresses, address_pin_recheck: o.address_pin_recheck, products: o.products, qty: Number(o.qty ?? 1), amount: Number(o.amount ?? 0), rte: o.rte, rider_id: o.rider_id as string, loaded: !!o.stock_out }))}
    />
  )
}
