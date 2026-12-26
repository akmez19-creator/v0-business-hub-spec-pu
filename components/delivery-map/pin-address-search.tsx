'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import { Loader2, Search, X } from 'lucide-react'

type Point = { lat: number; lng: number }
type Result = { name: string; label: string; center: [number, number]; distance: number }
type Feature = {
  text?: string; place_name?: string; center?: unknown
  geometry?: { coordinates?: unknown }
  properties?: { name?: string; name_en?: string }
}
type SearchMap = {
  getCenter(): Point
  getLayer(id: string): unknown
  queryRenderedFeatures(bounds: undefined, options: { layers: string[] }): Feature[]
}

// Edited pins often have no cluster because every client in the area is already mapped.
export function searchOrigin(region: Point | undefined, pin: Point, map: SearchMap | null) {
  return region ?? (pin.lat && pin.lng ? pin : map?.getCenter())
}

export async function findPinAddresses(query: string, origin: Point, locality: string | null, map: SearchMap | null, token: string, signal: AbortSignal) {
  const { lat, lng } = origin
  const bbox = [lng - 0.05, lat - 0.05, lng + 0.05, lat + 0.05].join(',')
  const tile = `https://api.mapbox.com/v4/mapbox.mapbox-streets-v8/tilequery/${lng},${lat}.json?radius=5000&limit=50&layers=poi_label&access_token=${token}`
  // v5 provides addresses and localities. Nearby landmarks come from the tile and visible layers.
  const address = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?access_token=${token}&bbox=${bbox}&proximity=${lng},${lat}&limit=8&types=address,neighborhood,locality,place`
  const load = async (url: string): Promise<Feature[]> => {
    const request = new AbortController()
    const cancel = () => request.abort()
    if (signal.aborted) return []
    signal.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(cancel, 7000)
    try {
      const response = await fetch(url, { signal: request.signal })
      if (!response.ok) throw new Error('Search unavailable')
      const { features } = await response.json()
      if (!Array.isArray(features)) throw new Error('Invalid search results')
      return features
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
    }
  }
  const results = new Map<string, Result>()
  const add = (f: Feature, geocoded = false) => {
    const name = geocoded ? f.text || f.place_name?.split(',')[0] : f.properties?.name || f.properties?.name_en
    const coords = geocoded ? f.center : f.geometry?.coordinates
    if (!name || (!geocoded && !name.toLowerCase().includes(query.toLowerCase()))) return
    if (!Array.isArray(coords) || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) return
    const [x, y] = coords
    const rad = Math.PI / 180
    const a = Math.sin((y - lat) * rad / 2) ** 2 + Math.cos(lat * rad) * Math.cos(y * rad) * Math.sin((x - lng) * rad / 2) ** 2
    const distance = 12742 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
    if (distance > 5) return
    const label = f.place_name || [name, locality].filter(Boolean).join(', ')
    const key = label.toLowerCase()
    if ((results.get(key)?.distance ?? Infinity) > distance) results.set(key, { name, label, center: [x, y], distance })
  }

  // An unavailable tile layer must not prevent address lookup.
  const [places, addresses] = await Promise.allSettled([load(tile), load(address)])
  if (signal.aborted) return []
  if (places.status === 'fulfilled') places.value.forEach(f => add(f))
  if (addresses.status === 'fulfilled') addresses.value.forEach(f => add(f, true))
  if (map) {
    try {
      const layers = ['poi-label', 'poi-label-minor', 'road-label', 'road-label-simple'].filter(id => map.getLayer(id))
      if (layers.length) map.queryRenderedFeatures(undefined, { layers }).forEach(f => add(f))
    } catch { /* The style can change while a search is running. */ }
  }
  if (!results.size && addresses.status === 'rejected') throw new Error('Address search unavailable')
  return [...results.values()].sort((a, b) => a.distance - b.distance).slice(0, 10)
}

type PinSearchProps = {
  review?: { ok: boolean } | null
  pin: Point & { customerName: string; locality: string | null; pinRecheck?: boolean; locationFlagged?: boolean }
  region?: Point
  mapRef: RefObject<SearchMap | null>
  token: string
  onSelect: (center: [number, number]) => void
}

export function PinAddressSearch({ pin, region, mapRef, token, onSelect, review }: PinSearchProps) {
  const [value, setValue] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [state, setState] = useState<'idle' | 'loading' | 'none' | 'error'>('idle')
  const input = useRef<HTMLInputElement>(null)
  const query = value.trim()
  const lat = region?.lat, lng = region?.lng
  const resultList = useRef<HTMLDivElement>(null)

  // A deliberate handoff clears the old suggestions. Back alone keeps the draft.
  useEffect(() => {
    if (review) setValue('')
  }, [review])

  // Mobile keyboards can shrink the visual viewport without changing vh/dvh.
  useEffect(() => {
    const viewport = window.visualViewport
    const list = resultList.current
    if (!viewport || !list) return
    const resize = () => {
      const available = viewport.height + viewport.offsetTop - list.getBoundingClientRect().top - 16
      list.style.maxHeight = `min(13rem, 32dvh, ${Math.max(50, available)}px)`
    }
    resize()
    viewport.addEventListener('resize', resize)
    viewport.addEventListener('scroll', resize)
    return () => {
      viewport.removeEventListener('resize', resize)
      viewport.removeEventListener('scroll', resize)
    }
  }, [results.length])

  useEffect(() => {
    setResults([])
    if (query.length < 2) { setState('idle'); return }
    setState('loading')
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      const center = searchOrigin(lat != null && lng != null ? { lat, lng } : undefined, pin, mapRef.current)
      if (!center || !token) { setState('error'); return }
      try {
        const matches = await findPinAddresses(query, center, pin.locality, mapRef.current, token, signal)
        if (signal.aborted) return
        setResults(matches)
        setState(matches.length ? 'idle' : 'none')
      } catch {
        if (!signal.aborted) setState('error')
      }
    }, 300)
    return () => { clearTimeout(timer); controller.abort() }
  }, [query, lat, lng, pin, token, mapRef])

  // The rider picker is a sibling of the map at top-3, even in iOS fullscreen.
  // Leave its entire 44px row free and keep the search input at 16px on Safari.
  return (
    <div className="absolute z-50 mx-auto max-w-xl rounded-2xl border border-cyan-300/40 bg-zinc-950/95 p-2 shadow-xl"
      style={{ top: 'calc(4rem + env(safe-area-inset-top, 0px))', left: 'max(.75rem, env(safe-area-inset-left, 0px))', right: 'max(.75rem, env(safe-area-inset-right, 0px))' }}>
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1 text-xs font-medium">
        <span className="truncate text-white">{pin.customerName}</span>
        <span className="max-w-[55%] truncate text-cyan-300">{pin.locality || 'Map area'}</span>
      </div>
      <div className="flex h-11 items-center gap-2 rounded-xl border border-white/20 bg-white/10 pl-3 pr-1 focus-within:border-cyan-300">
        {state === 'loading' ? <Loader2 className="size-4 shrink-0 animate-spin text-cyan-300" /> : <Search className="size-4 shrink-0 text-cyan-300" />}
        <input ref={input} type="text" inputMode="search" enterKeyHint="search" autoComplete="off"
          aria-label="Search for a street or landmark" placeholder="Search street or landmark"
          value={value} onChange={e => setValue(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') { setValue(''); e.currentTarget.blur() }
            if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-[16px] text-white outline-none placeholder:text-white/65" />
        {value && <button type="button" aria-label="Clear search" className="grid size-10 shrink-0 place-items-center text-white/80"
          onClick={() => { setValue(''); input.current?.focus() }}><X className="size-4" /></button>}
      </div>
      <div role="status" className="text-center text-xs text-white/90">
        {review && !review.ok && <p className="pt-2 text-amber-200">Preview failed. Retry Google or cancel and reopen the stop.</p>}
        {review?.ok && !query && <p className="pt-2 text-cyan-200">Check the crosshair. Adjust the map, then tap Confirm Pin.</p>}
        {review?.ok && (pin.pinRecheck || pin.locationFlagged) && <p className="pt-1 text-amber-200">This address still needs verification. Saving a pin keeps the existing flag.</p>}
        {state === 'none' && <p className="pt-2">No match within 5 km. Try another street or landmark.</p>}
        {state === 'error' && <p className="pt-2">Search unavailable. Try again or move the map manually.</p>}
      </div>
      {results.length > 0 && (
        <div ref={resultList} className="mt-1 max-h-[min(13rem,32dvh)] overflow-y-auto overscroll-contain">
          {results.map(result => (
            <button key={result.label} type="button" className="block min-h-11 w-full border-b border-white/10 px-2 py-2 text-left last:border-0 hover:bg-white/10 active:bg-white/20"
              onClick={() => { input.current?.blur(); setValue(''); onSelect(result.center) }}>
              <span className="block truncate text-sm font-semibold text-white">{result.name}</span>
              <span className="block truncate text-xs text-white/70">{result.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
