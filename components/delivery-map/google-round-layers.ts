import type { GoogleDeliveryStop } from '@/lib/google-delivery-stops'
import { island, type Landmark } from './google-maps-client'

export function stopCamera(stop?: GoogleDeliveryStop) {
  return { center: stop?.point ?? stop?.area ?? island, zoom: stop?.point ? 18 : stop?.area ? 15 : 10 }
}

// A camera failure should leave both the base map and the stop list usable.
export function positionMap(map: google.maps.Map, sdk: typeof google.maps, stops: GoogleDeliveryStop[], stop?: GoogleDeliveryStop, place?: Landmark) {
  try {
    if (!stop && !place) {
      const points = stops.flatMap(s => s.point ?? s.area ?? [])
      const first = points[0] ?? island
      if (points.some(p => p.lat !== first.lat || p.lng !== first.lng)) {
        const bounds = new sdk.LatLngBounds()
        points.forEach(p => bounds.extend(p))
        map.fitBounds(bounds, 52)
        return true
      }
      stop = stops.find(s => s.point) ?? stops.find(s => s.area)
    }
    const camera = place ? { center: place.point, zoom: 18 } : stopCamera(stop)
    map.setCenter(camera.center)
    map.setZoom(camera.zoom)
    return true
  } catch {
    return false
  }
}

// Never send customer names or addresses to the Data layer. It only needs an
// anonymous index and a verified point. A locality centre is never a pin.
export function attachPins(
  map: google.maps.Map, circle: google.maps.SymbolPath, stops: GoogleDeliveryStop[],
  selected: number, place: Landmark | null, visible: boolean, sheet: boolean,
  choose: (index: number) => void, onError: () => void,
) {
  const features: google.maps.Data.Feature[] = []
  let click: google.maps.MapsEventListener | undefined
  let active = true
  function clear() {
    if (!active) return
    active = false
    try { click?.remove() } catch { /* The SDK may already have disposed the listener. */ }
    for (const feature of features) {
      try { map.data.remove(feature) } catch { /* Continue removing the other markers. */ }
    }
  }
  try {
    if (circle == null) throw new Error('Missing pin symbol')
    if (visible) stops.forEach((stop, index) => {
      if (stop.point) features.push(map.data.add({ id: index, geometry: stop.point }))
    })
    if (place) features.push(map.data.add({ id: 'landmark', geometry: place.point }))
    if (!features.length) return clear
    map.data.setStyle(feature => {
      if (!active) return { visible: false }
      let index
      try { index = feature.getId() } catch { onError(); return { visible: false } }
      const stop = typeof index === 'number' ? stops[index] : undefined
      const current = selected === index
      const number = stop ? String(stop.lines[0] ?? (sheet ? '+' : Number(index) + 1)) : '★'
      return {
        icon: {
          path: circle, scale: current || !stop ? 17 : 14,
          strokeWeight: 2, strokeColor: '#fff', fillOpacity: 1,
          fillColor: !stop ? '#b45309' : current ? '#1d4ed8' : stop.status === 'delivered' ? '#637381' : '#0f766e',
        },
        label: { text: number, fontSize: number.length > 2 ? '10px' : '12px', fontWeight: '700', color: '#fff' },
        zIndex: !stop ? 3 : current ? 2 : 1,
        clickable: !!stop,
      }
    })
    click = map.data.addListener('click', (event: google.maps.Data.MouseEvent) => {
      if (!active) return
      try {
        const index = event.feature.getId()
        if (typeof index === 'number' && stops[index]?.point) choose(index)
      } catch { onError() }
    })
  } catch {
    clear()
    onError()
  }
  return clear
}

export function attachTraffic(map: google.maps.Map, TrafficLayer: typeof google.maps.TrafficLayer, onError: () => void) {
  let layer: google.maps.TrafficLayer | undefined
  function clear() {
    try { layer?.setMap(null) } catch { /* Keep Back usable during SDK teardown. */ }
    layer = undefined
  }
  try {
    layer = new TrafficLayer()
    layer.setMap(map)
  } catch {
    clear()
    onError()
  }
  return clear
}
