import { describe, expect, it } from 'vitest'
import { crossCheckLocality } from './locality-crosscheck'

const rows = [
  { name: 'Mahebourg', district: 'Grand Port' },
  { name: 'Mare La Chaux', district: 'Flacq' },
  { name: 'Quatre Bornes', district: 'Plaines Wilhems' },
  { name: 'Bassin', district: 'Riviere Noire' },
  { name: 'Curepipe', district: 'Plaines Wilhems' },
  { name: 'St Joseph', district: 'Pamplemousses' },
  { name: 'Vacoas', district: 'Plaines Wilhems' },
  { name: 'Solferino No. 2', district: 'Plaines Wilhems' },
  { name: 'GRSE', district: 'Flacq' },
  { name: 'Grande Riviere Noire', district: 'Riviere Noire' },
  { name: 'Ebene', district: 'Plaines Wilhems' },
  { name: 'Tyack', district: 'Savanne' },
]

describe('crossCheckLocality', () => {
  it('Cedric 3 Dec: "Cite la chaux Mahébourg" booked on Mare La Chaux is stopped, Mahebourg offered', () => {
    const c = crossCheckLocality({
      chosen: 'Mare La Chaux', rows,
      customerTexts: ['Hello! Can I get more info on this?', 'Cedric Maninte 59787050 cité la chaux Mahébourg'],
      aiRegion: 'Mahebourg',
      lastDelivered: { locality: 'Mahebourg', when: '2026-11-10' },
    })
    expect(c).toMatchObject({ blocking: true, suggestion: 'Mahebourg', chosenDistrict: 'Flacq' })
    expect(c!.conflicts.map((x) => x.source)).toEqual(['customer', 'ai', 'history'])
  })

  it('Bassin Road in Quatre-Bornes is not the Bassin locality', () => {
    const c = crossCheckLocality({ chosen: 'Bassin', rows, customerTexts: ['Avenue Appadoo Bassin Road Quatre-Bornes'], aiRegion: 'Quatre Bornes' })
    expect(c).toMatchObject({ blocking: true, suggestion: 'Quatre Bornes' })
  })

  it('the customer wrote the chosen place in full: no question (College St Joseph / Curepipe)', () => {
    expect(crossCheckLocality({ chosen: 'Curepipe', rows, customerTexts: ['I will take one thks', 'College St Joseph', 'Curepipe'], aiRegion: 'St Joseph' })).toBeNull()
  })

  it('a typo of the chosen place is not "another place" (Pointe aux piment / Pimeny / canonniers)', () => {
    const r = [...rows, { name: 'Pointe Aux Piments', district: 'Pamplemousses' }, { name: 'Pointe Aux Sables', district: 'Riviere Noire' }, { name: 'Pointe Aux Cannoniers', district: 'Riviere Du Rempart' }]
    for (const said of ['at Pointe aux piment', 'May i have one please.! I am at Pointe aux Pimeny', 'It will be at pointe o piments']) {
      expect(crossCheckLocality({ chosen: 'Pointe Aux Piments', rows: r, customerTexts: [said] })).toBeNull()
    }
    expect(crossCheckLocality({ chosen: 'Pointe Aux Cannoniers', rows: r, customerTexts: ['Pointe aux canonniers'] })).toBeNull()
  })

  it('initials count as writing it: "At G.R.S.E"', () => {
    expect(crossCheckLocality({ chosen: 'GRSE', rows, customerTexts: ['At G.R.S.E'], aiRegion: 'Grande Riviere Noire' })).toBeNull()
  })

  it('a refinement inside the same district is never questioned (Vacoas -> Solferino 2)', () => {
    expect(crossCheckLocality({ chosen: 'Solferino No. 2', rows, customerTexts: ['Please deliver at solferino 2 vacoas'], aiRegion: 'Vacoas' })).toBeNull()
    expect(crossCheckLocality({ chosen: 'Curepipe', rows, customerTexts: ['ok'], aiRegion: 'Vacoas', lastDelivered: { locality: 'Quatre Bornes' } })).toBeNull()
  })

  it('the AI alone disagreeing only informs: the agent beat it on every such case in Nov', () => {
    const c = crossCheckLocality({ chosen: 'GRSE', rows, customerTexts: ['ok thanks'], aiRegion: 'Grande Riviere Noire' })
    expect(c).toMatchObject({ blocking: false, suggestion: 'Grande Riviere Noire' })
  })

  it('a different place than last time only informs: people move', () => {
    const c = crossCheckLocality({ chosen: 'Ebene', rows, customerTexts: ['yes please'], lastDelivered: { locality: 'Tyack', when: '2026-11-20' } })
    expect(c).toMatchObject({ blocking: false, suggestion: 'Tyack' })
  })

  it('nothing to compare: no question', () => {
    expect(crossCheckLocality({ chosen: '', rows, customerTexts: [] })).toBeNull()
    expect(crossCheckLocality({ chosen: 'Somewhere New', rows, customerTexts: ['Mahebourg'] })).toBeNull()
  })
})
