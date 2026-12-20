'use server'

import { carriedOnLastRound } from '@/lib/stock-auto-keep'
import { muToday } from '@/lib/business-date'
import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { z } from 'zod'
import { checkedDispatchRows, loadAddressReviews, ADDRESS_CHECK_REQUIRED } from '@/lib/dispatch-address'
import { canDispatchOrder, ROUND_ASSIGNABLE_STATUSES, ROUND_DISPATCH_FIELDS } from '@/lib/stock/live-opening-rows'
import { fetchAll } from '@/lib/supabase/fetch-all'

const ROLES = ['storekeeper', 'admin', 'manager']
const unassignInput = z.object({ date: z.string().date(), riderId: z.string().uuid(), ids: z.array(z.string().uuid()).optional() })
const unassignResult = z.union([
  z.object({ ids: z.array(z.string().uuid()), kept: z.number() }),
  z.object({ released: z.number(), kept: z.number() }),
  z.object({ changed: z.literal(true) }),
])

export async function unassignRiderDeliveries(date: string, riderId: string, ids?: string[]) {
  const input = unassignInput.safeParse({ date, riderId, ids })
  if (!input.success) return { error: 'Invalid day or rider.' }
  if (date < muToday()) return { error: 'Closed days cannot be changed.' }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in.' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role)) return { error: 'Not allowed.' }

  const { data, error } = await db.rpc('unassign_rider_deliveries', {
    p_date: date, p_rider: riderId, p_actor: user.id, p_expected_ids: ids ?? null,
  })
  const result = unassignResult.safeParse(data)
  if (error || !result.success) return { error: 'Could not check or unassign these orders. Try again.' }
  if ('changed' in result.data) return { error: 'These orders have changed. Open Unassign all again to review the latest list.' }
  if ('released' in result.data) {
    for (const path of ['/dashboard/storekeeper/assign-day', '/dashboard/storekeeper/stock-out', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(path)
  }
  return result.data
}

export interface RouteRiderChoice {
  /** delivery_routes.id, or 'none' for orders whose region has no route. */
  routeId: string
  riderId: string
}

/**
 * Storekeeper assigns a day: every order of `date` that has no rider yet is
 * given the rider chosen for its route (the "weekly scenario" pre-fills the
 * choice; the storekeeper can override per route).
 *
 * Writes what the contractor's own assign does (`rider_id`, `contractor_id`,
 * `assigned_*`, status `assigned`), and records the day in the allocation
 * calendar (`region_day_assignments`, one row per region of the route) so the
 * weekly view and the order resolver see the same decision.
 */
export async function assignDayRoutes(date: string, choices: RouteRiderChoice[]) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role)) return { error: 'Only the storekeeper or an admin can assign a day' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Bad date' }

  const riderIds = [...new Set(choices.map((c) => c.riderId).filter(Boolean))]
  const { data: riders } = await db.from('riders').select('id, contractor_id').in('id', riderIds)
  const riderMap = new Map((riders ?? []).map((r) => [r.id, r.contractor_id as string | null]))

  const candidates = await fetchAll((from, to) => db
    .from('deliveries')
    .select(`id, locality, stock_out, delivery_verified_addresses(detail, locality, verified_at), ${ROUND_DISPATCH_FIELDS}`)
    .eq('active_date', date)
    .is('rider_id', null)
    .in('status', ROUND_ASSIGNABLE_STATUSES)
    .order('id').range(from, to))
  const open = date < muToday() ? candidates : await checkedDispatchRows(db, candidates.filter(canDispatchOrder), date)
  const { data: localities } = await db.from('localities').select('id, name, route_id')
  const routeOfLocality = new Map((localities ?? []).map((l) => [l.name.toLowerCase(), { id: l.id as string, routeId: (l.route_id as string | null) ?? 'none' }]))

  const now = new Date().toISOString()
  let assigned = 0
  for (const choice of choices) {
    if (!choice.riderId) continue
    const ids = (open ?? [])
      .filter((d) => (routeOfLocality.get((d.locality || '').toLowerCase())?.routeId ?? 'none') === choice.routeId)
      .map((d) => d.id)
    if (ids.length) {
      const { data: moved, error } = await db
        .from('deliveries')
        .update({ rider_id: choice.riderId, contractor_id: riderMap.get(choice.riderId) ?? null, assigned_by: user.id, assigned_at: now, status: 'assigned', status_updated_at: now, updated_at: now, manual_unassigned_on: null })
        .in('id', ids)
        .eq('active_date', date)
        .is('rider_id', null)
        .in('status', ['pending', 'assigned'])
        .select('id')
      if (error) return { error: error.message }
      assigned += moved?.length ?? 0
      // GIVING A RIDER ORDERS FOR A DAY MEANS HE WORKS THAT DAY (owner, 13 Nov: 213 orders assigned to Saqib,
      // Hishaam, Tarik and Ouwais went back to the pool the moment Stock Out was opened). They had been marked
      // "Not working" earlier that evening, and Stock Out releases every order held by a rider with that mark.
      // The later, explicit assignment wins: the mark is removed.
      await db.from('rider_days_off').delete().eq('rider_id', choice.riderId).eq('off_date', date)
    }
    // Calendar: the route's regions belong to this rider's contractor on that day.
    const contractorId = riderMap.get(choice.riderId)
    if (contractorId && choice.routeId !== 'none') {
      const members = (localities ?? []).filter((l) => l.route_id === choice.routeId)
      if (members.length) {
        await db.from('region_day_assignments').upsert(
          members.map((l) => ({ place_date: date, locality_id: l.id, contractor_id: contractorId, created_by: user.id, updated_at: now })),
          { onConflict: 'place_date,locality_id' },
        )
      }
    }
  }

  for (const p of ['/dashboard/storekeeper/assign-day', '/dashboard/storekeeper/stock-out', '/dashboard/admin/allocation', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(p)
  return { success: true, assigned }
}

/**
 * "This rider is not working on <date>": every order still on his name for that day (including the ones he
 * postponed onto it himself) goes back to the unassigned pool so the storekeeper can give it to a rider who
 * is on the road. With no needs left, his carry-over panel shows all his stock as returning (owner's rule).
 */
export async function releaseRiderForDay(date: string, riderId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, name') .eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role)) return { error: 'Not allowed' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Bad date' }
  const { data: rider } = await db.from('riders').select('name').eq('id', riderId).single()
  const now = new Date().toISOString()
  // Remember the day off: a postponement landing on this day later must not stick to him either.
  await db.from('rider_days_off').upsert({ rider_id: riderId, off_date: date, set_by: user.id }, { onConflict: 'rider_id,off_date' })
  // Orders whose goods already went out with him: the ORDER moves to another rider, the GOODS do not - they
  // stay on his van until the storekeeper takes them back, so they must keep showing on his return list.
  const { data: toRelease } = await db
    .from('deliveries')
    .select('id, order_code, products, qty, stock_out, stock_verified, rescheduled_to, delivery_date')
    .eq('rider_id', riderId)
    .eq('active_date', date)
    .in('status', ['pending', 'assigned'])
  const { data: released, error } = await db
    .from('deliveries')
    .update({ rider_id: null, contractor_id: null, status: 'pending', assigned_by: null, assigned_at: null, replacement_from_van: false, status_updated_at: now, updated_at: now })
    .eq('rider_id', riderId)
    .eq('active_date', date)
    .in('status', ['pending', 'assigned'])
    .select('id')
  if (error) return { error: error.message }
  if (released?.length) {
    await db.from('deliveries').update({ delivery_notes: `${rider?.name ?? 'Rider'} not working on ${date} - released by ${profile.name ?? 'storekeeper'} for reassignment` }).in('id', released.map((r) => r.id)).is('delivery_notes', null)
    const cand = (toRelease ?? []).filter((d) => d.stock_out && !(d as { stock_verified?: boolean }).stock_verified && d.rescheduled_to && d.rescheduled_to > d.delivery_date)
    const okIds = await carriedOnLastRound(db, cand.map((d) => d.id as string), riderId, date)
    const carried = cand.filter((d) => okIds.has(d.id as string))
    if (carried.length) {
      await db.from('return_collections').insert(
        carried.map((d) => ({ delivery_id: d.id, rider_id: riderId, collection_date: date, product_name: d.products, qty: Math.max(1, Number(d.qty) || 1), condition: 'good', verified: false, notes: `${d.order_code} reassigned (rider not working ${date}) - goods still on ${rider?.name ?? 'rider'}'s van, to hand back` })),
      )
    }
  }
  for (const p of ['/dashboard/storekeeper/assign-day', '/dashboard/storekeeper/stock-in', '/dashboard/storekeeper/stock-out', '/dashboard/contractors/stock', '/dashboard/riders/stock']) revalidatePath(p)
  return { success: true, released: released?.length ?? 0 }
}

/** Move the unassigned orders of one route (or a single order) to a rider - used for per-row corrections. */
export async function assignOrdersToRider(orderIds: string[], riderId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role)) return { error: 'Not allowed' }
  const { data: rider } = await db.from('riders').select('id, contractor_id').eq('id', riderId).single()
  if (!rider) return { error: 'Rider not found' }
  const now = new Date().toISOString()
  // An order already LOADED on another rider's van: the unit stays with him (hand-back line) and the new rider gets
  // a fresh issue from the store - so moving orders between vans never loses or doubles a unit.
  const { data: before, error: readError } = await db.from('deliveries').select(`id, order_code, rider_id, products, qty, stock_out, stock_verified, active_date, locality, delivery_verified_addresses(detail, locality, verified_at), ${ROUND_DISPATCH_FIELDS}`).in('id', orderIds).in('status', ROUND_ASSIGNABLE_STATUSES)
  const todayMU = muToday()
  if (readError || before?.length !== new Set(orderIds).size || before.some((order) => order.active_date >= todayMU && !canDispatchOrder(order))) {
    return { error: 'One or more orders are no longer ready for assignment. Refresh the round and try again.' }
  }
  const addressReviews = await loadAddressReviews(db, before.filter((order) => order.active_date >= todayMU))
  if (addressReviews.holds.size) return { error: ADDRESS_CHECK_REQUIRED }
  // Only for rounds that already LEFT (a past day): the unit is physically on the old rider's van. A tick on
  // today's / a future day's order is the storekeeper's preparation pile - moving the order simply moves the
  // prepared unit to the new rider's pile (tick kept, no hand-back). Munsah, 5 Nov 02:38: a sealer ticked for his
  // batch, moved before he arrived, wrongly became a "hand back" on his van.
  const cand2 = (before ?? []).filter((o) => o.rider_id && o.rider_id !== rider.id && o.stock_out && !o.stock_verified && (o.active_date as string) < todayMU)
  const carried: typeof cand2 = []
  for (const rid of [...new Set(cand2.map((o) => o.rider_id as string))]) { const ok = await carriedOnLastRound(db, cand2.filter((o) => o.rider_id === rid).map((o) => o.id as string), rid, todayMU); carried.push(...cand2.filter((o) => o.rider_id === rid && ok.has(o.id as string))) }
  if (carried.length) {
    await db.from('return_collections').insert(carried.map((o) => ({ delivery_id: o.id, rider_id: o.rider_id, collection_date: o.active_date, product_name: o.products, qty: Math.max(1, Number(o.qty) || 1), condition: 'good', verified: false, notes: `${o.order_code} moved to another rider - unit still on the previous van, to hand back` })))
  }
  const { error } = await db
    .from('deliveries')
    .update({ rider_id: rider.id, contractor_id: rider.contractor_id, assigned_by: user.id, assigned_at: now, status: 'assigned', status_updated_at: now, updated_at: now, manual_unassigned_on: null })
    .in('id', orderIds)
    .in('status', ['pending', 'assigned'])
  if (error) return { error: error.message }
  // Same rule as assignDayRoutes: orders moved onto a rider cancel his "not working" mark for those days.
  const movedDays = [...new Set((before ?? []).map((o) => o.active_date as string).filter(Boolean))]
  if (movedDays.length) await db.from('rider_days_off').delete().eq('rider_id', rider.id).in('off_date', movedDays)
  if (carried.length) await db.from('deliveries').update({ stock_out: false, stock_out_at: null, stock_out_by: null, replacement_from_van: false, reschedule_stock_mode: null }).in('id', carried.map((o) => o.id))
  // Order comes BACK to the rider who still holds its unit (open hand-back line on him): the line and the order
  // would count the same unit twice - drop the line and mark the order as on his van again.
  const { data: backHome } = await db.from('return_collections').select('id, delivery_id').in('delivery_id', orderIds).eq('rider_id', rider.id).eq('verified', false).not('notes', 'ilike', '%not taken%').not('notes', 'ilike', '%instead%')
  if (backHome?.length) {
    await db.from('return_collections').delete().in('id', backHome.map((b) => b.id))
    await db.from('deliveries').update({ stock_out: true, stock_out_at: now, replacement_from_van: true, reschedule_stock_mode: 'from_van' }).in('id', backHome.map((b) => b.delivery_id as string))
  }
  for (const p of ['/dashboard/storekeeper/assign-day', '/dashboard/storekeeper/stock-out', '/dashboard/storekeeper/stock-in']) revalidatePath(p)
  return { success: true }
}
