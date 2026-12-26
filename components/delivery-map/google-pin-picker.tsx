'use client'

import { useEffect, useState } from 'react'
import { MapPinCheck } from 'lucide-react'
import { isLocalPin, samePoint, type PinPoint } from './pin-review'

type Props = {
  map: google.maps.Map
  customer: string
  onUse: (point: PinPoint) => boolean
}

const prompt = 'Tap the entrance or drag the map under the pin.'
const unavailable = 'Pin selection unavailable. Use Back to pin.'

// Opening the map, picking a Places result and framing the route are all
// programmatic moves. Only a rider's own tap or drag can nominate a point.
export function GooglePinPicker({ map, customer, onUse }: Props) {
  const [point, setPoint] = useState<PinPoint | null>(null)
  const [hint, setHint] = useState(prompt)
  useEffect(() => {
    let active = true
    let dragging = false
    let pendingDrag = false
    const events: google.maps.MapsEventListener[] = []
    function reset() {
      if (!active) return
      setPoint(null)
      setHint(prompt)
    }
    function pick() {
      if (!active) return
      reset()
      try {
        const center = map.getCenter()?.toJSON()
        if (!center || !isLocalPin(center)) return setHint('Choose a spot on Mauritius island.')
        if ((map.getZoom() ?? 0) < 15) return setHint('Zoom in, then tap the entrance.')
        setPoint(center)
        setHint('Review on your map before saving.')
      } catch { setHint(unavailable) }
    }
    function clear() {
      active = false
      for (const event of events) {
        try { event.remove() } catch { /* The map may have already closed. */ }
      }
    }
    try {
      events.push(map.addListener('center_changed', reset))
      events.push(map.addListener('zoom_changed', reset))
      events.push(map.addListener('dragstart', () => {
        dragging = true
        pendingDrag = false
        reset()
      }))
      events.push(map.addListener('dragend', () => {
        pendingDrag = dragging
        dragging = false
      }))
      events.push(map.addListener('idle', () => {
        if (!pendingDrag || dragging) return
        pendingDrag = false
        pick()
      }))
      events.push(map.addListener('click', (event: google.maps.MapMouseEvent | google.maps.IconMouseEvent) => {
        if (!active) return
        pendingDrag = false
        reset()
        // A shop label opens its Google information card, never a delivery pin.
        if (!event.latLng || ('placeId' in event && event.placeId)) return
        try {
          const tapped = event.latLng.toJSON()
          if (!isLocalPin(tapped)) return setHint('Choose a spot on Mauritius island.')
          map.setCenter(tapped)
          if ((map.getZoom() ?? 0) < 15) {
            map.setZoom(17)
            setHint('Tap the exact entrance to place the pin.')
            return
          }
          pick()
        } catch { setHint(unavailable) }
      }))
    } catch {
      clear()
      setHint(unavailable)
    }
    return clear
  }, [map])

  function usePin() {
    if (!point) return
    try {
      const current = map.getCenter()?.toJSON()
      if (!current || !samePoint(current, point) || (map.getZoom() ?? 0) < 15) {
        setPoint(null)
        setHint(prompt)
        return
      }
      if (!onUse(point)) setHint('Could not preview this pin. Go back and reopen the stop.')
    } catch { setHint(unavailable) }
  }

  return (
    <div className="flex shrink-0 items-center gap-3 bg-slate-950 px-3 py-2 text-white">
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-semibold">{customer}</p>
        <p role="status" className="text-xs leading-4 text-slate-300">{hint}</p>
      </div>
      <button type="button" disabled={!point} onClick={usePin}
        className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-teal-300 px-3 text-sm font-bold text-teal-950 disabled:bg-slate-700 disabled:text-slate-300">
        <MapPinCheck size={17} /> Use this pin
      </button>
    </div>
  )
}
