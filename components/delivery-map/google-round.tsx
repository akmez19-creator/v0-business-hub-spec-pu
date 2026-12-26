'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink, List, MapPin, Navigation, Search, X } from 'lucide-react'
import type { GoogleDeliveryStop } from '@/lib/google-delivery-stops'
import { googleDirectionsUrl, googleSearchUrl, island, loadGoogleMaps, watchMapAuthFailure, type Landmark } from './google-maps-client'
import { Attribution, GooglePlaceSearch } from './google-place-search'

type Props = {
  stops: GoogleDeliveryStop[]
  deliveryDate: string
  riderId: string
  riderMap: Record<string, string>
  allowUnassigned?: boolean
  onRiderChange?: (id: string) => void
  onRetry: () => void
  pinMode?: boolean
  onClose: () => void
  initialStopId?: string
  orderSource?: 'sheet' | 'route'
}

function fitRound(map: google.maps.Map, stops: GoogleDeliveryStop[]) {
  const points = stops.flatMap(stop => stop.point ?? stop.area ?? [])
  const first = points[0] ?? island
  if (points.some(p => p.lat !== first.lat || p.lng !== first.lng)) {
    const bounds = new google.maps.LatLngBounds()
    points.forEach(p => bounds.extend(p))
    map.fitBounds(bounds, 52)
  } else {
    map.setCenter(first)
    map.setZoom(stops.some(stop => stop.point) ? 18 : points.length ? 15 : 10)
  }
}

function focusStop(map: google.maps.Map, stop: GoogleDeliveryStop) {
  map.setCenter(stop.point ?? stop.area ?? island)
  map.setZoom(stop.point ? 18 : stop.area ? 15 : 10)
}

function stopLabel(stop: GoogleDeliveryStop, index: number, sheet: boolean) {
  return stop.lines.length ? '#' + stop.lines.join(', #') : sheet ? 'Off sheet' : 'Stop ' + (index + 1)
}

// The Data layer uses only anonymous marker indices and coordinates. Customer
// names and verified address details stay in the private delivery list.
function useRoundMarkers(map: google.maps.Map | null, stops: GoogleDeliveryStop[], selected: number, place: Landmark | null, visible: boolean, sheet: boolean, choose: (index: number) => void) {
  const chooseRef = useRef(choose)
  useEffect(() => { chooseRef.current = choose }, [choose])
  useEffect(() => {
    if (!map) return
    const features: google.maps.Data.Feature[] = []
    if (visible) stops.forEach((stop, index) => {
      if (stop.point) features.push(map.data.add({ id: index, geometry: stop.point }))
    })
    if (place) features.push(map.data.add({ id: 'landmark', geometry: place.point }))
    const click = map.data.addListener('click', (event: google.maps.Data.MouseEvent) => {
      const index = event.feature.getId()
      if (typeof index === 'number') chooseRef.current(index)
    })
    return () => { click.remove(); features.forEach(feature => map.data.remove(feature)) }
  }, [map, stops, place, visible])

  useEffect(() => {
    map?.data.setStyle(feature => {
      const index = feature.getId()
      const stop = typeof index === 'number' ? stops[index] : undefined
      const active = selected === index
      const number = stop ? String(stop.lines[0] ?? (sheet ? '+' : Number(index) + 1)) : '★'
      return {
        icon: {
          path: google.maps.SymbolPath.CIRCLE, scale: active || !stop ? 17 : 14,
          strokeWeight: 2, strokeColor: '#fff', fillOpacity: 1,
          fillColor: !stop ? '#b45309' : active ? '#1d4ed8' : stop.status === 'delivered' ? '#637381' : '#0f766e',
        },
        label: { text: number, fontSize: number.length > 2 ? '10px' : '12px', fontWeight: '700', color: '#fff' },
        zIndex: !stop ? 3 : active ? 2 : 1,
        clickable: !!stop,
      }
    })
  }, [map, stops, selected, sheet])
}

