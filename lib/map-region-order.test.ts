import { expect, it } from 'vitest'
import { clientListRegions, clientPositions, orderedClients, selectedRegionOrder, type MapRegionOrders } from './map-region-order'

const orders: MapRegionOrders = {
  first: { source: 'sheet', stops: ['pailles', 'les salines', 'port louis'] },
  second: { source: 'route', stops: ['port louis', 'pailles'] },
}
const groups = [
  { region: 'Port Louis', totalCount: 10, routable: ['gps-1', 'gps-2'], unreachable: ['manual-1'] },
  { region: 'Unassigned', totalCount: 8, routable: [], unreachable: ['manual-2'] },
  { region: ' LES SALINES ', totalCount: 3, routable: ['gps-3'], unreachable: [] },
  { region: 'Pailles', totalCount: 1, routable: [], unreachable: ['manual-3'] },
]

it('displays a smaller area first when it appears first on paper without moving navigation pins or changing client groups', () => {
  const original = structuredClone(groups)
  const drawer = clientListRegions(groups, selectedRegionOrder(orders, 'first'))
  expect(drawer.map(g => g.region)).toEqual(['Pailles', ' LES SALINES ', 'Port Louis', 'Unassigned'])
  expect(drawer.filter(g => g.region.toLowerCase().includes('p')).map(g => g.region)).toEqual(['Pailles','Port Louis'])
  expect(drawer[2]).toBe(groups[0])
  expect(groups).toEqual(original)
  expect(clientListRegions(groups, selectedRegionOrder(orders, 'second'))[0].region).toBe('Port Louis')
})

it('uses the one active rider’s sheet even under All and keeps multi-rider, unassigned and unrelated screens unchanged', () => {
  expect(selectedRegionOrder({ first: orders.first }, 'all')).toBe(orders.first)
  for (const choice of ['all', 'unassigned', 'missing']) {
    expect(clientListRegions(groups, selectedRegionOrder(orders, choice))).toBe(groups)
  }
  expect(selectedRegionOrder(undefined, 'all')).toBeUndefined()
  expect(selectedRegionOrder({}, 'all')).toBeUndefined()
})

it('interleaves GPS, location needed and completed clients by printed line, retaining grouped and late items once', () => {
  const byRider = { first: { ...orders.first, clients: [
    { id:'manual', line:4 }, { id:'complete', line:5 }, { id:'gps', line:7 }, { id:'second', line:8 }, { id:'late' }, { id:'new' },
  ] } }
  const positions = clientPositions(selectedRegionOrder(byRider, 'all'))!
  const pins = [
    {id:'late', itemIds:['late','second','gps'], status:'assigned', gps:true},
    {id:'complete', itemIds:['complete'], status:'delivered', gps:true},
    {id:'new', itemIds:['new'], status:'assigned', gps:false},
    {id:'manual', itemIds:['manual'], status:'assigned', gps:false},
  ]
  const original = structuredClone(pins)
  const rows = orderedClients(pins, positions)
  expect(rows.map(({pin,lines}) => [pin.id,lines])).toEqual([['manual',[4]],['complete',[5]],['late',[7,8]],['new',[]]])
  expect(rows[2].pin).toBe(pins[0])
  expect(pins).toEqual(original)
  expect(orderedClients(pins.filter(pin=>pin.gps), positions).map(row=>row.lines)).toEqual([[5],[7,8]])
  expect(clientPositions(selectedRegionOrder({...orders,...byRider},'all'))).toBeUndefined()
})
