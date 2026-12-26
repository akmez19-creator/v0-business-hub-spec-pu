import { expect, it } from 'vitest'
import type { DeliveryPin, DeliveryRegionGroup } from '@/components/delivery-map/delivery-map'
import { googleDeliveryStops } from './google-delivery-stops'
import { getRegionCoords } from './mauritius-regions'

function pin(id: string, extras: Partial<DeliveryPin> = {}): DeliveryPin {
  return {
    id, itemIds: [id], customerName: id, contact1: 'private', locality: 'Curepipe',
    products: 'private', qty: 1, amount: 475, status: 'assigned',
    lat: -20.33, lng: 57.51, source: 'response', deliveryNotes: 'private',
    ...extras,
  }
}

function group(routable: DeliveryPin[], unreachable: DeliveryPin[] = [], region = 'Curepipe'): DeliveryRegionGroup {
  return { region, routable, unreachable, totalCount: routable.length + unreachable.length }
}

const row = (id: string) => ({ id, status: 'assigned', client_lat: -20.30, client_lng: 57.53, location_source: 'gps' })

it('matches the sheet across regions and grouped lines without mutating the existing map', () => {
  const groups = [
    group([pin('late', { itemIds: ['late', 'b', 'a'] })], [pin('first', { status: 'delivered' })]),
    group([pin('pl', { locality: 'Port Louis' })], [], 'Port Louis'),
  ]
  const before = structuredClone(groups)
  const stops = googleDeliveryStops(groups, ['late', 'b', 'a', 'pl', 'first'].map(row), {
    source: 'sheet', stops: ['port louis', 'curepipe'],
    clients: [{ id: 'pl', line: 1 }, { id: 'first', line: 2 }, { id: 'a', line: 3 }, { id: 'b', line: 4 }, { id: 'late' }],
  })
  expect(stops.map(stop => [stop.id, stop.lines])).toEqual([['pl', [1]], ['first', [2]], ['late', [3, 4]]])
  expect(groups).toEqual(before)
})

it('uses only scoped rows, including for order and pins, and keeps the stop payload minimal', () => {
  const groups = [group([
    pin('hidden'), pin('cms'), pin('cancelled'), pin('visible', { itemIds: ['hidden', 'visible'], riderName: 'Rider', addressDetail: 'Gate' }),
  ])]
  const stops = googleDeliveryStops(groups, [
    { ...row('cancelled'), status: 'cancelled' }, { ...row('cms'), status: 'cms' }, row('visible'),
  ], { source: 'sheet', stops: [], clients: [{ id: 'hidden', line: 1 }, { id: 'visible', line: 2 }] })
  expect(stops).toEqual([{
    id: 'visible', name: 'visible', rider: 'Rider', address: 'Gate', locality: 'Curepipe', status: 'assigned',
    point: { lat: -20.30, lng: 57.53 }, area: getRegionCoords('Curepipe'), lines: [2],
  }])
})

it('keeps the overview order and deduplicates repeated unassigned items', () => {
  const pins = [pin('b', { locality: null, itemIds: ['b', 'a'] }), pin('c', { locality: null })]
  const groups = [group(pins, [pin('a'), pin('b')], 'Unassigned')]
  const stops = googleDeliveryStops(groups, ['a', 'b', 'c'].map(row))
  expect(stops.map(stop => stop.id)).toEqual(['b', 'c'])
  expect(stops[0].area).toBeNull()
})

it('treats camera links, locality centres, invalid, flagged and approximate points as area only', () => {
  const groups = [group([
    pin('link', { deliveryNotes: 'https://www.google.com/maps/@-20.3,57.5,18z' }),
    pin('flagged', { locationFlagged: true }),
    pin('recheck', { pinRecheck: true }),
  ], [pin('approx', { source: 'geocoded' }), pin('invalid')])]
  const stops = googleDeliveryStops(groups, [
    { id: 'link', status: 'pending' }, row('flagged'), row('recheck'),
    { ...row('approx'), location_source: 'approximate' }, { ...row('invalid'), client_lat: NaN },
  ])
  expect(stops).toHaveLength(5)
  expect(stops.every(stop => stop.point === null && stop.area !== null)).toBe(true)
})

it('allows a grouped add-on without a pin but withholds conflicting or recheck coordinates', () => {
  const groups = [group([pin('a', { itemIds: ['a', 'b'] })])]
  expect(googleDeliveryStops(groups, [row('a'), { id: 'b', status: 'pending' }])[0].point).toEqual({ lat: -20.3, lng: 57.53 })
  expect(googleDeliveryStops(groups, [row('a'), { ...row('b'), client_lat: -20.4 }])[0].point).toBeNull()
  expect(googleDeliveryStops(groups, [row('a'), { ...row('b'), address_pin_recheck: true }])[0].point).toBeNull()
})

it('keeps orders omitted by legacy grouping unpinned and groups only the same rider and client', () => {
  const detail = { customer_name: 'Client', contact_1: 'private', rider_id: 'one', locality: null, delivery_notes: 'private' }
  const rows = [
    { ...row('a'), ...detail }, { ...row('b'), ...detail }, { ...row('c'), ...detail, rider_id: 'two' },
    { ...row('d'), ...detail, status: 'cms' },
  ]
  const stops = googleDeliveryStops([], rows, {
    source: 'sheet', stops: [], clients: [{ id: 'c', line: 1 }, { id: 'b', line: 2 }, { id: 'a', line: 3 }],
  })
  expect(stops.map(stop => [stop.id, stop.lines, stop.point, stop.area])).toEqual([['c', [1], null, null], ['a', [2, 3], null, null]])
  expect(JSON.stringify(stops)).not.toContain('private')
})