export function GoogleRound({ stops, deliveryDate, riderId, riderMap, allowUnassigned, onRiderChange, onClose, onRetry, pinMode, initialStopId, orderSource }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<google.maps.Map | null>(null)
  const [failed, setFailed] = useState(false)
  const [selectedId, setSelectedId] = useState(initialStopId)
  const [place, setPlace] = useState<Landmark | null>(null)
  const [satellite, setSatellite] = useState(false)
  const [traffic, setTraffic] = useState(false)
  const [pins, setPins] = useState(true)
  const [list, setList] = useState(false)
  const [filter, setFilter] = useState('')
  const [externalQuery, setExternalQuery] = useState('')
  const selected = stops.findIndex(s => s.id === selectedId)
  const stop = stops[selected]
  const pinned = stops.filter(s => s.point).length
  const shown = useMemo(() => stops.map((s, index) => ({ s, index })).filter(({ s, index }) =>
    [s.name, s.locality, s.rider, stopLabel(s, index, orderSource === 'sheet')].join(' ').toLowerCase().includes(filter.trim().toLowerCase())
  ), [stops, filter, orderSource])

  useEffect(() => {
    let closed = false
    const fail = () => { if (!closed) setFailed(true) }
    const cleanup = watchMapAuthFailure(fail)
    loadGoogleMaps().then(maps => {
      if (closed || !container.current) return
      setMap(new maps.Map(container.current, {
        center: island, zoom: 10, clickableIcons: true, gestureHandling: 'greedy',
        mapTypeControl: false, fullscreenControl: false, streetViewControl: false,
        zoomControl: true, scaleControl: true,
        // An optional cloud style can add higher POI density without a new build.
        mapId: process.env.NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID || undefined,
      }))
    }).catch(fail)
    return () => { closed = true; cleanup() }
  }, [])

  // Avoid resetting the rider's camera on the shared 60-second roster refresh.
  const framed = useRef<string | null>(null)
  useEffect(() => {
    if (!map || framed.current === riderId) return
    framed.current = riderId
    if (stop) focusStop(map, stop)
    else fitRound(map, stops)
  }, [map, riderId, stop, stops])

  useEffect(() => {
    if (!map || !traffic) return
    const layer = new google.maps.TrafficLayer()
    layer.setMap(map)
    return () => layer.setMap(null)
  }, [map, traffic])
  function choose(index: number) {
    const next = stops[index]
    if (!next) return
    setPlace(null); setSelectedId(next.id); setList(false); setFilter(''); setPins(true)
    if (map) focusStop(map, next)
  }
  useRoundMarkers(map, stops, selected, place, pins, orderSource === 'sheet', choose)
  const areaName = stop?.locality && stop.locality !== 'Unassigned' ? stop.locality + ', Mauritius' : 'Mauritius'
  const external = place ? googleSearchUrl(place.name, place.id) :
    stop?.point ? googleSearchUrl(`${stop.point.lat},${stop.point.lng}`) : googleSearchUrl(areaName)
  const control = 'min-h-10 shrink-0 rounded-full border border-slate-200 px-3 text-xs font-semibold aria-pressed:border-teal-700 aria-pressed:bg-teal-50 aria-pressed:text-teal-900 disabled:opacity-40'
  return (
    <main className="fixed inset-0 z-[10000] flex h-[100dvh] flex-col overflow-hidden bg-white text-slate-900" style={{ fontFamily: "Geist, system-ui, sans-serif", paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <header className="flex shrink-0 items-center gap-2 bg-slate-950 px-2 py-2 text-white">
        <button type="button" onClick={onClose} aria-label={pinMode ? 'Back to pin' : 'Back to deliveries'} className="flex h-11 shrink-0 items-center justify-center gap-1 rounded-xl bg-white/10 px-3 text-sm"><ArrowLeft size={20} />{pinMode && 'Back to pin'}</button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-bold">Google Maps</h1>
          <p className="truncate text-xs text-slate-300">{new Date(deliveryDate + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Indian/Mauritius' })} · {pinned}/{stops.length} pinned</p>
        </div>
        {onRiderChange && (Object.keys(riderMap).length > 1 || allowUnassigned) && (
          <select aria-label="Rider" value={riderId} className="h-11 max-w-[30%] rounded-lg bg-slate-800 px-1 text-sm text-white"
            onChange={e => {
              setList(false); setFilter(''); setExternalQuery(''); setPlace(null); setSelectedId(undefined); onRiderChange(e.target.value)
            }}>
            <option value="all">All riders</option>
            {Object.entries(riderMap).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            {allowUnassigned && <option value="unassigned">Unassigned</option>}
          </select>
        )}
        <button type="button" className="flex h-11 items-center gap-1.5 rounded-xl bg-teal-700 px-3 text-sm font-semibold" onClick={() => setList(true)}><List size={17} />Stops</button>
      </header>
      {failed && <div className="flex shrink-0 gap-2 p-3">
        <input className="h-11 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-base"
          aria-label="Find a landmark externally" placeholder="Shop, landmark or street" maxLength={160}
          value={externalQuery} onChange={e => setExternalQuery(e.target.value)} />
        <a href={googleSearchUrl([externalQuery.trim(), areaName].filter(Boolean).join(', '))}
          className="flex items-center gap-1 rounded-xl bg-teal-800 px-3 text-sm font-semibold text-white"
          target="_blank" rel="noopener noreferrer">Search <ExternalLink size={15} /></a>
      </div>}
      {!failed && <GooglePlaceSearch key={JSON.stringify([riderId, selectedId])} map={map} onChoose={item => {
        setPlace(item)
        if (item && map) { map.setCenter(item.point); map.setZoom(18) }
      }} />}
      {!failed && <div className="flex shrink-0 gap-1.5 overflow-x-auto px-2 pb-2">
        <button type="button" disabled={!map} className={control} aria-pressed={satellite} onClick={() => { map?.setMapTypeId(satellite ? 'roadmap' : 'hybrid'); setSatellite(!satellite) }}>Satellite</button>
        <button type="button" disabled={!map} className={control} aria-pressed={traffic} onClick={() => setTraffic(!traffic)}>Traffic</button>
        <button type="button" disabled={!map} className={control} aria-pressed={pins} onClick={() => setPins(!pins)}>Pins</button>
        <button type="button" disabled={!map} className={control} onClick={() => {
          setSelectedId(undefined); setPlace(null); setPins(true); if (map) fitRound(map, stops)
        }}>Overview</button>
      </div>}
      <div className="relative min-h-0 flex-1 bg-slate-100">
        <div ref={container} className="absolute inset-0" aria-label="Delivery locations" />
        {(!map || failed) && <div className="absolute inset-0 grid place-content-center gap-3 bg-slate-100 p-5 text-center text-sm" role="status">
          {failed ? <>
            <p className="font-semibold">Google Maps is unavailable here.</p>
            <p>Choose a stop to open it in Google Maps.</p>
            <button className="font-bold text-teal-800 underline" onClick={onRetry}>Retry</button>
          </> : 'Loading Google Maps…'}
        </div>}
      </div>
      <footer className="flex max-h-[28dvh] shrink-0 items-center gap-2 overflow-y-auto border-t border-slate-200 p-2.5 text-sm">
        {place ? <div className="min-w-0 flex-1">
          <p className="truncate font-bold text-amber-800">★ {place.name}</p>
          <p className="line-clamp-2 text-xs text-slate-600">{place.address} <Attribution place={place} /></p>
          <button className="mt-1 font-semibold text-teal-800" onClick={() => {
            setPlace(null); if (map) { if (stop) focusStop(map, stop); else fitRound(map, stops) }
          }}>{stop ? 'Back to stop' : 'Back to round'}</button>
        </div> : stop ? <>
          <button className="grid h-11 w-8 shrink-0 place-items-center disabled:opacity-25" aria-label="Previous stop" disabled={selected <= 0} onClick={() => choose(selected - 1)}><ChevronLeft /></button>
          <button className="min-w-0 flex-1 text-left" onClick={() => choose(selected)}>
            <span className="line-clamp-2 font-bold">{stopLabel(stop, selected, orderSource === 'sheet')} · {stop.name}</span>
            <span className="line-clamp-2 text-xs text-slate-600">{[stop.address, stop.locality].filter(Boolean).join(', ')}</span>
            {!stop.point && <span className="block text-xs font-semibold text-amber-800">{stop.area ? 'Area only · no saved pin' : 'No saved location'}</span>}
          </button>
          <button className="grid h-11 w-8 shrink-0 place-items-center disabled:opacity-25" aria-label="Next stop" disabled={selected >= stops.length - 1} onClick={() => choose(selected + 1)}><ChevronRight /></button>
          {stop.point && <a className="grid size-11 shrink-0 place-items-center rounded-xl bg-teal-800 text-white" href={googleDirectionsUrl(stop.point)} target="_blank" rel="noopener noreferrer" aria-label="Directions to saved pin"><Navigation size={19} /></a>}
        </> : <div className="min-w-0 flex-1">
          <p className="font-bold">{stops.length ? `${stops.length} stops · ${stops.length - pinned} without pins` : 'No stops for this round'}</p>
          <p className="text-xs text-slate-600">Tap a shop for details or choose a stop.</p>
        </div>}
        <a href={external} aria-label="Open in Google Maps" target="_blank" rel="noopener noreferrer" className="flex h-11 shrink-0 items-center gap-1 rounded-xl border border-slate-200 px-3 font-semibold text-teal-800"><ExternalLink size={17} />Open</a>
      </footer>
      {list && <section aria-label="Delivery stops" className="absolute inset-0 z-30 flex flex-col bg-white pt-[env(safe-area-inset-top)]">
        <div className="flex items-center justify-between p-3">
          <h2 className="font-bold">Stops · {orderSource === 'sheet' ? 'Printed order' : orderSource === 'route' ? 'Route order' : 'Overview'}</h2>
          <button aria-label="Close stops" className="p-3" onClick={() => { setList(false); setFilter('') }}><X size={21} /></button>
        </div>
        <label className="mx-3 mb-2 flex items-center gap-2 rounded-xl bg-slate-100 px-3">
          <Search size={18} /><input type="search" value={filter} onChange={e => setFilter(e.target.value)} className="h-11 min-w-0 flex-1 bg-transparent text-base" aria-label="Filter stops" placeholder="Customer, locality or line number" />
        </label>
        <div className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto pb-8">
          {!shown.length && <p className="p-4 text-sm text-slate-600">No matching stops</p>}
          {shown.map(({ s, index }) => <button type="button" key={s.id} className="flex w-full items-center gap-3 p-3 text-left aria-current:bg-teal-50" aria-current={selected === index} onClick={() => choose(index)}>
            <span className="max-w-24 text-sm font-bold text-teal-800">{stopLabel(s, index, orderSource === 'sheet')}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{s.name}</span>
              <span className="block truncate text-xs text-slate-600">{[s.locality, s.rider, s.status].filter(Boolean).join(' · ')}</span>
            </span>
            {s.point ? <MapPin size={18} className="text-teal-700" aria-label="Saved pin" /> : <span className="text-xs text-amber-800">{s.area ? 'Area only' : 'No location'}</span>}
          </button>)}
        </div>
      </section>}
    </main>
  )
}
