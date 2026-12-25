import { expect, it } from 'vitest'
import { clientListRegions, selectedRegionOrder, type MapRegionOrders } from './map-region-order'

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
