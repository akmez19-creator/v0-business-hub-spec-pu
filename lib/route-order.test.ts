import { describe, expect, it } from 'vitest'
import { mergeStops, sameStopSet, standardStops } from './route-order'

 describe('Manual rider route order', () => {
  it('keeps the standard numeric stop order without repeating a region', () => {
    expect(standardStops([
      { locality: 'Fond du Sac', rte: '46' },
      { locality: 'Triolet', rte: '44.6' },
      { locality: 'Le Hochet', rte: '5' },
      { locality: ' triolet ', rte: '44.6' },
    ])).toEqual(['le hochet', 'triolet', 'fond du sac'])
  })

  it('retains a saved manual order and inserts late stops next to their standard neighbor', () => {
    expect(mergeStops(['pailles', 'port louis', 'no longer assigned'], ['port louis', 'les salines', 'pailles']))
      .toEqual(['pailles', 'port louis', 'les salines'])
  })

  it('only accepts a complete permutation of the rider’s current regions', () => {
    const expected = ['pailles', 'port louis']
    expect(sameStopSet(expected, ['port louis', 'pailles'])).toBe(true)
    expect(sameStopSet(expected, ['pailles', 'pailles'])).toBe(false)
    expect(sameStopSet(expected, ['pailles', 'not assigned'])).toBe(false)
    expect(sameStopSet(expected, ['pailles'])).toBe(false)
  })
})
