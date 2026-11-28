import type { SupabaseClient } from '@supabase/supabase-js'

export type AllocationSource = 'day' | 'standing' | 'unknown'

export interface RegionAllocation {
  localityId: string | null
  /** Canonical spelling from the localities table, or null when not found. */
  localityName: string | null
  routeCode: string | null
  contractorId: string | null
  riderId: string | null
  source: AllocationSource
}

const NONE: RegionAllocation = {
  localityId: null,
  localityName: null,
  routeCode: null,
  contractorId: null,
  riderId: null,
  source: 'unknown',
}

/**
 * Who delivers `localityName` on `deliveryDate`. One answer for every path
 * that creates or re-routes an order (extension, storefront, inbox amendment).
 *
 * 1. A day assignment for that exact date - the admin moved the region to
 *    another contractor for one day. The contractor is his own rider, so
 *    rider stays null and he sub-allocates on his dashboard.
 * 2. Otherwise the standing map in `localities`, refined by a validated
 *    legacy day placement if one exists (that older planner only ever named a
 *    rider; an absent entry means "no change", not "nobody").
 */
export async function resolveRegionAllocation(
  db: SupabaseClient,
  localityName: string,
  deliveryDate: string | null,
): Promise<RegionAllocation> {
  const name = localityName.trim()
  if (!name) return NONE

  const { data: loc } = await db
    .from('localities')
    .select('id, name, route_code, contractor_id, default_rider_id')
    .ilike('name', name)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle()
  if (!loc) return NONE

  const base = {
    localityId: loc.id as string,
    localityName: loc.name as string,
    routeCode: (loc.route_code as string | null) ?? null,
  }

  if (deliveryDate) {
    const { data: day } = await db
      .from('region_day_assignments')
      .select('contractor_id')
      .eq('place_date', deliveryDate)
      .eq('locality_id', loc.id)
      .maybeSingle()
    if (day?.contractor_id) {
      return { ...base, contractorId: day.contractor_id, riderId: null, source: 'day' }
    }
  }

  let riderId: string | null = (loc.default_rider_id as string | null) ?? null
  if (deliveryDate) {
    const { data: dayPlan } = await db
      .from('day_placements')
      .select('id')
      .eq('place_date', deliveryDate)
      .eq('status', 'validated')
      .maybeSingle()
    if (dayPlan) {
      const { data: entry } = await db
        .from('day_placement_entries')
        .select('rider_id')
        .eq('day_placement_id', dayPlan.id)
        .eq('locality', name.toLowerCase())
        .maybeSingle()
      if (entry?.rider_id) riderId = entry.rider_id
    }
  }

  // SAME AS THE LAST ROUND (owner, 4 Nov): with no validated day plan, the order goes to the rider who
  // actually covered this locality on the last worked round (not on his day off), instead of the standing map,
  // which still names contractors who are not driving (Moon, Saqib, Ouwais).
  if (!riderId || riderId === (loc.default_rider_id as string | null)) {
    const { data: last } = await db.from('deliveries').select('active_date').in('status', ['delivered', 'cms']).not('rider_id', 'is', null).lte('active_date', deliveryDate ?? '9999-12-31').order('active_date', { ascending: false }).limit(1)
    const lastRound = last?.[0]?.active_date as string | undefined
    // SCENARIO FIRST: the standing contractor's rider, if he drove the last round and is not off that day.
    if (lastRound && loc.contractor_id) {
      const { data: offS } = deliveryDate ? await db.from('rider_days_off').select('rider_id').eq('off_date', deliveryDate) : { data: [] }
      const offSet = new Set((offS ?? []).map((o) => o.rider_id as string))
      const { data: own } = await db.from('riders').select('id').eq('contractor_id', loc.contractor_id).eq('is_active', true)
      const ownIds = (own ?? []).map((r) => r.id as string).filter((id) => !offSet.has(id))
      if (ownIds.length) {
        const { data: drove } = await db.from('deliveries').select('rider_id').eq('active_date', lastRound).in('rider_id', ownIds).neq('status', 'cancelled').limit(1)
        const sr = drove?.[0]?.rider_id as string | undefined
        if (sr) return { ...base, contractorId: loc.contractor_id as string, riderId: sr, source: 'standing' }
      }
    }
    if (lastRound) {
      const { data: covered } = await db.from('deliveries').select('rider_id, riders(contractor_id, is_active)').eq('active_date', lastRound).ilike('locality', name).neq('status', 'cancelled').not('rider_id', 'is', null)
      const { data: off } = deliveryDate ? await db.from('rider_days_off').select('rider_id').eq('off_date', deliveryDate) : { data: [] }
      const offIds = new Set((off ?? []).map((o) => o.rider_id as string))
      const count = new Map<string, { n: number; contractor: string | null }>()
      for (const c of covered ?? []) {
        const r = c.rider_id as string
        const meta = (c as unknown as { riders?: { contractor_id?: string | null; is_active?: boolean } | null }).riders
        if (offIds.has(r) || meta?.is_active === false) continue
        count.set(r, { n: (count.get(r)?.n ?? 0) + 1, contractor: meta?.contractor_id ?? null })
      }
      const top = [...count.entries()].sort((a, b) => b[1].n - a[1].n)[0]
      if (top) return { ...base, contractorId: top[1].contractor, riderId: top[0], source: 'standing' }
      // Nobody drove this place last round: a default rider who did not work that round at all (Saqib, Ouwais
      // released) is not driving - fall back to a rider of the area's contractor who did, else leave it unassigned.
      const { data: workedRows } = await db.from('deliveries').select('rider_id').eq('active_date', lastRound).neq('status', 'cancelled').not('rider_id', 'is', null)
      const worked = new Set((workedRows ?? []).map((w) => w.rider_id as string).filter((r) => !offIds.has(r)))
      if (riderId && !worked.has(riderId)) riderId = null
      if (!riderId && loc.contractor_id) {
        const { data: own } = await db.from('riders').select('id').eq('contractor_id', loc.contractor_id).eq('is_active', true)
        riderId = (own ?? []).map((r) => r.id as string).find((id) => worked.has(id)) ?? null
      }
    }
  }

  return {
    ...base,
    contractorId: (loc.contractor_id as string | null) ?? null,
    riderId,
    source: 'standing',
  }
}

