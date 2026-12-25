import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { findPinAddresses, PinAddressSearch, searchOrigin } from './pin-address-search'

const pin = { lat: -20.22, lng: 57.47, customerName: 'Test rider stop', locality: 'Beau Bassin' }
const map = {
  getCenter: () => ({ lat: -20.19, lng: 57.45 }),
  getLayer: () => undefined,
  queryRenderedFeatures: vi.fn(() => []),
}
const search = (signal = new AbortController().signal) => findPinAddresses('Rose Hill', pin, pin.locality, map, 'mock', signal)

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it('puts a labelled search below the rider picker on pin placement without saving a location', () => {
  const select = vi.fn()
  const html = renderToStaticMarkup(createElement(PinAddressSearch, { pin, mapRef: { current: map }, token: 'mock', onSelect: select }))
  expect(html).toContain('aria-label="Search for a street or landmark"')
  expect(html).toContain('top:calc(4rem + env(safe-area-inset-top')
  expect(html).toContain('text-[16px]')
  expect(html).toContain(pin.locality)
  expect(select).not.toHaveBeenCalled()
})

it('uses the regional centre first, then the existing pin, then the map centre', () => {
  const area = { lat: -20.2, lng: 57.46 }
  expect(searchOrigin(area, pin, map)).toEqual(area)
  expect(searchOrigin(undefined, pin, map)).toEqual(pin)
  expect(searchOrigin(undefined, { lat: 0, lng: 0 }, map)).toEqual(map.getCenter())
})

it('preserves nearby addresses when tile search fails and optional map layers are absent', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error('tile unavailable')).mockResolvedValueOnce(Response.json({ features: [
    { text: 'Rose Hill', place_name: 'Rose Hill, A', center: [57.47, -20.24] },
    { text: 'Rose Hill', place_name: 'Rose Hill, B', center: [57.47, -20.21] },
    { text: 'Too far', center: [57.47, -20.4] },
  ] }))
  vi.stubGlobal('fetch', fetch)
  const result = await search()
  expect(fetch.mock.calls[1][0]).toContain('Rose%20Hill')
  expect(result.map(r => r.label)).toEqual(['Rose Hill, B', 'Rose Hill, A'])
  expect(map.queryRenderedFeatures).not.toHaveBeenCalled()
})

it('ignores results that arrive after a search was cleared or the customer changed', async () => {
  const abort = new AbortController()
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ features: [{ text: 'Rose Hill', center: [57.47, -20.22] }] }))
  vi.stubGlobal('fetch', fetch)
  const pending = search(abort.signal)
  abort.abort()
  expect(await pending).toEqual([])
  expect(fetch).toHaveBeenCalledTimes(2)
  for (const call of fetch.mock.calls) {
    expect(call[1].signal?.aborted).toBe(true)
  }
})

it('keeps nearby landmarks when the street lookup is slow', async () => {
  vi.useFakeTimers()
  try {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ features: [
        { properties: { name: 'Rose Hill Market' }, geometry: { coordinates: [57.47, -20.21] } },
      ] }))
      .mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('timeout')))
      }))
    vi.stubGlobal('fetch', fetch)
    const pending = search()
    await vi.advanceTimersByTimeAsync(7100)
    expect((await pending).map(item => item.name)).toEqual(['Rose Hill Market'])
  } finally {
    vi.useRealTimers()
  }
})

it('distinguishes a provider failure from a genuine empty result', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: [] })))
  expect(await search()).toEqual([])
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
  await expect(search()).rejects.toThrow('unavailable')
})
