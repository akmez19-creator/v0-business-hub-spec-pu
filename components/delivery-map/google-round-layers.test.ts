import { expect, it, vi } from 'vitest'
import type { GoogleDeliveryStop } from '@/lib/google-delivery-stops'
import type { Landmark } from './google-maps-client'
import { attachPins, attachTraffic } from './google-round-layers'

const circle = 0 as google.maps.SymbolPath
const base: GoogleDeliveryStop = {
  id: 'area', name: 'Private name', address: 'Private entrance', rider: 'Rider',
  locality: 'Curepipe', status: 'assigned', lines: [1], point: null, area: { lat: -20.31, lng: 57.52 },
}
const stops = [
  base,
  { ...base, id: 'saved', lines: [7, 8], point: { lat: -20.32, lng: 57.53 } },
  { ...base, id: 'late', lines: [], point: { lat: -20.33, lng: 57.54 } },
]
const place: Landmark = {
  id: 'shop', name: 'Shop', address: 'Street', providers: [], point: { lat: -20.34, lng: 57.55 },
}

function feature(id: number | string) {
  return { getId: () => id } as google.maps.Data.Feature
}

function setup() {
  const removeListener = vi.fn()
  const data = {
    add: vi.fn(({ id }: { id: number | string }) => feature(id)),
    addListener: vi.fn((_event: string, _handler: (event: google.maps.Data.MouseEvent) => void) => ({ remove: removeListener })),
    setStyle: vi.fn((_style: google.maps.Data.StylingFunction) => {}),
    remove: vi.fn(),
  }
  const map = { data } as unknown as google.maps.Map
  const choose = vi.fn()
  const fail = vi.fn()
  const mount = (visible = true) => attachPins(map, circle, stops, 1, place, visible, true, choose, fail)
  return { data, removeListener, choose, fail, mount }
}

function broken(): never { throw new Error('SDK unavailable') }

it('plots only saved coordinates and the landmark without sending private details or losing stop indices', () => {
  const { data, removeListener, choose, fail, mount } = setup()
  const cleanup = mount()
  expect(data.add.mock.calls).toEqual([
    [{ id: 1, geometry: stops[1].point }],
    [{ id: 2, geometry: stops[2].point }],
    [{ id: 'landmark', geometry: place.point }],
  ])
  const style = data.setStyle.mock.calls[0][0]
  expect(style(feature(1))).toMatchObject({ label: { text: '7' }, icon: { path: circle } })
  expect(style(feature(2))).toMatchObject({ label: { text: '+' } })
  expect(style(feature('landmark'))).toMatchObject({ clickable: false })
  const [event, click] = data.addListener.mock.calls[0]
  expect(event).toBe('click')
  for (const id of [0, 1, 'landmark', -1, 2, 3]) click({ feature: feature(id) } as google.maps.Data.MouseEvent)
  expect(choose.mock.calls).toEqual([[1], [2]])
  cleanup()
  click({ feature: feature(1) } as google.maps.Data.MouseEvent)
  expect(choose).toHaveBeenCalledTimes(2)
  expect(style(feature(1))).toEqual({ visible: false })
  expect(removeListener).toHaveBeenCalledOnce()
  expect(data.remove).toHaveBeenCalledTimes(3)
  for (const { value } of data.add.mock.results) expect(data.remove).toHaveBeenCalledWith(value)
  expect(fail).not.toHaveBeenCalled()
})

it('hiding delivery pins still shows the selected shop', () => {
  const { data, mount } = setup()
  const cleanup = mount(false)
  expect(data.add.mock.calls).toEqual([[{ id: 'landmark', geometry: place.point }]])
  cleanup()
})

it('handles a missing Data layer without crashing the view', () => {
  const fail = vi.fn()
  const cleanup = attachPins({} as google.maps.Map, circle, stops, 1, null, true, false, vi.fn(), fail)
  expect(fail).toHaveBeenCalledOnce()
  expect(cleanup).not.toThrow()
})

it('removes already added pins when a later add fails', () => {
  const { data, mount, fail } = setup()
  const first = feature(1)
  data.add.mockReturnValueOnce(first).mockImplementationOnce(broken)
  const cleanup = mount()
  expect(fail).toHaveBeenCalledOnce()
  expect(data.remove).toHaveBeenCalledWith(first)
  expect(cleanup).not.toThrow()
})

it('contains a style setup failure and releases any features already attached', () => {
  const { data, mount, fail } = setup()
  data.setStyle.mockImplementationOnce(broken)
  const cleanup = mount()
  expect(fail).toHaveBeenCalledOnce()
  for (const { value } of data.add.mock.results) expect(data.remove).toHaveBeenCalledWith(value)
  expect(cleanup).not.toThrow()
})

it('contains an SDK failure while styling an individual feature after setup', () => {
  const { data, mount, fail } = setup()
  const cleanup = mount()
  const style = data.setStyle.mock.calls[0][0]
  expect(style({ getId: broken } as unknown as google.maps.Data.Feature)).toEqual({ visible: false })
  expect(fail).toHaveBeenCalledOnce()
  expect(cleanup).not.toThrow()
})

it('continues to clean up pins even when listener and feature removal throw', () => {
  const { data, mount, removeListener } = setup()
  const cleanup = mount()
  removeListener.mockImplementationOnce(broken)
  data.remove.mockImplementationOnce(broken)
  expect(cleanup).not.toThrow()
  expect(data.remove).toHaveBeenCalledTimes(3)
})

function traffic(setMap: (map: google.maps.Map | null) => void) {
  return class { setMap = setMap } as unknown as typeof google.maps.TrafficLayer
}

it('attaches traffic to the map and detaches it on cleanup', () => {
  const map = {} as google.maps.Map
  const setMap = vi.fn()
  const fail = vi.fn()
  const cleanup = attachTraffic(map, traffic(setMap), fail)
  expect(setMap.mock.calls).toEqual([[map]])
  cleanup()
  expect(setMap.mock.calls).toEqual([[map], [null]])
  expect(fail).not.toHaveBeenCalled()
})

it('reports construction or attachment failures and returns a safe cleanup', () => {
  const unavailable = class { constructor() { broken() } } as unknown as typeof google.maps.TrafficLayer
  for (const Layer of [unavailable, traffic(broken)]) {
    const fail = vi.fn()
    const cleanup = attachTraffic({} as google.maps.Map, Layer, fail)
    expect(fail).toHaveBeenCalledOnce()
    expect(cleanup).not.toThrow()
  }
})

it('does not throw when detaching traffic from an already destroyed map', () => {
  const setMap = vi.fn((map: google.maps.Map | null) => { if (!map) broken() })
  const cleanup = attachTraffic({} as google.maps.Map, traffic(setMap), vi.fn())
  expect(cleanup).not.toThrow()
  expect(setMap).toHaveBeenLastCalledWith(null)
})
