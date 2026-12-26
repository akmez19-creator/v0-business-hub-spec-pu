'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink, List, MapPin, Navigation, Search, X } from 'lucide-react'
import type { GoogleDeliveryStop } from '@/lib/google-delivery-stops'
import { googleDirectionsUrl, googleSearchUrl, type Landmark } from './google-maps-client'
import { attachPins, attachTraffic, positionMap } from './google-round-layers'
import { useGoogleRoundMap } from './use-google-round-map'
import { GooglePinPicker } from './google-pin-picker'
import type { PinPoint } from './pin-review'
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
  onUsePin?: (point: PinPoint) => boolean
  onClose: () => void
  initialStopId?: string
  orderSource?: 'sheet' | 'route'
}

function stopLabel(stop: GoogleDeliveryStop, index: number, sheet: boolean) {
  return stop.lines.length ? '#' + stop.lines.join(', #') : sheet ? 'Off sheet' : 'Stop ' + (index + 1)
}

export function GoogleRound({ stops, deliveryDate, riderId, riderMap, allowUnassigned, onRiderChange, onClose, onRetry, pinMode, onUsePin, initialStopId, orderSource }: Props) {
  const [cameraError, setCameraError] = useState(false)
  const [pinError, setPinError] = useState(false)
  const [trafficError, setTrafficError] = useState(false)
  const [satelliteError, setSatelliteError] = useState(false)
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
  const { container, view, ready, failed, slow } = useGoogleRoundMap(stop)
  const map = view?.map ?? null
  const targetIndex = pinMode ? stops.findIndex(s => s.id === initialStopId) : -1
  const editing = pinMode && onUsePin && targetIndex >= 0 && selected === targetIndex && !failed
  const pinned = stops.filter(s => s.point).length
  const shown = useMemo(() => stops.map((s, index) => ({ s, index })).filter(({ s, index }) =>
    [s.name, s.locality, s.rider, stopLabel(s, index, orderSource === 'sheet')].join(' ').toLowerCase().includes(filter.trim().toLowerCase())
  ), [stops, filter, orderSource])

  const move = useCallback((target?: GoogleDeliveryStop, landmark?: Landmark) => {
    if (view) setCameraError(!positionMap(view.map, view.sdk, stops, target, landmark))
  }, [view, stops])

  // Avoid resetting the rider's camera on the shared 60-second roster refresh.
  const framed = useRef<string | null>(null)
  useEffect(() => {
    if (!view || framed.current === riderId) return
    framed.current = riderId
    move(stop)
  }, [view, riderId, stop, move])

  const choose = useCallback((index: number) => {
    const next = stops[index]
    if (!next) return
    setPlace(null); setSelectedId(next.id); setList(false); setFilter(''); setPins(true)
    move(next)
  }, [stops, move])

  useEffect(() => {
    if (!view || !ready) return
    setPinError(false)
    return attachPins(view.map, view.sdk.SymbolPath?.CIRCLE, stops, selected, place, pins,
      orderSource === 'sheet', choose, () => setPinError(true))
  }, [view, ready, stops, selected, place, pins, orderSource, choose])

  useEffect(() => {
    if (!view || !ready || !traffic) return
    setTrafficError(false)
    return attachTraffic(view.map, view.sdk.TrafficLayer, () => {
      setTrafficError(true)
      setTraffic(false)
    })
  }, [view, ready, traffic])

  function toggleSatellite() {
    if (!map) return
    try {
      map.setMapTypeId(satellite ? 'roadmap' : 'hybrid')
      setSatellite(!satellite)
      setSatelliteError(false)
    } catch { setSatelliteError(true) }
  }

  const warning = [
    slow && 'Map tiles are slow to load.',
    cameraError && 'Map could not centre on this location. Use Open.',
    pinError && 'Pins unavailable. Choose a delivery in Stops.',
    trafficError && 'Traffic unavailable.',
    satelliteError && 'Satellite unavailable.',
  ].filter(Boolean).join(' ')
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
        if (item) move(undefined, item)
      }} />}
      {!failed && <div className="flex shrink-0 gap-1.5 overflow-x-auto px-2 pb-2">
        <button type="button" disabled={!map} className={control} aria-pressed={satellite} onClick={toggleSatellite}>Satellite</button>
        <button type="button" disabled={!map} className={control} aria-pressed={traffic} onClick={() => setTraffic(!traffic)}>Traffic</button>
        <button type="button" disabled={!map} className={control} aria-pressed={pins} onClick={() => setPins(!pins)}>Pins</button>
        <button type="button" disabled={!map} className={control} onClick={() => {
          setSelectedId(undefined); setPlace(null); setPins(true); move()
        }}>Overview</button>
      </div>}
      {!failed && warning && <div role="status" className="flex shrink-0 items-center justify-between gap-2 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900">
        <span>{warning}</span>
        {slow && <button type="button" className="min-h-10 px-2 font-bold underline" onClick={onRetry}>Retry</button>}
      </div>}
      <div className="relative min-h-0 flex-1 bg-slate-100">
        <div className="absolute inset-0">
          <div ref={container} className="h-full w-full" aria-label="Delivery locations" />
        </div>
        {editing && map && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="relative grid size-5 place-items-center rounded-full border-2 border-white bg-rose-600/20 shadow-[0_0_0_2px_#be123c]">
              <div className="size-1.5 rounded-full bg-rose-700 ring-1 ring-white" />
              <MapPin className="absolute bottom-full mb-1 size-9 fill-rose-600 text-white drop-shadow-md" strokeWidth={1.8} />
            </div>
          </div>
        )}
        {(!map || failed) && <div className="absolute inset-0 grid place-content-center gap-3 bg-slate-100 p-5 text-center text-sm" role="status">
          {failed ? <>
            <p className="font-semibold">Google Maps is unavailable here.</p>
            <p>{failed}</p>
            <p>Choose a stop to open it in Google Maps.</p>
            <button className="font-bold text-teal-800 underline" onClick={onRetry}>Retry</button>
          </> : 'Loading Google Maps…'}
        </div>}
      </div>
      {editing && map && onUsePin && (
        <GooglePinPicker key={JSON.stringify([stop.id, place?.id])} map={map} customer={stop.name} onUse={onUsePin} />
      )}
      {pinMode && !failed && !editing && (
        <div className="shrink-0 bg-slate-950 px-3 py-2 text-center text-sm text-white">
          {targetIndex >= 0 && onUsePin
            ? <button type="button" className="min-h-10 font-semibold text-teal-200" onClick={() => choose(targetIndex)}>
                Return to {stops[targetIndex].name} to place the pin
              </button>
            : 'This stop has changed. Go back and reopen it from the list.'}
        </div>
      )}
      <footer className="flex max-h-[28dvh] shrink-0 items-center gap-2 overflow-y-auto border-t border-slate-200 p-2.5 text-sm">
        {place ? <div className="min-w-0 flex-1">
          <p className="truncate font-bold text-amber-800">★ {place.name}</p>
          <p className="line-clamp-2 text-xs text-slate-600">{place.address} <Attribution place={place} /></p>
          <button className="mt-1 font-semibold text-teal-800" onClick={() => {
            setPlace(null); move(stop)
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