/** Statuses an edit may still re-route. Anything further along is already in a van. */
export const REROUTABLE_STATUSES = ['pending', 'assigned'] as const

/**
 * The columns an order edit must rewrite when its locality or date moves.
 * Routing belongs to the address AND the day: an order moved from Labourdonnais
 * to Port Louis must leave Labourdonnais' contractor behind, or it sits on a
 * rider who no longer drives there and never appears on the right run sheet.
 *
 * Returns null when nothing about routing changed, or when the order is past
 * the point where re-routing is safe. When the new locality is unknown to the
 * regions table the routing is CLEARED (not kept): a stale contractor is worse
 * than an honest "needs routing", which the calendar shows as unassigned.
 */
export async function reroutePatch(
  db: SupabaseClient,
  order: { status: string | null; locality: string | null; delivery_date: string | null; stock_out?: boolean | null },
  next: { locality?: string | null; delivery_date?: string | null },
): Promise<Record<string, unknown> | null> {
  const status = order.status || 'pending'
  if (!(REROUTABLE_STATUSES as readonly string[]).includes(status) || order.stock_out) return null

  const localityMoved = next.locality !== undefined && (next.locality ?? '').trim().toLowerCase() !== (order.locality ?? '').trim().toLowerCase()
  const dateMoved = next.delivery_date !== undefined && (next.delivery_date ?? '').slice(0, 10) !== (order.delivery_date ?? '').slice(0, 10)
  if (!localityMoved && !dateMoved) return null

  const locality = (next.locality !== undefined ? next.locality : order.locality) ?? ''
  const deliveryDate = ((next.delivery_date !== undefined ? next.delivery_date : order.delivery_date) ?? '').slice(0, 10) || null
  const allocation = await resolveRegionAllocation(db, locality, deliveryDate)

  return {
    rte: allocation.routeCode,
    contractor_id: allocation.contractorId,
    rider_id: allocation.riderId,
    assigned_at: allocation.contractorId ? new Date().toISOString() : null,
  }
}
