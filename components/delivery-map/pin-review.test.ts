import { expect, it, vi } from 'vitest'
import type { DeliveryPin } from './delivery-map'
import { isLocalPin, previewPin, samePinTarget } from './pin-review'

const point = { lat: -20.227, lng: 57.466 }
const original: DeliveryPin = {
  id: 'one', itemIds: ['one', 'two', 'three'], riderId: 'rider',
  locality: 'Beau Bassin', customerName: 'Customer', contact1: 'test-contact', addressDetail: 'Side gate',
  products: null, qty: 3, amount: 0, status: 'assigned', source: 'gps', ...point,
}

function camera(center = point) {
  return { stop: vi.fn(), jumpTo: vi.fn(), getCenter: vi.fn(() => center) }
}

it('accepts the main island bounding box including all four corners', () => {
  expect(isLocalPin(point)).toBe(true)
  for (const lat of [-20.6, -19.9]) {
    for (const lng of [57.2, 57.9]) expect(isLocalPin({ lat, lng })).toBe(true)
  }
})

it('rejects out-of-range, swapped and non-finite coordinates before moving the map', () => {
  const map = camera()
  for (const bad of [
    { lat: point.lng, lng: point.lat }, { lat: 0, lng: 0 },
    ...[-20.600001, -19.899999, NaN, Infinity].map(lat => ({ ...point, lat })),
    ...[57.199999, 57.900001, NaN, -Infinity].map(lng => ({ ...point, lng })),
  ]) {
    expect(isLocalPin(bad)).toBe(false)
    expect(previewPin(map, bad)).toBe(false)
  }
  expect(map.stop).not.toHaveBeenCalled()
  expect(map.jumpTo).not.toHaveBeenCalled()
})

it('halts the current camera motion, jumps in longitude-first order and verifies the resulting centre', () => {
  const map = camera({ lat: point.lat + 0.0000004, lng: point.lng - 0.0000004 })
  expect(previewPin(map, point)).toBe(true)
  expect(map.stop).toHaveBeenCalledOnce()
  expect(map.jumpTo).toHaveBeenCalledExactlyOnceWith({ center: [point.lng, point.lat], zoom: 18 })
  expect(map.getCenter).toHaveBeenCalledOnce()
  expect(map.stop).toHaveBeenCalledBefore(map.jumpTo)
  expect(map.jumpTo).toHaveBeenCalledBefore(map.getCenter)
})

it('rejects an unavailable map, invalid camera results and a jump that missed either axis', () => {
  expect(previewPin(null, point)).toBe(false)
  for (const center of [
    { ...point, lat: point.lat - 0.0000011 },
    { ...point, lng: point.lng + 0.0000011 },
    { ...point, lat: NaN }, { ...point, lng: Infinity },
  ]) expect(previewPin(camera(center), point)).toBe(false)
})

it.each(['stop', 'jumpTo', 'getCenter'] as const)('fails safely if %s throws', method => {
  const map = camera()
  map[method].mockImplementationOnce(() => { throw new Error('Map disappeared') })
  expect(previewPin(map, point)).toBe(false)
})

it('accepts a reordered group without mutating the original or the refreshed list', () => {
  const next = { ...original, itemIds: ['three', 'one', 'two'] }
  expect(samePinTarget(original, next)).toBe(true)
  expect(original.itemIds).toEqual(['one', 'two', 'three'])
  expect(next.itemIds).toEqual(['three', 'one', 'two'])
})

it('rejects missing, added, replaced or duplicated lines that mask a lost item', () => {
  expect(samePinTarget(original, undefined)).toBe(false)
  for (const itemIds of [
    ['one', 'two'], ['one', 'two', 'three', 'four'], ['one', 'two', 'four'], ['one', 'two', 'two'],
  ]) {
    expect(samePinTarget(original, { ...original, itemIds })).toBe(false)
    expect(samePinTarget({ ...original, itemIds }, original)).toBe(false)
  }
})

it('rejects a changed delivery, rider, customer, address, status or intervening pin edit', () => {
  const changes: Partial<DeliveryPin>[] = [
    { id: 'two' }, { riderId: 'other' }, { riderId: null }, { locality: 'Port Louis' },
    { customerName: 'Other customer' }, { contact1: 'new-contact' }, { addressDetail: null },
    { addressDetail: 'Main gate' }, { status: 'picked_up' },
    { locationFlagged: true }, { pinRevision: 'another line changed' }, { pinRecheck: true }, { source: 'geocoded' },
    { lat: point.lat + 0.0001 }, { lng: point.lng - 0.0001 },
  ]
  for (const change of changes) {
    expect(samePinTarget(original, { ...original, ...change }), JSON.stringify(change)).toBe(false)
  }
})

it.each(['delivered', 'cancelled', 'cms'])('rejects a %s delivery even when unchanged', status => {
  const closed = { ...original, status }
  expect(samePinTarget(closed, { ...closed })).toBe(false)
})
