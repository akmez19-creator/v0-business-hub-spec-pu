/** Text only, shared by the map editor and the server. A camera position or
 * a named venue can help navigation but cannot establish an exact address. */
type Coords = { lat: number; lng: number }
type MapsPoint = Coords & { approximate: boolean; label?: string }

function point(match: RegExpExecArray | null): Coords | null {
  if (!match) return null
  const lat = Number(match[1]), lng = Number(match[2])
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
    (lat !== 0 || lng !== 0) ? { lat, lng } : null
}

const pair = (text: string) => point(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(text.trim()))
const rough = (coords: Coords, label: string): MapsPoint => ({ ...coords, approximate: true, label })

export function mapsPointFromText(input: string): MapsPoint | null {
  const text = input.trim()
  if (!text || /\shttps?:\/\//i.test(text)) return null
  let url: URL, path: string
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text)
    path = decodeURIComponent(url.pathname).replace(/\+/g, ' ')
  } catch { return null }
  if (!/^(?:(?:www\.|maps\.)?google\.(?:com|mu|co\.uk|fr)|maps\.apple\.com|(?:www\.)?waze\.com)$/i.test(url.hostname) ||
      url.username || url.password || url.port) return null

  if (/^(?:www\.)?google\./i.test(url.hostname) && !/^\/maps(?:\/|$)/.test(path)) return null

  const params = url.searchParams
  // Never pick up the route origin or a search area as a destination.
  const targets = ['destination', 'query', 'q'].filter(key => params.has(key))
  if (targets.length > 1 || params.has('waypoints') || params.has('waypoint_place_ids')) return null
  const target = targets[0]
  // /dir/<from>/<to> is resolvable; intermediate stops are not.
  const route = /\/maps\/dir\/(.*)/.exec(path)?.[1]
  if (route && route.split('/').slice(2).some(s => s && !s.startsWith('@') && !s.startsWith('data='))) return null
  const pathTarget = /\/maps\/(?:place|search)\/([^/]+)/.exec(path)?.[1] ??
    /\/maps\/dir\/[^/]*\/([^/]+)/.exec(path)?.[1] ??
    /^\/(?:maps\/)?(-?\d+\.\d+,\s*-?\d+\.\d+)\/?$/.exec(path)?.[1]
  const namedPath = pathTarget && !pathTarget.startsWith('@') ? pathTarget : ''
  const values = target ? params.getAll(target) : []
  if (values.length > 1) return null
  const name = values[0]?.trim() || namedPath
  const coords = pair(name)
  const pathPoint = pair(namedPath)
  if (coords && pathPoint && (pathPoint.lat !== coords.lat || pathPoint.lng !== coords.lng)) return null
  const named = !!name && !coords
  const place = named || (!!namedPath && !pathPoint) || params.has('query_place_id') || params.has('destination_place_id') || params.has('ftid')

  // A Google place link often contains both @lat,lng (the camera) and
  // !3dlat!4dlng (the selected place). The place always takes priority.
  const positions = [...path.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)(?=!|\/|$)/g)]
  if (positions.length > 1) return null
  const selected = point(positions[0] ?? null)
  if (coords && selected && (selected.lat !== coords.lat || selected.lng !== coords.lng)) return null
  if (coords) return place ? rough(coords, 'named place') : { ...coords, approximate: false }
  if (selected) return place || path.includes('/dir/') ? rough(selected, 'named place') : { ...selected, approximate: false }

  const viewport = point(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?=,|\/|$)/.exec(path)) ??
    pair(params.get('center') ?? '') ?? pair(params.get('ll') ?? '')
  return viewport ? rough(viewport, 'map view') : null
}

/** Legacy coordinate-only helpers can still centre a map on a viewport.
 * Never use a coordinate-only result as proof of an exact customer pin. */
export function coordsFromMapsText(text: string): Coords | null {
  const resolved = mapsPointFromText(text)
  if (resolved) return { lat: resolved.lat, lng: resolved.lng }
  // Bare coordinate fragments are still useful in a map editor. Do not
  // reinterpret a rejected URL as a fragment (for example, a route origin).
  if (/https?:\/\/|\b(?:maps|google|www)\./i.test(text)) return null
  for (const re of [
    /[?&](?:destination|q|query)=(-?\d+\.?\d*)(?:,|%2C)\s*(-?\d+\.?\d*)/i,
    /!3d(-?\d+\.?\d*)!4d(-?\d+\.?\d*)/,
    /\/(-?\d+\.\d+),(-?\d+\.\d+)(?:[/?#,]|$)/,
    /[?&](?:ll|center)=(-?\d+\.?\d*)(?:,|%2C)\s*(-?\d+\.?\d*)/i,
    /@(-?\d+\.?\d*),(-?\d+\.?\d*)/,
  ]) {
    const found = point(re.exec(text))
    if (found) return found
  }
  return null
}
