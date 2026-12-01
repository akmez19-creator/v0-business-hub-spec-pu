'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, ArrowUp, ArrowUpLeft, ArrowUpRight, CornerUpLeft, CornerUpRight, Crosshair, Flag, Loader2, Map as MapIcon, RotateCcw, Volume2, VolumeX, X } from 'lucide-react'

/**
 * 3D DRIVE: full-screen "game" navigation for the rider's optimised round.
 *
 * Everything on screen is real data: the rider's GPS (position, speed,
 * heading), Mapbox Directions with live traffic for every remaining stop in
 * the optimised order, and Mapbox Standard's 3D buildings, landmarks and
 * terrain. The camera rides low behind the rider and turns with the road.
 *
 * It only navigates. Arriving at a client hands control back to the normal map
 * (onArrive) so the delivery is recorded exactly as before; reopening 3D Drive
 * continues from the next stop that is not done.
 */

export type DriveStop = {
  id: string
  name: string
  lat: number
  lng: number
  amount: number
  locality: string | null
  status: string
}

type Step = { instruction: string; distance: number; type: string; modifier: string; name: string; location: [number, number] }
type Leg = { distance: number; duration: number; steps: Step[] }
type Route = { geometry: { type: 'LineString'; coordinates: [number, number][] }; legs: Leg[]; distance: number; duration: number }

const DONE = new Set(['delivered', 'nwd', 'cms'])
const ARRIVE_M = 45
const OFF_ROUTE_M = 70
const REROUTE_GAP_MS = 15_000
const mbgl = () => (window as unknown as { mapboxgl: any }).mapboxgl

function metersBetween(a: [number, number], b: [number, number]) {
  const R = 6371000
  const dLat = ((b[1] - a[1]) * Math.PI) / 180
  const dLng = ((b[0] - a[0]) * Math.PI) / 180
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a[1] * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(s))
}

