'use server'

import { revalidatePath } from 'next/cache'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { todayInMauritius } from '@/lib/business-date'
import { isYmd } from '@/lib/allocation/week'

export type AllocationResult = { ok: true; moved: number } | { ok: false; error: string }

// Only goods still on the shelf follow a re-allocation. picked_up / cms / nwd
// rows are physically with a rider already and must never silently change hands.
const OPEN_STATUSES = ['pending', 'assigned']

async function requireAllocationAdmin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const admin = createAdminClient()
  const { data: profile } = await admin.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['admin', 'manager'].includes(profile.role)) return null
  return { admin, userId: user.id }
}

type RestampScope =
  | { localityName: string; date: string }
  | { localityName: string; fromDate: string; excludeDates: string[] }
  | { localityNames: string[]; date: string }
  | { localityNames: string[]; fromDate: string }
  | { contractorFrom: string; date: string }

/**
 * Move open orders to `contractorId`. The rider is cleared because the one on
 * the order belonged to the previous contractor; the new contractor is his own
 * rider and sub-allocates on his dashboard. Returns how many orders moved.
 */
async function restampOrders(admin: SupabaseClient, contractorId: string, scope: RestampScope): Promise<number> {
  let q = admin
    .from('deliveries')
    .update({ contractor_id: contractorId, rider_id: null, assigned_at: new Date().toISOString() })
    .in('status', OPEN_STATUSES)
    .or('stock_out.is.null,stock_out.eq.false')
    .or(`contractor_id.is.null,contractor_id.neq.${contractorId}`)

  if ('contractorFrom' in scope) {
    q = q.eq('contractor_id', scope.contractorFrom).eq('active_date', scope.date)
  } else if ('localityNames' in scope) {
    if (scope.localityNames.length === 0) return 0
    q = q.ilikeAnyOf('locality', scope.localityNames)
    q = 'date' in scope ? q.eq('active_date', scope.date) : q.gte('active_date', scope.fromDate)
  } else if ('date' in scope) {
    q = q.ilike('locality', scope.localityName).eq('active_date', scope.date)
  } else {
    q = q.ilike('locality', scope.localityName).gte('active_date', scope.fromDate)
    if (scope.excludeDates.length) {
      q = q.not('active_date', 'in', `(${scope.excludeDates.join(',')})`)
    }
  }

  const { data, error } = await q.select('id')
  if (error) throw new Error(error.message)
  return data?.length ?? 0
}

function revalidate() {
  revalidatePath('/dashboard/admin/allocation')
  revalidatePath('/dashboard/admin/regions')
}

async function loadLocality(admin: SupabaseClient, localityId: string) {
  const { data } = await admin
    .from('localities')
    .select('id, name, contractor_id')
    .eq('id', localityId)
    .maybeSingle()
  return data as { id: string; name: string; contractor_id: string | null } | null
}

async function contractorExists(admin: SupabaseClient, contractorId: string) {
  const { data } = await admin.from('contractors').select('id').eq('id', contractorId).eq('is_active', true).maybeSingle()
  return Boolean(data)
}

