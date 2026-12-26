'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ExternalLink, Loader2, Search, X } from 'lucide-react'
import { findLandmarks, googleSearchUrl, island, type Landmark } from './google-maps-client'

export function Attribution({ place }: { place: Landmark }) {
  return place.providers.map(({ name, url }, i) => url
    ? <a className="ml-1 underline" key={i} href={url} target="_blank" rel="noopener noreferrer">{name}</a>
    : <span key={i} className="ml-1">{name}</span>)
}

export function GooglePlaceSearch({ map, onChoose }: {
  map: google.maps.Map | null
  onChoose: (place: Landmark | null) => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Landmark[]>([])
  const [phase, setPhase] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const request = useRef(0)
  const pending = useRef(false)
  useEffect(() => () => { request.current++ }, [])
  function change(value: string) {
    request.current++
    pending.current = false
    setQuery(value)
    setResults([])
    setPhase('idle')
    onChoose(null)
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!map || pending.current || !query.trim()) return
    const id = ++request.current
    pending.current = true
    setPhase('busy')
    onChoose(null)
    // Import Places and submit only on a deliberate search, never on pan, focus or typing.
    const timeout = window.setTimeout(() => {
      if (request.current !== id) return
      request.current++
      pending.current = false
      setPhase('failed')
    }, 15000)
    try {
      const results = await findLandmarks(query, map.getCenter()?.toJSON() ?? island)
      if (request.current !== id) return
      setResults(results)
      setPhase('done')
    } catch {
      if (request.current === id) setPhase('failed')
    } finally {
      clearTimeout(timeout)
      if (request.current === id) pending.current = false
    }
  }
  return (
    <div className="relative z-20">
      <form onSubmit={submit} role="search" className="flex gap-2 bg-white p-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 focus-within:border-teal-600">
          <Search size={17} className="shrink-0 text-slate-500" />
          <input aria-label="Search Google Maps" placeholder="Shop, landmark or street" value={query}
            onChange={e => change(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') change('') }}
            autoComplete="off" maxLength={160} enterKeyHint="search" className="h-11 w-full min-w-0 bg-transparent text-base text-slate-900 outline-none" />
          {query && <button type="button" onClick={() => change('')} aria-label="Clear search" className="p-2"><X size={17} /></button>}
        </div>
        <button type="submit" disabled={!map || !query.trim() || phase === 'busy'} className="flex min-w-20 items-center justify-center rounded-xl bg-teal-800 px-3 text-sm font-semibold text-white disabled:bg-slate-500">
          {phase === 'busy' ? <Loader2 aria-label="Searching" className="animate-spin" size={18} /> : 'Search'}
        </button>
      </form>
      {(phase === 'done' || phase === 'failed') && (
        <div className="absolute inset-x-2 top-full max-h-[42dvh] divide-y divide-slate-100 overflow-y-auto rounded-b-xl bg-white text-sm shadow-xl">
          <div className="flex items-center justify-between px-3 py-1 text-xs text-slate-600">
            <span role="status">{phase === 'failed' ? 'Place search unavailable' : results.length ? 'Google Maps' : 'No places found'}</span>
            <button type="button" aria-label="Dismiss results" onClick={() => setPhase('idle')} className="p-2"><X size={16} /></button>
          </div>
          {phase === 'done' && results.length ? results.map(place => (
            <div key={place.id} className="px-3 py-2">
              <button type="button" className="block w-full text-left" onClick={() => {
                setQuery(place.name); setPhase('idle'); setResults([]); onChoose(place)
              }}>
                <span className="block font-semibold">{place.name}</span>
                <span className="text-xs text-slate-600">{place.address}</span>
              </button>
              <Attribution place={place} />
            </div>
          )) : <a className="flex items-center gap-2 p-3 text-teal-800" href={googleSearchUrl(query.trim() + ', Mauritius')} target="_blank" rel="noopener noreferrer">Try in Google Maps <ExternalLink size={15} /></a>}
        </div>
      )}
    </div>
  )
}