function bearingBetween(a: [number, number], b: [number, number]) {
  const dL = ((b[0] - a[0]) * Math.PI) / 180
  const y = Math.sin(dL) * Math.cos((b[1] * Math.PI) / 180)
  const x = Math.cos((a[1] * Math.PI) / 180) * Math.sin((b[1] * Math.PI) / 180) - Math.sin((a[1] * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180) * Math.cos(dL)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

/** Distance from a point to the route, and how far along it the nearest point is. */
function nearestOnRoute(p: [number, number], line: [number, number][]) {
  let best = Infinity
  let bestIdx = 0
  for (let i = 0; i < line.length; i += 1) {
    const d = metersBetween(p, line[i])
    if (d < best) { best = d; bestIdx = i }
  }
  return { distance: best, index: bestIdx }
}

const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10_000 ? 0 : 1)} km` : `${Math.max(0, Math.round(m / 10) * 10)} m`)
const fmtClock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

/** Mapbox Standard's light presets, picked from the rider's own clock. */
function lightForHour(h: number) {
  if (h >= 5 && h < 7) return 'dawn'
  if (h >= 7 && h < 17) return 'day'
  if (h >= 17 && h < 19) return 'dusk'
  return 'night'
}

function ManeuverIcon({ type, modifier, className }: { type: string; modifier: string; className?: string }) {
  if (type === 'arrive') return <Flag className={className} />
  if (type === 'roundabout' || type === 'rotary') return <RotateCcw className={className} />
  if (modifier === 'sharp left') return <CornerUpLeft className={className} />
  if (modifier === 'sharp right') return <CornerUpRight className={className} />
  if (modifier === 'left') return <ArrowLeft className={className} />
  if (modifier === 'right') return <ArrowRight className={className} />
  if (modifier === 'slight left') return <ArrowUpLeft className={className} />
  if (modifier === 'slight right') return <ArrowUpRight className={className} />
  if (modifier === 'uturn') return <RotateCcw className={className} />
  return <ArrowUp className={className} />
}

export function Drive3D({
  stops,
  mapboxToken,
  onArrive,
  onClose,
}: {
  stops: DriveStop[]
  mapboxToken: string
  onArrive: (stopId: string) => void
  onClose: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<any>(null)
  const riderMarkerRef = useRef<any>(null)
  const stopMarkersRef = useRef<any[]>([])
  const watchRef = useRef<number | null>(null)
  const lastRerouteRef = useRef(0)
  const offRouteCountRef = useRef(0)
  const spokenRef = useRef<Set<string>>(new Set())
  const followRef = useRef(true)
  const posRef = useRef<[number, number] | null>(null)
  const headingRef = useRef(0)

  const remaining = useMemo(() => stops.filter((s) => !DONE.has(s.status)), [stops])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [route, setRoute] = useState<Route | null>(null)
  const [routing, setRouting] = useState(false)
  const [pos, setPos] = useState<[number, number] | null>(null)
  const [speedKmh, setSpeedKmh] = useState(0)
  const [stepIdx, setStepIdx] = useState(0)
  const [toManeuver, setToManeuver] = useState<number | null>(null)
  const [toClient, setToClient] = useState<number | null>(null)
  const [stopIdx, setStopIdx] = useState(0)
  const [arrived, setArrived] = useState(false)
  const [follow, setFollow] = useState(true)
  const [voice, setVoice] = useState(true)
  const [overview, setOverview] = useState(false)

  const target = remaining[stopIdx] ?? null
  const leg = route?.legs?.[0] ?? null
  const step = leg?.steps?.[stepIdx] ?? null
  const nextStep = leg?.steps?.[stepIdx + 1] ?? null

  const speak = useCallback((key: string, text: string) => {
    if (!voice || spokenRef.current.has(key) || typeof window === 'undefined' || !('speechSynthesis' in window)) return
    spokenRef.current.add(key)
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'en-GB'
    u.rate = 1.02
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(u)
  }, [voice])

  // ── Map ──
  useEffect(() => {
    const mb = mbgl()
    if (!mb || !containerRef.current) { setError('The map is still loading. Close and try again.'); return }
    mb.accessToken = mapboxToken
    const start: [number, number] = remaining[0] ? [remaining[0].lng, remaining[0].lat] : [57.5, -20.2]
    const map = new mb.Map({
      container: containerRef.current,
      style: 'mapbox://styles/mapbox/standard',
      center: start,
      zoom: 17,
      pitch: 68,
      bearing: 0,
      maxPitch: 85,
      antialias: true,
      attributionControl: false,
      config: {
        basemap: {
          lightPreset: lightForHour(new Date().getHours()),
          show3dObjects: true,
          showPlaceLabels: true,
          showRoadLabels: true,
          showPointOfInterestLabels: true,
          showTransitLabels: false,
        },
      },
    })
    mapRef.current = map
    // Any hand on the map pauses the follow camera; "Recenter" resumes it.
    const stopFollow = () => { followRef.current = false; setFollow(false) }
    map.on('dragstart', stopFollow)
    map.on('pitchstart', (e: any) => { if (e.originalEvent) stopFollow() })

    map.on('style.load', () => {
      try {
        map.addSource('mapbox-dem', { type: 'raster-dem', url: 'mapbox://mapbox.mapbox-terrain-dem-v1', tileSize: 512, maxzoom: 14 })
        map.setTerrain({ source: 'mapbox-dem', exaggeration: 1.25 })
      } catch {}
      try { map.setFog({ range: [0.8, 9], color: 'rgba(186, 210, 235, 0.6)', 'horizon-blend': 0.12, 'high-color': '#245bde', 'space-color': '#000000', 'star-intensity': 0.25 }) } catch {}
      setReady(true)
    })
    return () => {
      stopMarkersRef.current.forEach((m) => m.remove())
      riderMarkerRef.current?.remove()
      map.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── Stop beacons ──
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    stopMarkersRef.current.forEach((m) => m.remove())
    stopMarkersRef.current = remaining.map((s, i) => {
      const current = i === stopIdx
      const el = document.createElement('div')
      el.style.cssText = `display:flex;flex-direction:column;align-items:center;pointer-events:none;opacity:${i < stopIdx ? 0.35 : 1}`
      el.innerHTML = `
        <div style="padding:3px 8px;border-radius:6px;background:${current ? '#0e7490' : 'rgba(15,23,42,0.85)'};border:2px solid ${current ? '#67e8f9' : '#3b82f6'};color:white;font:800 11px ui-monospace,monospace;letter-spacing:.5px;white-space:nowrap;box-shadow:0 0 ${current ? 18 : 8}px ${current ? '#22d3ee' : '#3b82f6'}">${i + 1} · ${s.name.split(' ')[0].toUpperCase()}</div>
        <div style="width:3px;height:${current ? 70 : 34}px;background:linear-gradient(to bottom,${current ? '#67e8f9' : '#3b82f6'},transparent)"></div>
        <div style="width:14px;height:14px;border-radius:50%;background:${current ? '#22d3ee' : '#3b82f6'};box-shadow:0 0 16px ${current ? '#22d3ee' : '#3b82f6'}"></div>`
      return new (mbgl()).Marker({ element: el, anchor: 'bottom' }).setLngLat([s.lng, s.lat]).addTo(map)
    })
  }, [ready, remaining, stopIdx])

  // ── Route: from the rider through every remaining stop, live traffic ──
  const fetchRoute = useCallback(async (from: [number, number], fromStop: number) => {
    const ahead = remaining.slice(fromStop, fromStop + 23)
    if (!ahead.length) return
    setRouting(true)
    lastRerouteRef.current = Date.now()
    try {
      const coords = [from, ...ahead.map((s) => [s.lng, s.lat] as [number, number])].map((c) => c.join(',')).join(';')
      const q = `steps=true&geometries=geojson&overview=full&banner_instructions=true&voice_instructions=false&roundabout_exits=true&language=en&annotations=congestion&access_token=${mapboxToken}`
      let data = await fetch(`https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${coords}?${q}`).then((r) => r.json())
      if (!data.routes?.[0]) data = await fetch(`https://api.mapbox.com/directions/v5/mapbox/driving/${coords}?${q.replace('annotations=congestion&', '')}`).then((r) => r.json())
      const r = data.routes?.[0]
      if (!r) throw new Error(data.message || 'No road route to these stops')
      const legs: Leg[] = r.legs.map((l: any) => ({
        distance: l.distance,
        duration: l.duration,
        steps: (l.steps ?? []).map((s: any) => ({
          instruction: s.maneuver?.instruction ?? '',
          distance: s.distance,
          type: s.maneuver?.type ?? '',
          modifier: s.maneuver?.modifier ?? '',
          name: s.name ?? '',
          location: s.maneuver?.location ?? from,
        })),
      }))
      setRoute({ geometry: r.geometry, legs, distance: r.distance, duration: r.duration })
      setStepIdx(0)
      setToClient(null)
      spokenRef.current.clear()
      setError(null)

      const map = mapRef.current
      if (!map) return
      // Traffic colours per segment of the first leg, then the rest of the round.
      const congestion: string[] = r.legs?.[0]?.annotation?.congestion ?? []
      const line: [number, number][] = r.geometry.coordinates
      const firstLegEnd = Math.min(line.length - 1, congestion.length)
      const segs = []
      for (let i = 0; i < firstLegEnd; i += 1) {
        const level = congestion[i]
        const color = level === 'severe' ? '#ef4444' : level === 'heavy' ? '#f97316' : level === 'moderate' ? '#eab308' : '#22d3ee'
        segs.push({ type: 'Feature', properties: { color }, geometry: { type: 'LineString', coordinates: [line[i], line[i + 1]] } })
      }
      const traffic = { type: 'FeatureCollection', features: segs }
      const full = { type: 'Feature', properties: {}, geometry: r.geometry }
      if (map.getSource('drive-route')) {
        map.getSource('drive-route').setData(full)
        map.getSource('drive-traffic').setData(traffic)
      } else {
        map.addSource('drive-route', { type: 'geojson', data: full })
        map.addSource('drive-traffic', { type: 'geojson', data: traffic })
        const layout = { 'line-join': 'round', 'line-cap': 'round' }
        map.addLayer({ id: 'drive-glow', type: 'line', source: 'drive-route', layout, paint: { 'line-color': '#22d3ee', 'line-width': 26, 'line-opacity': 0.18, 'line-blur': 12, 'line-emissive-strength': 1 } })
        map.addLayer({ id: 'drive-casing', type: 'line', source: 'drive-route', layout, paint: { 'line-color': '#0b1220', 'line-width': 15, 'line-emissive-strength': 1 } })
        map.addLayer({ id: 'drive-line', type: 'line', source: 'drive-route', layout, paint: { 'line-color': '#3b82f6', 'line-width': 9, 'line-emissive-strength': 1 } })
        map.addLayer({ id: 'drive-traffic', type: 'line', source: 'drive-traffic', layout, paint: { 'line-color': ['get', 'color'], 'line-width': 9, 'line-emissive-strength': 1 } })
        map.addLayer({ id: 'drive-core', type: 'line', source: 'drive-route', layout, paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-opacity': 0.7, 'line-dasharray': [0.5, 2.5], 'line-emissive-strength': 1 } })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not get a route')
    } finally {
      setRouting(false)
    }
  }, [remaining, mapboxToken])

  // ── GPS: the real position, speed and heading drive everything ──
  useEffect(() => {
    if (!ready) return
    if (!('geolocation' in navigator)) { setError('This phone gives no GPS to the browser.'); return }
    let first = true
    watchRef.current = navigator.geolocation.watchPosition(
      (p) => {
        const here: [number, number] = [p.coords.longitude, p.coords.latitude]
        const prev = posRef.current
        posRef.current = here
        setPos(here)
        setSpeedKmh(p.coords.speed && p.coords.speed > 0 ? Math.round(p.coords.speed * 3.6) : 0)
        if (typeof p.coords.heading === 'number' && !Number.isNaN(p.coords.heading) && (p.coords.speed ?? 0) > 1) headingRef.current = p.coords.heading
        else if (prev && metersBetween(prev, here) > 4) headingRef.current = bearingBetween(prev, here)
        if (first) { first = false; void fetchRoute(here, 0) }
      },
      (e) => setError(e.code === 1 ? 'Allow location for this site to drive in 3D.' : 'GPS signal lost - waiting for it to come back.'),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 },
    )
    return () => { if (watchRef.current !== null) navigator.geolocation.clearWatch(watchRef.current) }
  }, [ready, fetchRoute])

  // ── Each GPS fix: move the rider, the camera, the turn, the arrival ──
  useEffect(() => {
    const map = mapRef.current
    if (!map || !pos) return
    const heading = headingRef.current

    if (!riderMarkerRef.current) {
      const el = document.createElement('div')
      el.style.cssText = 'width:64px;height:64px;pointer-events:none'
      el.innerHTML = `
        <svg viewBox="0 0 64 64" width="64" height="64" style="filter:drop-shadow(0 0 10px #22d3ee) drop-shadow(0 6px 6px rgba(0,0,0,.6))">
          <circle cx="32" cy="32" r="26" fill="rgba(34,211,238,0.16)" stroke="rgba(103,232,249,0.55)" stroke-width="2"/>
          <path d="M32 8 L50 50 L32 41 L14 50 Z" fill="#22d3ee" stroke="#ecfeff" stroke-width="3" stroke-linejoin="round"/>
        </svg>`
      riderMarkerRef.current = new (mbgl()).Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(pos).setRotation(heading).addTo(map)
    } else {
      riderMarkerRef.current.setLngLat(pos).setRotation(heading)
    }

    if (followRef.current && !overview) {
      // Faster = see further: the camera pulls up and back with speed, like a racing game.
      const zoom = speedKmh > 60 ? 16 : speedKmh > 35 ? 16.6 : 17.4
      map.easeTo({ center: pos, bearing: heading, pitch: 70, zoom, padding: { top: 0, bottom: Math.round(window.innerHeight * 0.38), left: 0, right: 0 }, duration: 950, easing: (t: number) => t })
    }

    if (!route || !target) return
    const line = route.geometry.coordinates
    const near = nearestOnRoute(pos, line)
    // Road distance still to drive to the client: along the line from the
    // rider's point to the point nearest the client.
    const end = nearestOnRoute([target.lng, target.lat], line).index
    let along = 0
    for (let k = near.index; k < end; k += 1) along += metersBetween(line[k], line[k + 1])
    setToClient(along)

    // Off the route for a few fixes in a row: ask Mapbox for a new one.
    offRouteCountRef.current = near.distance > OFF_ROUTE_M ? offRouteCountRef.current + 1 : 0
    if (offRouteCountRef.current >= 3 && Date.now() - lastRerouteRef.current > REROUTE_GAP_MS) {
      offRouteCountRef.current = 0
      speak(`reroute-${Date.now()}`, 'Recalculating')
      void fetchRoute(pos, stopIdx)
      return
    }

    // Advance the turn list once the rider is past a maneuver point.
    const steps = route.legs[0]?.steps ?? []
    let i = stepIdx
    while (i < steps.length - 1 && metersBetween(pos, steps[i].location) < 25) i += 1
    if (i !== stepIdx) setStepIdx(i)
    const upcoming = steps[i]
    if (upcoming) {
      const d = metersBetween(pos, upcoming.location)
      setToManeuver(d)
      if (d < 160 && upcoming.instruction) speak(`${stopIdx}-${i}`, d > 60 ? `In ${Math.round(d / 10) * 10} metres, ${upcoming.instruction}` : upcoming.instruction)
    }

    // Arrival at the client.
    if (!arrived && metersBetween(pos, [target.lng, target.lat]) < ARRIVE_M) {
      setArrived(true)
      speak(`arrive-${target.id}`, `You have arrived at ${target.name.split(' ')[0]}`)
      if ('vibrate' in navigator) navigator.vibrate?.([120, 80, 120])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos])

  const recenter = () => {
    followRef.current = true
    setFollow(true)
    setOverview(false)
    const map = mapRef.current
    if (map && posRef.current) map.easeTo({ center: posRef.current, bearing: headingRef.current, pitch: 70, zoom: 17.4, duration: 700 })
  }

  const showOverview = () => {
    const map = mapRef.current
    if (!map || !route) return
    followRef.current = false
    setFollow(false)
    setOverview(true)
    const b = new (mbgl()).LngLatBounds()
    route.geometry.coordinates.forEach((c) => b.extend(c))
    map.fitBounds(b, { padding: { top: 140, bottom: 260, left: 40, right: 40 }, pitch: 45, bearing: 0, duration: 1100 })
  }

  const goNextStop = () => {
    setArrived(false)
    const next = stopIdx + 1
    if (next >= remaining.length) { onClose(); return }
    setStopIdx(next)
    if (posRef.current) void fetchRoute(posRef.current, next)
  }

  // Round totals for the HUD: whole remaining route, and the current leg.
  const legLeft = toClient ?? leg?.distance ?? 0
  // Mapbox's own traffic-aware duration, scaled to the part of the leg still ahead.
  const legShare = leg && leg.distance > 0 ? Math.min(1, legLeft / leg.distance) : 1
  const legEta = leg ? Date.now() + leg.duration * legShare * 1000 : null
  const eta = route && leg ? Date.now() + (route.duration - leg.duration * (1 - legShare)) * 1000 : null
  const collected = stops.filter((s) => s.status === 'delivered').reduce((sum, s) => sum + (s.amount || 0), 0)

  // Portal to <body>: inside the map page a parent stacking context let the
  // rider filter ("All (52)") sit on top of the 3D screen.
  if (typeof document === 'undefined') return null
  return createPortal(
    <div className="fixed inset-0 z-[9999] bg-black text-white">
      {/* The map goes in a wrapper: mapbox-gl.css sets `.mapboxgl-map
          { position: relative }`, which beat `absolute inset-0` on the
          container itself and left the map 0 px tall - a black screen (2 Dec). */}
      <div className="absolute inset-0">
        <div ref={containerRef} className="h-full w-full" />
      </div>

      {/* Next turn */}
      <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-col gap-2">
        <div className="pointer-events-auto flex items-center gap-3 rounded-2xl border border-cyan-300/30 bg-slate-950/85 p-3 shadow-[0_0_30px_rgba(34,211,238,0.25)] backdrop-blur">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-cyan-500 text-slate-950">
            {routing && !step ? <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" /> : <ManeuverIcon type={step?.type ?? ''} modifier={step?.modifier ?? ''} className="h-8 w-8" />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-mono text-2xl font-black leading-none text-cyan-300">{toManeuver !== null ? fmtDist(toManeuver) : '-'}</p>
            <p className="mt-1 truncate text-sm font-semibold">{step?.instruction || (routing ? 'Finding the best road…' : 'Waiting for GPS…')}</p>
            {step?.name ? <p className="truncate text-xs text-white/50">{step.name}</p> : null}
          </div>
          <button type="button" onClick={onClose} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/10 hover:bg-white/20" aria-label="Exit 3D drive">
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        {nextStep ? (
          <div className="flex w-fit items-center gap-2 rounded-xl border border-white/10 bg-slate-950/75 px-3 py-1.5 text-xs text-white/70 backdrop-blur">
            Then <ManeuverIcon type={nextStep.type} modifier={nextStep.modifier} className="h-4 w-4 text-cyan-300" /> <span className="max-w-[14rem] truncate">{nextStep.name || nextStep.instruction}</span>
          </div>
        ) : null}
        {error ? <p role="alert" className="pointer-events-auto w-fit rounded-xl bg-red-600/90 px-3 py-2 text-xs font-semibold">{error}</p> : null}
      </div>

      {/* Side controls */}
      <div className="absolute right-3 top-1/2 flex -translate-y-1/2 flex-col gap-2">
        <button type="button" onClick={() => setVoice((v) => !v)} className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/15 bg-slate-950/80 backdrop-blur" aria-label={voice ? 'Mute voice' : 'Turn voice on'} aria-pressed={voice}>
          {voice ? <Volume2 className="h-5 w-5" aria-hidden="true" /> : <VolumeX className="h-5 w-5 text-white/50" aria-hidden="true" />}
        </button>
        <button type="button" onClick={showOverview} className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/15 bg-slate-950/80 backdrop-blur" aria-label="Show the whole round">
          <MapIcon className="h-5 w-5" aria-hidden="true" />
        </button>
        {!follow ? (
          <button type="button" onClick={recenter} className="flex h-11 w-11 items-center justify-center rounded-xl bg-cyan-500 text-slate-950 shadow-[0_0_20px_rgba(34,211,238,0.6)]" aria-label="Recenter on me">
            <Crosshair className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {/* Bottom HUD */}
      <div className="absolute inset-x-3 bottom-3 flex flex-col gap-2">
        {arrived && target ? (
          <div className="rounded-2xl border border-emerald-300/40 bg-emerald-950/90 p-4 shadow-[0_0_30px_rgba(16,185,129,0.35)] backdrop-blur">
            <p className="text-xs font-bold uppercase tracking-widest text-emerald-300">Arrived</p>
            <p className="mt-1 text-lg font-black">{target.name}</p>
            <p className="text-xs text-white/60">{target.locality ?? ''}{target.amount ? ` · Rs ${target.amount.toLocaleString('en-US')}` : ''}</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => onArrive(target.id)} className="rounded-xl bg-emerald-500 py-3 text-sm font-black text-emerald-950">Open delivery</button>
              <button type="button" onClick={goNextStop} className="rounded-xl border border-white/20 py-3 text-sm font-bold">{stopIdx + 1 < remaining.length ? 'Next stop' : 'Finish'}</button>
            </div>
          </div>
        ) : null}

        <div className="flex items-stretch gap-2">
          <div className="flex w-20 shrink-0 flex-col items-center justify-center rounded-2xl border border-white/15 bg-slate-950/85 backdrop-blur" aria-label={`Speed ${speedKmh} kilometres per hour`}>
            <span className="font-mono text-3xl font-black leading-none">{speedKmh}</span>
            <span className="text-[10px] font-bold uppercase tracking-widest text-white/50">km/h</span>
          </div>
          <div className="min-w-0 flex-1 rounded-2xl border border-white/15 bg-slate-950/85 p-3 backdrop-blur">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-sm font-black">
                <span className="mr-1.5 rounded-md bg-cyan-500 px-1.5 py-0.5 font-mono text-xs text-slate-950">{target ? stopIdx + 1 : '-'}/{remaining.length}</span>
                {target?.name ?? 'All stops done'}
              </p>
              {target?.amount ? <span className="shrink-0 font-mono text-xs font-bold text-amber-300">Rs {target.amount.toLocaleString('en-US')}</span> : null}
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 text-center">
              <div>
                <p className="font-mono text-base font-black text-cyan-300">{leg ? fmtDist(legLeft) : '-'}</p>
                <p className="text-[10px] uppercase tracking-wider text-white/45">to client</p>
              </div>
              <div>
                <p className="font-mono text-base font-black">{legEta ? fmtClock(legEta) : '-'}</p>
                <p className="text-[10px] uppercase tracking-wider text-white/45">arrive</p>
              </div>
              <div>
                <p className="font-mono text-base font-black">{eta ? fmtClock(eta) : '-'}</p>
                <p className="text-[10px] uppercase tracking-wider text-white/45">round done</p>
              </div>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={stops.length} aria-valuenow={stops.length - remaining.length + stopIdx}>
              <div className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400" style={{ width: `${((stops.length - remaining.length + stopIdx) / Math.max(1, stops.length)) * 100}%` }} />
            </div>
            <p className="mt-1 text-[10px] text-white/45">{route ? `${fmtDist(route.distance)} left in the round` : ''}{collected ? ` · Rs ${collected.toLocaleString('en-US')} collected` : ''}</p>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
