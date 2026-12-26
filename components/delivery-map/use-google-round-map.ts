'use client'

import { useEffect, useRef, useState } from 'react'
import type { GoogleDeliveryStop } from '@/lib/google-delivery-stops'
import { loadGoogleMaps, watchMapAuthFailure } from './google-maps-client'
import { stopCamera } from './google-round-layers'

type GoogleView = { map: google.maps.Map; sdk: typeof google.maps }

export function useGoogleRoundMap(stop?: GoogleDeliveryStop) {
  const container = useRef<HTMLDivElement>(null)
  const initial = useRef(stopCamera(stop))
  const [view, setView] = useState<GoogleView | null>(null)
  const [failed, setFailed] = useState('')
  const [ready, setReady] = useState(false)
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    let closed = false
    let rejected = false
    let timeout: number | undefined
    const listeners: google.maps.MapsEventListener[] = []
    const cleanup = watchMapAuthFailure(() => {
      if (closed) return
      rejected = true
      setFailed('Google declined access to the map. Check the site key and billing settings.')
    })
    loadGoogleMaps().then(sdk => {
      if (closed || rejected || !container.current) return
      let map
      try {
        map = new sdk.Map(container.current, {
          ...initial.current, clickableIcons: true, gestureHandling: 'greedy',
          mapTypeControl: false, fullscreenControl: false, streetViewControl: false,
          zoomControl: true, scaleControl: true,
          // Keep the live pin editor's WebGL context available on mobile.
          renderingType: sdk.RenderingType?.RASTER,
          mapId: process.env.NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID || undefined,
        })
      } catch {
        if (!rejected) setFailed('Google loaded but could not start the map display.')
        return
      }
      if (rejected) return
      setView({ map, sdk })
      // Let Google initialise its own panes before installing optional layers.
      // Never block the stop list, search or Back on tile downloads.
      const markReady = () => { if (!closed) setReady(true) }
      try {
        listeners.push(map.addListener('idle', markReady))
        timeout = window.setTimeout(() => {
          if (!closed) { setSlow(true); markReady() }
        }, 12000)
        listeners.push(map.addListener('tilesloaded', () => {
          clearTimeout(timeout)
          if (!closed) { setSlow(false); markReady() }
        }))
      } catch {
        clearTimeout(timeout)
        markReady()
      }
    }).catch(error => {
      if (closed || rejected) return
      setFailed(error instanceof Error && error.message === 'Missing browser key'
        ? 'The Google Maps browser key is missing.'
        : 'The Google Maps script did not load. Check your connection and retry.')
    })
    return () => {
      closed = true
      cleanup()
      clearTimeout(timeout)
      for (const listener of listeners) {
        try { listener.remove() } catch { /* Already released by Google. */ }
      }
    }
  }, [])

  return { container, view: failed ? null : view, ready, failed, slow }
}
