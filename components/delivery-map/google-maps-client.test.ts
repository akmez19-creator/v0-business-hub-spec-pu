import { afterEach, expect, it, vi } from 'vitest'
import { findLandmarks, googleDirectionsUrl, googleSearchUrl, island, loadGoogleMaps, watchMapAuthFailure } from './google-maps-client'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('only searches on a supplied query, retains same-name branches and requests no customer details', async () => {
  const branch = (id: string) => ({
    id, displayName: 'Local pharmacy', formattedAddress: 'Branch ' + id, location: { toJSON: () => island },
    attributions: [{ provider: 'Provider', providerURI: 'https://example.com/' }],
  })
  const searchByText = vi.fn().mockResolvedValue({ places: [branch('a'), branch('b'), { id: 'missing' }] })
  const importLibrary = vi.fn().mockResolvedValue({ Place: { searchByText } })
  vi.stubGlobal('google', { maps: { importLibrary } })
  expect(await findLandmarks(' ', island)).toEqual([])
  expect(importLibrary).not.toHaveBeenCalled()
  const result = await findLandmarks('  Local pharmacy ', island)
  expect(importLibrary).toHaveBeenCalledWith('places')
  expect(searchByText).toHaveBeenCalledTimes(1)
  expect(searchByText).toHaveBeenCalledWith({
    textQuery: 'Local pharmacy', region: 'mu', locationBias: { center: island, radius: 5000 },
    fields: ['id', 'location', 'displayName', 'formattedAddress'], maxResultCount: 10,
  })
  expect(result.map(p => p.id)).toEqual(['a', 'b'])
  expect(result[0].providers).toEqual([{ name: 'Provider', url: 'https://example.com/' }])
})

it('uses explicit Google Maps URLs with only the selected place or coordinates', () => {
  const place = new URL(googleSearchUrl('A & B', 'one+two'))
  expect(Object.fromEntries(place.searchParams)).toEqual({ api: '1', query: 'A & B', query_place_id: 'one+two' })
  expect(Object.fromEntries(new URL(googleDirectionsUrl(island)).searchParams)).toEqual({
    api: '1', destination: '-20.26,57.57', travelmode: 'driving',
  })
})

it('does not issue a script request without a key and cleans up auth failure handling', async () => {
  const previous = vi.fn()
  const scope = { gm_authFailure: previous }
  vi.stubGlobal('window', scope)
  vi.stubEnv('NEXT_PUBLIC_GOOGLE_MAPS_API_KEY', '')
  await expect(loadGoogleMaps()).rejects.toThrow('Missing browser key')
  const fail = vi.fn()
  const cleanup = watchMapAuthFailure(fail)
  scope.gm_authFailure()
  expect(fail).toHaveBeenCalledOnce()
  expect(previous).toHaveBeenCalledOnce()
  cleanup()
  expect(scope.gm_authFailure).toBe(previous)
})
