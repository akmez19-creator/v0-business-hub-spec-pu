import { MAURITIUS_REGIONS } from './mauritius-regions'
import { mergeStops, sameStopSet, stopKey } from './route-order'

const ENDPOINT = 'https://api.heigit.org/vroom/v0'
const START = MAURITIUS_REGIONS['La Marie']
const regionPoints = new Map(Object.entries(MAURITIUS_REGIONS).map(([region, point]) => [stopKey(region), point]))

export class RouteGuessError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function guessRoute(stops: readonly string[], apiKey: string | undefined, request = fetch): Promise<string[]> {
  if (stops.length < 2 || stops.length > 50) throw new RouteGuessError('Route guesses need between 2 and 50 regions.', 422)

  const missing = stops.filter((stop) => !regionPoints.has(stop))
  if (missing.length) {
    const labels = missing.slice(0, 3).join(', ')
    const more = missing.length > 3 ? ` and ${missing.length - 3} more` : ''
    throw new RouteGuessError(`No public map point for: ${labels}${more}. Keep the current order or arrange it manually.`, 422)
  }
  if (!apiKey?.trim()) throw new RouteGuessError('Route guesses are not connected yet. You can still arrange this route manually.', 503)

  const jobs = stops.map((stop, index) => {
    const point = regionPoints.get(stop)!
    return { id: index + 1, location: [point.lng, point.lat] }
  })
  const res = await request(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: apiKey.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobs, vehicles: [{ id: 1, profile: 'driving-car', start: [START.lng, START.lat] }] }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  if (res.status === 429) throw new RouteGuessError('The free route guess limit was reached. Try later or arrange the route manually.', 429)
  if (!res.ok) throw new RouteGuessError('The road service could not calculate this route. Keep the current order or arrange it manually.', 502)

  const result = await res.json() as { code?: number; unassigned?: unknown[]; routes?: { vehicle?: number; steps?: { type?: string; id?: number; job?: number }[] }[] } | null
  const route = result?.routes?.[0]
  const order = Array.isArray(route?.steps) ? route.steps.filter((step) => step.type === 'job').map((step) => {
    const id = step.id ?? step.job
    return typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= stops.length ? stops[id - 1] : null
  }) : []
  if (result?.code !== 0 || result.routes?.length !== 1 || route?.vehicle !== 1 || !Array.isArray(result.unassigned) || result.unassigned.length || !sameStopSet(stops, order)) {
    throw new RouteGuessError('The road service could not include every region. Keep the current order or arrange it manually.', 502)
  }
  return order
}

// No routing subscription required. Use only public region centres, retain
// unknown stops beside their standard neighbours and never claim road times.
export function distanceDraft(standard: readonly string[]) {
  if (standard.length < 2 || standard.length > 50) throw new RouteGuessError('Route guesses need between 2 and 50 regions.', 422)
  const remaining = standard.filter(key => regionPoints.has(key))
  if (remaining.length < 2) throw new RouteGuessError('Too few mapped regions. Arrange this route manually.', 422)
  let from = START
  const distance = (key: string) => {
    const point = regionPoints.get(key)!
    return Math.hypot(point.lat - from.lat, (point.lng - from.lng) * Math.cos(from.lat * Math.PI / 180))
  }
  const visited: string[] = []
  while (remaining.length) {
    remaining.sort((a, b) => distance(a) - distance(b))
    const next = remaining.shift()!
    visited.push(next)
    from = regionPoints.get(next)!
  }
  return { stops: mergeStops(visited, standard), source: 'distance', missing: standard.length - visited.length }
}
