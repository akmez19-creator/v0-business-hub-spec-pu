import { expect, test } from 'vitest'
import { routeBrief, checkedSequence } from './openai-route'

test('only public points, counts, slot times and numeric IDs go into the prompt', () => {
  const rows = [{ locality: 'Pailles', customer_name: 'Private' }, { locality: 'PAILLES' }, { locality: 'private address' }]
  const brief = routeBrief(['pailles','private address'], rows, new Map([['pailles','09:00:00']]))
  expect(brief.regions[0]).toMatchObject({ id: 0, name: 'Pailles', orders: 2, windowStart: '09:00' })
  expect(JSON.stringify(brief).toLowerCase()).not.toContain('private')
})
test('only complete permutations can become drafts', () => {
  const stops = ['pailles','cassis','port louis']
  expect(checkedSequence(stops,[1,0,2])).toEqual(['cassis','pailles','port louis'])
  for (const ids of [[1,1,2],[0,1],[0,1,3],[0,1,1.5],[]]) expect(() => checkedSequence(stops,ids)).toThrow()
})
