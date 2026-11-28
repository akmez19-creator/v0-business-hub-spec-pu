export interface AllocContractor {
  id: string
  name: string
}

export interface AllocRoute {
  id: string
  name: string
}

export interface AllocRegion {
  id: string
  name: string
  district: string | null
  route_code: string | null
  route_id: string | null
  contractor_id: string | null
}

export interface DayOverride {
  place_date: string
  locality_id: string
  contractor_id: string
}

/** Keys: `${contractorId}|${date}` and `${region name lowercased}|${date}`. */
export interface OrderCounts {
  byContractorDay: Record<string, number>
  byRegionDay: Record<string, number>
  unassignedByDay: Record<string, number>
}

export const regionKey = (name: string) => name.trim().toLowerCase()
export const overrideKey = (date: string, localityId: string) => `${date}|${localityId}`

export const NO_ROUTE = '__none'

/** Route name, or a fallback for regions not yet placed on a route. */
export const routeNameOf = (routes: AllocRoute[], routeId: string | null) =>
  routes.find((r) => r.id === routeId)?.name ?? null

/**
 * For one contractor on one date: which routes he effectively covers, with how
 * many of each route's regions are his. A partial route (some regions moved
 * elsewhere that day) shows as `covered/total`.
 */
export function routesCoveredBy(
  regions: AllocRegion[],
  routes: AllocRoute[],
  contractorId: string,
  date: string,
  overrideMap: Map<string, string>,
): Array<{ route: AllocRoute | null; covered: number; total: number }> {
  const totals = new Map<string | null, number>()
  const covered = new Map<string | null, number>()
  for (const r of regions) {
    totals.set(r.route_id, (totals.get(r.route_id) ?? 0) + 1)
    const effective = overrideMap.get(overrideKey(date, r.id)) ?? r.contractor_id
    if (effective === contractorId) covered.set(r.route_id, (covered.get(r.route_id) ?? 0) + 1)
  }
  return [...covered.entries()]
    .map(([routeId, n]) => ({
      route: routeId ? routes.find((x) => x.id === routeId) ?? null : null,
      covered: n,
      total: totals.get(routeId) ?? n,
    }))
    .sort((a, b) => b.covered - a.covered || (a.route?.name ?? 'zz').localeCompare(b.route?.name ?? 'zz'))
}
