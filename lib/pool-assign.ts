import type { SupabaseClient } from '@supabase/supabase-js'
import { muToday } from './business-date'
import { checkedDispatchRows } from './dispatch-address'
import { canDispatchOrder, ROUND_ASSIGNABLE_STATUSES, ROUND_DISPATCH_FIELDS } from './stock/live-opening-rows'
import { fetchAll } from './supabase/fetch-all'

/**
 * Pre-assign a day's POOL (open orders with no rider): the owner's SCENARIO first (regions table, day override >
 * standing contractor) when that contractor's rider is driving; otherwise "the same as the last round" - the rider
 * who covered the locality, else the route code (RTE prefix). Riders marked not
 * working on the day are skipped. Only empty slots are filled - nothing already assigned is moved, and the
 * owner's AD list import still overrides everything.
 */
export async function assignPoolLikeLastRound(db: SupabaseClient, date: string, actorId: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { assigned: 0 }
  const eligibleForAutoAssign = `manual_unassigned_on.is.null,manual_unassigned_on.neq.${date}`
  const candidates = await fetchAll((from, to) => db
    .from('deliveries')
    .select(`id, locality, rte, stock_out, delivery_verified_addresses(detail, locality, verified_at), ${ROUND_DISPATCH_FIELDS}`)
    .eq('active_date', date)
    .in('status', ROUND_ASSIGNABLE_STATUSES)
    .is('rider_id', null)
    .or(eligibleForAutoAssign)
    .order('id').range(from, to))
  const pool = date < muToday() ? candidates : await checkedDispatchRows(db, candidates.filter(canDispatchOrder), date)
  if (!pool.length) return { assigned: 0 }

  const { data: last } = await db.from('deliveries').select('active_date').lt('active_date', date).in('status', ['delivered', 'cms']).not('rider_id', 'is', null).order('active_date', { ascending: false }).limit(1)
  const lastRound = last?.[0]?.active_date as string | undefined
  if (!lastRound) return { assigned: 0 }

  const [{ data: covered }, { data: off }, { data: riders }, { data: locs }, { data: exceptions }] = await Promise.all([
    db.from('deliveries').select('locality, rte, rider_id').eq('active_date', lastRound).neq('status', 'cancelled').not('rider_id', 'is', null),
    db.from('rider_days_off').select('rider_id').eq('off_date', date),
    db.from('riders').select('id, contractor_id, is_active'),
    db.from('localities').select('id, name, contractor_id'),
    db.from('region_day_assignments').select('locality_id, contractor_id').eq('place_date', date),
  ])
  const offIds = new Set((off ?? []).map((o) => o.rider_id as string))
  const active = new Map((riders ?? []).filter((r) => r.is_active && !offIds.has(r.id as string)).map((r) => [r.id as string, r.contractor_id as string | null]))
  const key = (s: unknown) => String(s ?? '').trim().toLowerCase()
  const route = (s: unknown) => String(s ?? '').replace(/\d+$/, '').trim().toUpperCase()
  const tally = (pick: (c: { locality: unknown; rte: unknown }) => string) => {
    const m = new Map<string, Map<string, number>>()
    for (const c of covered ?? []) {
      const r = c.rider_id as string
      if (!active.has(r)) continue
      const k = pick(c)
      if (!k) continue
      if (!m.has(k)) m.set(k, new Map())
      m.get(k)!.set(r, (m.get(k)!.get(r) ?? 0) + 1)
    }
    return (k: string) => [...(m.get(k) ?? new Map()).entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  }
  const byLocality = tally((c) => key(c.locality))
  const byRoute = tally((c) => route(c.rte))
  const workedLast = new Set((covered ?? []).map((c) => c.rider_id as string).filter((r) => active.has(r)))
  const exceptionOf = new Map((exceptions ?? []).map((e) => [e.locality_id as string, e.contractor_id as string]))
  const contractorOfLocality = new Map((locs ?? []).map((l) => [key(l.name), exceptionOf.get(l.id as string) ?? (l.contractor_id as string | null)]))

  const now = new Date().toISOString()
  let assigned = 0
  for (const o of pool) {
    // THE OWNER'S SCENARIO FIRST (regions table: day exception > standing contractor): if that contractor has a
    // rider who drove the last round, the order is his. Only when the scenario contractor is not driving does the
    // order follow whoever covered the locality / route last round.
    const cid = contractorOfLocality.get(key(o.locality))
    const scenarioRider = [...active.entries()].filter(([, c]) => c && c === cid).map(([id]) => id).find((id) => workedLast.has(id)) ?? null
    let rider = scenarioRider ?? byLocality(key(o.locality)) ?? (route(o.rte) ? byRoute(route(o.rte)) : null)
    if (!rider) continue
    const { data: moved, error } = await db.from('deliveries')
      .update({ rider_id: rider, contractor_id: active.get(rider) ?? null, status: 'assigned', assigned_by: actorId, assigned_at: now, updated_at: now, manual_unassigned_on: null })
      .eq('id', o.id).eq('active_date', date).is('rider_id', null).in('status', ['pending', 'assigned'])
      .or(eligibleForAutoAssign).select('id').maybeSingle()
    if (!error && moved) {
      assigned++
      // Back on the rider who still holds the unit: his hand-back line for it becomes the order itself.
      const { data: backHome } = await db.from('return_collections').select('id').eq('delivery_id', o.id).eq('rider_id', rider).eq('verified', false).not('notes', 'ilike', '%not taken%').not('notes', 'ilike', '%instead%')
      if (backHome?.length) {
        await db.from('return_collections').delete().in('id', backHome.map((b) => b.id))
        await db.from('deliveries').update({ stock_out: true, stock_out_at: now, replacement_from_van: true, reschedule_stock_mode: 'from_van' }).eq('id', o.id)
      }
    }
  }
  return { assigned, lastRound }
}
