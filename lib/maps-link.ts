/**
 * GOOGLE MAPS LINKS -> A PIN (rider, 14 Nov: "Could not extract location from that link" on maps.app.goo.gl/iS6Y...).
 *
 * A pasted link comes in three shapes:
 *  1. explicit coordinates; a map centre (@, center, ll) remains an approximate reference only;
 *  2. a SHORT link (maps.app.goo.gl/..) - the coordinates only exist after its redirects, so they are followed
 *     (host allow-list on every hop: this runs on the server and must not be a way to fetch any URL);
 *  3. a NAMED PLACE ("?q=Mare+D+Albert&ftid=..") - Google puts no coordinates in the link, and its page returns a
 *     default location (San Jose) to a server, so the name is geocoded inside Mauritius instead. That pin is the
 *     centre of the place, not the house: callers get `approximate: true` and must say so.
 */
import { mapsPointFromText } from '@/lib/maps-link-parse'

export type ResolvedMapsLink = { lat: number; lng: number; approximate: boolean; label?: string }

const ALLOWED_HOST = /^(maps\.app\.goo\.gl|goo\.gl|g\.co|(www\.|maps\.)?google\.(com|mu|co\.uk|fr))$/i
const MAX_HOPS = 6

function allowed(url: URL): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  if (!ALLOWED_HOST.test(url.hostname) || url.username || url.password || url.port) return false
  if (url.hostname.toLowerCase() === 'goo.gl' && !url.pathname.startsWith('/maps')) return false
  return true
}

/** The place name a Google link carries when it has no coordinates. */
function placeName(url: URL): string | null {
  for (const key of ['q', 'query', 'destination']) {
    const v = url.searchParams.get(key)?.trim()
    if (v && !/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(v)) return v
  }
  const place = /\/maps\/place\/([^/@?]+)/.exec(url.pathname)
  if (place) return decodeURIComponent(place[1].replace(/\+/g, ' ')).trim() || null
  return null
}

/** "Mare D Albert" is "Mare d'Albert" on the map: try the spellings people actually produce. */
function nameCandidates(name: string): string[] {
  const base = name.replace(/\s+/g, ' ').trim()
  const withApostrophe = base.replace(/\b([Dd])\s+(?=[A-Za-z])/, "d'")
  const withoutParticles = base.replace(/\b(d|de|du|des|la|le|l)['’]?\s+/gi, '').trim()
  return [...new Set([base, withApostrophe, withoutParticles].filter((n) => n.length > 2))]
}

async function geocodeInMauritius(name: string): Promise<{ lat: number; lng: number; label: string } | null> {
  const token = process.env.MAPBOX_TOKEN || process.env.NEXT_PUBLIC_MAPBOX_TOKEN
  for (const candidate of nameCandidates(name)) {
    if (token) {
      try {
        const res = await fetch(
          `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(candidate)}.json?country=mu&limit=3&access_token=${token}`,
          { cache: 'no-store', signal: AbortSignal.timeout(6000) },
        )
        if (res.ok) {
          const json = (await res.json()) as { features?: { place_name: string; center: [number, number]; place_type: string[] }[] }
          const hit = json.features?.find((f) => !f.place_type.includes('country') && !f.place_type.includes('region'))
          if (hit) return { lat: hit.center[1], lng: hit.center[0], label: hit.place_name }
        }
      } catch {}
    }
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=mu&q=${encodeURIComponent(`${candidate}, Mauritius`)}`,
        { cache: 'no-store', headers: { 'user-agent': 'akmez-business-hub/1.0' }, signal: AbortSignal.timeout(6000) },
      )
      if (res.ok) {
        const rows = (await res.json()) as { lat: string; lon: string; display_name: string }[]
        if (rows[0]) return { lat: Number(rows[0].lat), lng: Number(rows[0].lon), label: rows[0].display_name }
      }
    } catch {}
  }
  return null
}

export async function resolveMapsLink(input: string): Promise<ResolvedMapsLink | { error: string }> {
  const text = input.trim()
  if (/\shttps?:\/\//i.test(text)) return { error: 'Use one map link at a time.' }
  const direct = mapsPointFromText(text)
  if (direct) return direct

  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return { error: 'That is not a link. Paste the link shared from Google Maps.' }
  }
  if (!allowed(url)) return { error: 'Only Google Maps links can be used here.' }

  // Only shortened shares need redirects. Never let another redirect
  // resolve competing destinations from an already expanded map URL.
  for (let hop = 0; hop < MAX_HOPS && ['maps.app.goo.gl','goo.gl','g.co'].includes(url.hostname); hop++) {
    let res: Response
    try {
      res = await fetch(url.toString(), {
        redirect: 'manual',
        cache: 'no-store',
        headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36' },
        signal: AbortSignal.timeout(7000),
      })
    } catch {
      return { error: 'Could not open that link. Check the connection and try again.' }
    }
    const location = res.headers.get('location')
    if (res.status < 300 || res.status >= 400 || !location) break
    let next: URL
    try { next = new URL(location, url) }
    catch { return { error: 'That map link is invalid.' } }
    if (!allowed(next)) return { error: 'That link left Google Maps. Please share a fresh map pin.' }
    const found = mapsPointFromText(next.toString())
    if (found) return found
    url = next
  }

  let name: string | null
  try { name = placeName(url) }
  catch { return { error: 'That map link is invalid.' } }
  if (name) {
    const hit = await geocodeInMauritius(name)
    if (hit) return { lat: hit.lat, lng: hit.lng, approximate: true, label: name }
    return { error: `Could not find "${name}" on the map. Ask the client to share the pin instead of the place name.` }
  }
  return { error: 'That link has no location in it. Ask the client to share their location pin from Google Maps.' }
}