/** Region -> contractor for ONE day. Choosing the standing contractor clears the exception. */
export async function setDayAssignment(input: { date: string; localityId: string; contractorId: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  if (!isYmd(input.date)) return { ok: false, error: 'Invalid date' }
  const { admin, userId } = ctx

  try {
    const loc = await loadLocality(admin, input.localityId)
    if (!loc) return { ok: false, error: 'Region not found' }
    if (!(await contractorExists(admin, input.contractorId))) return { ok: false, error: 'Contractor not found' }

    if (loc.contractor_id === input.contractorId) {
      return clearDayAssignment({ date: input.date, localityId: input.localityId })
    }

    const { error } = await admin
      .from('region_day_assignments')
      .upsert(
        { place_date: input.date, locality_id: loc.id, contractor_id: input.contractorId, created_by: userId, updated_at: new Date().toISOString() },
        { onConflict: 'place_date,locality_id' },
      )
    if (error) return { ok: false, error: error.message }

    const moved = await restampOrders(admin, input.contractorId, { localityName: loc.name, date: input.date })
    revalidate()
    return { ok: true, moved }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed' }
  }
}

/** Remove a one-day exception; the region returns to its standing contractor for that day. */
export async function clearDayAssignment(input: { date: string; localityId: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  if (!isYmd(input.date)) return { ok: false, error: 'Invalid date' }
  const { admin } = ctx

  try {
    const loc = await loadLocality(admin, input.localityId)
    if (!loc) return { ok: false, error: 'Region not found' }

    const { error } = await admin
      .from('region_day_assignments')
      .delete()
      .eq('place_date', input.date)
      .eq('locality_id', loc.id)
    if (error) return { ok: false, error: error.message }

    const moved = loc.contractor_id
      ? await restampOrders(admin, loc.contractor_id, { localityName: loc.name, date: input.date })
      : 0
    revalidate()
    return { ok: true, moved }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed' }
  }
}

/** Permanent region -> contractor. Future open orders follow, except on days that have their own exception. */
export async function setStandingContractor(input: { localityId: string; contractorId: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  const { admin } = ctx

  try {
    const loc = await loadLocality(admin, input.localityId)
    if (!loc) return { ok: false, error: 'Region not found' }
    if (!(await contractorExists(admin, input.contractorId))) return { ok: false, error: 'Contractor not found' }
    if (loc.contractor_id === input.contractorId) return { ok: true, moved: 0 }

    // The default rider belonged to the previous contractor.
    const { error } = await admin
      .from('localities')
      .update({ contractor_id: input.contractorId, default_rider_id: null })
      .eq('id', loc.id)
    if (error) return { ok: false, error: error.message }

    const today = todayInMauritius()
    const { data: exceptions } = await admin
      .from('region_day_assignments')
      .select('place_date')
      .eq('locality_id', loc.id)
      .gte('place_date', today)
    const excludeDates = (exceptions ?? []).map((r) => r.place_date as string)

    const moved = await restampOrders(admin, input.contractorId, { localityName: loc.name, fromDate: today, excludeDates })
    revalidate()
    return { ok: true, moved }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed' }
  }
}

/** Contractor is off for a day: every region he covers that day goes to another contractor, that day only. */
export async function handOverDay(input: { date: string; fromContractorId: string; toContractorId: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  if (!isYmd(input.date)) return { ok: false, error: 'Invalid date' }
  if (input.fromContractorId === input.toContractorId) return { ok: false, error: 'Choose a different contractor' }
  const { admin, userId } = ctx

  try {
    if (!(await contractorExists(admin, input.toContractorId))) return { ok: false, error: 'Contractor not found' }

    const [{ data: regions }, { data: dayRows }] = await Promise.all([
      admin.from('localities').select('id, contractor_id').eq('is_active', true),
      admin.from('region_day_assignments').select('locality_id, contractor_id').eq('place_date', input.date),
    ])
    const overrides = new Map((dayRows ?? []).map((r) => [r.locality_id as string, r.contractor_id as string]))

    const upserts: Array<Record<string, unknown>> = []
    const deletes: string[] = []
    for (const r of regions ?? []) {
      const effective = overrides.get(r.id) ?? r.contractor_id
      if (effective !== input.fromContractorId) continue
      if (r.contractor_id === input.toContractorId) deletes.push(r.id)
      else upserts.push({ place_date: input.date, locality_id: r.id, contractor_id: input.toContractorId, created_by: userId, updated_at: new Date().toISOString() })
    }

    if (upserts.length) {
      const { error } = await admin.from('region_day_assignments').upsert(upserts, { onConflict: 'place_date,locality_id' })
      if (error) return { ok: false, error: error.message }
    }
    if (deletes.length) {
      const { error } = await admin.from('region_day_assignments').delete().eq('place_date', input.date).in('locality_id', deletes)
      if (error) return { ok: false, error: error.message }
    }

    const moved = await restampOrders(admin, input.toContractorId, { contractorFrom: input.fromContractorId, date: input.date })
    revalidate()
    return { ok: true, moved }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed' }
  }
}

// ---------------------------------------------------------------------------
// Routes: a named group of regions. Labels only - the resolver stays region-keyed.
// ---------------------------------------------------------------------------

const ROUTE_NAME_MAX = 60

function cleanRouteName(raw: string): string | null {
  const name = raw.replace(/\s+/g, ' ').trim()
  if (!name || name.length > ROUTE_NAME_MAX) return null
  return name
}

async function loadRouteRegions(admin: SupabaseClient, routeId: string) {
  const { data: route } = await admin.from('delivery_routes').select('id, name').eq('id', routeId).eq('is_active', true).maybeSingle()
  if (!route) return null
  const { data: regions, error } = await admin
    .from('localities')
    .select('id, name, contractor_id')
    .eq('route_id', routeId)
    .eq('is_active', true)
  if (error) throw new Error(error.message)
  return { route: route as { id: string; name: string }, regions: (regions ?? []) as Array<{ id: string; name: string; contractor_id: string | null }> }
}

export async function createRoute(input: { name: string }): Promise<AllocationResult & { routeId?: string }> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  const name = cleanRouteName(input.name)
  if (!name) return { ok: false, error: `Give the route a name (max ${ROUTE_NAME_MAX} characters)` }

  const { data: next } = await ctx.admin.from('delivery_routes').select('sort_order').order('sort_order', { ascending: false }).limit(1).maybeSingle()
  const { data, error } = await ctx.admin
    .from('delivery_routes')
    .insert({ name, sort_order: ((next?.sort_order as number | undefined) ?? 0) + 1 })
    .select('id')
    .single()
  if (error) return { ok: false, error: error.code === '23505' ? 'A route with that name already exists' : error.message }
  revalidate()
  return { ok: true, moved: 0, routeId: data.id as string }
}

export async function renameRoute(input: { routeId: string; name: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  const name = cleanRouteName(input.name)
  if (!name) return { ok: false, error: `Give the route a name (max ${ROUTE_NAME_MAX} characters)` }

  const { error } = await ctx.admin
    .from('delivery_routes')
    .update({ name, updated_at: new Date().toISOString() })
    .eq('id', input.routeId)
  if (error) return { ok: false, error: error.code === '23505' ? 'A route with that name already exists' : error.message }
  revalidate()
  return { ok: true, moved: 0 }
}

/** Retire an empty route. Routes still holding regions cannot be removed. */
export async function deleteRoute(input: { routeId: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  const { count } = await ctx.admin.from('localities').select('id', { count: 'exact', head: true }).eq('route_id', input.routeId).eq('is_active', true)
  if (count) return { ok: false, error: `Move its ${count} region${count === 1 ? '' : 's'} to another route first` }
  const { error } = await ctx.admin.from('delivery_routes').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', input.routeId)
  if (error) return { ok: false, error: error.message }
  revalidate()
  return { ok: true, moved: 0 }
}

/** Place a region on a route (or take it off every route). Orders are untouched: the contractor does not change. */
export async function setRegionRoute(input: { localityId: string; routeId: string | null }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  if (input.routeId) {
    const { data } = await ctx.admin.from('delivery_routes').select('id').eq('id', input.routeId).eq('is_active', true).maybeSingle()
    if (!data) return { ok: false, error: 'Route not found' }
  }
  const { error } = await ctx.admin.from('localities').update({ route_id: input.routeId }).eq('id', input.localityId)
  if (error) return { ok: false, error: error.message }
  revalidate()
  return { ok: true, moved: 0 }
}

/**
 * Pull every region whose stop code starts with a prefix (SOU, WES, EAS ...) onto one route.
 * The prefix IS the owner's route family, so this is how a route gets built in one move.
 * Labels only: contractors and orders do not change.
 */
export async function moveRegionsByPrefix(input: { prefix: string; routeId: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  const prefix = input.prefix.trim().toUpperCase()
  if (!/^[A-Z]{2,6}$/.test(prefix)) return { ok: false, error: 'Prefix must be 2-6 letters, e.g. SOU' }

  const { data: route } = await ctx.admin.from('delivery_routes').select('id, name').eq('id', input.routeId).eq('is_active', true).maybeSingle()
  if (!route) return { ok: false, error: 'Route not found' }

  const { data, error } = await ctx.admin
    .from('localities')
    .update({ route_id: input.routeId })
    .eq('is_active', true)
    .ilike('route_code', `${prefix}%`)
    .neq('route_id', input.routeId)
    .select('id')
  if (error) return { ok: false, error: error.message }
  revalidate()
  return { ok: true, moved: data?.length ?? 0 }
}

/** Permanent route -> contractor: every region on the route changes hands, open orders follow. Day exceptions already set are kept. */
export async function setRouteStandingContractor(input: { routeId: string; contractorId: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  const { admin } = ctx

  try {
    const loaded = await loadRouteRegions(admin, input.routeId)
    if (!loaded) return { ok: false, error: 'Route not found' }
    if (!(await contractorExists(admin, input.contractorId))) return { ok: false, error: 'Contractor not found' }

    const changing = loaded.regions.filter((r) => r.contractor_id !== input.contractorId)
    if (changing.length === 0) return { ok: true, moved: 0 }
    const ids = changing.map((r) => r.id)

    const { error } = await admin
      .from('localities')
      .update({ contractor_id: input.contractorId, default_rider_id: null })
      .in('id', ids)
    if (error) return { ok: false, error: error.message }

    const today = todayInMauritius()
    let moved = await restampOrders(admin, input.contractorId, { localityNames: changing.map((r) => r.name), fromDate: today })

    // A day already handed to someone else keeps that contractor for that day.
    const { data: exceptions } = await admin
      .from('region_day_assignments')
      .select('place_date, locality_id, contractor_id')
      .in('locality_id', ids)
      .gte('place_date', today)
    for (const ex of exceptions ?? []) {
      const region = changing.find((r) => r.id === ex.locality_id)
      if (!region || ex.contractor_id === input.contractorId) continue
      moved -= await restampOrders(admin, ex.contractor_id as string, { localityName: region.name, date: ex.place_date as string })
    }

    revalidate()
    return { ok: true, moved: Math.max(0, moved) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed' }
  }
}

/** Route -> contractor for ONE day. Regions whose standing contractor is the target simply lose their exception. */
export async function setRouteDayAssignment(input: { date: string; routeId: string; contractorId: string }): Promise<AllocationResult> {
  const ctx = await requireAllocationAdmin()
  if (!ctx) return { ok: false, error: 'Not allowed' }
  if (!isYmd(input.date)) return { ok: false, error: 'Invalid date' }
  const { admin, userId } = ctx

  try {
    const loaded = await loadRouteRegions(admin, input.routeId)
    if (!loaded) return { ok: false, error: 'Route not found' }
    if (!(await contractorExists(admin, input.contractorId))) return { ok: false, error: 'Contractor not found' }

    const upserts = loaded.regions
      .filter((r) => r.contractor_id !== input.contractorId)
      .map((r) => ({ place_date: input.date, locality_id: r.id, contractor_id: input.contractorId, created_by: userId, updated_at: new Date().toISOString() }))
    const deletes = loaded.regions.filter((r) => r.contractor_id === input.contractorId).map((r) => r.id)

    if (upserts.length) {
      const { error } = await admin.from('region_day_assignments').upsert(upserts, { onConflict: 'place_date,locality_id' })
      if (error) return { ok: false, error: error.message }
    }
    if (deletes.length) {
      const { error } = await admin.from('region_day_assignments').delete().eq('place_date', input.date).in('locality_id', deletes)
      if (error) return { ok: false, error: error.message }
    }

    const moved = await restampOrders(admin, input.contractorId, { localityNames: loaded.regions.map((r) => r.name), date: input.date })
    revalidate()
    return { ok: true, moved }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Failed' }
  }
}
