type Point = google.maps.LatLngLiteral
type GoogleWindow = Window & {
  google?: typeof google
  gm_authFailure?: () => void
  mbmDeliveryMapsReady?: () => void
}

let loading: Promise<typeof google.maps> | undefined

// Never load the SDK in the ordinary map, or construct another map on a roster refresh.
export function loadGoogleMaps() {
  const scope = window as GoogleWindow
  if (typeof scope.google?.maps?.Map === 'function') return Promise.resolve(scope.google.maps)
  if (loading) return loading
  const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim()
  if (!key) return Promise.reject(new Error('Missing browser key'))
  loading = new Promise<typeof google.maps>((resolve, reject) => {
    const script = document.createElement('script')
    const fail = () => {
      clearTimeout(timer)
      script.remove()
      loading = undefined
      delete scope.mbmDeliveryMapsReady
      reject(new Error('Map unavailable'))
    }
    const timer = window.setTimeout(fail, 18000)
    scope.mbmDeliveryMapsReady = () => {
      if (typeof scope.google?.maps?.Map !== 'function') return fail()
      clearTimeout(timer)
      delete scope.mbmDeliveryMapsReady
      resolve(scope.google.maps)
    }
    script.onerror = fail
    script.async = true
    script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
      key, callback: 'mbmDeliveryMapsReady', loading: 'async', v: 'quarterly', region: 'MU',
    })
    document.head.appendChild(script)
  })
  return loading
}

export function watchMapAuthFailure(onFailure: () => void) {
  const scope = window as GoogleWindow
  const previous = scope.gm_authFailure
  const handle = () => { onFailure(); previous?.() }
  scope.gm_authFailure = handle
  return () => {
    if (scope.gm_authFailure === handle) scope.gm_authFailure = previous
  }
}

export const island = { lat: -20.26, lng: 57.57 }

export function googleSearchUrl(query: string, placeId?: string) {
  const params = new URLSearchParams({ api: '1', query })
  if (placeId) params.set('query_place_id', placeId)
  return 'https://www.google.com/maps/search/?' + params
}

export function googleDirectionsUrl(point: Point) {
  return 'https://www.google.com/maps/dir/?' + new URLSearchParams({
    api: '1', destination: `${point.lat},${point.lng}`, travelmode: 'driving',
  })
}

export type Landmark = {
  id: string
  name: string
  address: string
  point: Point
  providers: { name: string; url: string | null }[]
}

export async function findLandmarks(text: string, center: Point): Promise<Landmark[]> {
  const query = text.trim()
  if (!query) return []
  const { Place } = await google.maps.importLibrary('places') as google.maps.PlacesLibrary
  const { places } = await Place.searchByText({
    textQuery: query,
    region: 'mu',
    fields: ['id', 'location', 'displayName', 'formattedAddress'],
    maxResultCount: 10,
    locationBias: { center, radius: 5000 },
  })
  // Keep results ephemeral and preserve same-name branches as separate places.
  return places.flatMap(place => !place.location ? [] : [{
    id: place.id,
    name: place.displayName || place.formattedAddress || query,
    address: place.formattedAddress || '',
    point: place.location.toJSON(),
    providers: (place.attributions ?? []).flatMap(a => a.provider ? [{
      name: a.provider, url: a.providerURI?.startsWith('https://') ? a.providerURI : null,
    }] : []),
  }])
}
