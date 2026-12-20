import { describe, expect, it } from 'vitest'
import { crossCheckLocality, writtenInFull } from './locality-crosscheck'
import { ambiguousLocalityIn, localityConflict, localityEvidence, matchLocality } from './locality-match'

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
  it('checks competing Bassin destinations before district and shared-word shortcuts', () => {
    const nearby = ['Bassin', 'Beau Bassin', 'Grand Bassin'].map(name => ({ name, district: 'Same district' }))
    for (const [said, chosen, expected] of [
      ['Chateaux neuf bbassin', 'Bassin', 'Beau Bassin'],
      ['B. Bassin', 'Bassin', 'Beau Bassin'],
      ['Grand Bassin', 'Bassin', 'Grand Bassin'],
      ['Bassin', 'Beau Bassin', 'Bassin'],
    ]) {
      expect(writtenInFull([said], chosen)).toBe(false)
      expect(crossCheckLocality({ chosen, rows: nearby, customerTexts: [said] })).toMatchObject({ blocking: true, suggestion: expected })
      expect(crossCheckLocality({ chosen: expected, rows: nearby, customerTexts: [said] })).toBeNull()
    }
    expect(crossCheckLocality({ chosen: 'Bassin', rows: nearby, customerTexts: ['Bassin', 'Actually BBassin', 'ok'] }))
      .toMatchObject({ blocking: true, suggestion: 'Beau Bassin' })
  })

  it('does not turn a street, product or more precise suburb into conflicting evidence', () => {
    for (const text of ['Chemin de Beau Bassin', 'Route Bois Chéri Moka', 'Bassin Road, Quatre Bornes', 'bbassin lane', 'BB cream', 'clubBassin']) {
      expect(localityEvidence(text), text).toBeNull()
      expect(localityConflict(text, 'Bassin'), text).toBe(false)
    }
    expect(writtenInFull(['Route de Beau Bassin'], 'Bassin')).toBe(false)
    expect(localityConflict('Chebel bbassin', 'Chebel')).toBe(false)
    expect(localityConflict('Saint Martin Beau Bassin', 'Saint Martin Beau Bassin')).toBe(false)
  })

  it('requires a branch for Bois Cheri even when a catalogue is partial', () => {
    const options = ['Bois Cheri Moka', 'Bois Cheri South']
    for (const chosen of options) {
      expect(matchLocality('Bois Chéri', [chosen], name => name)).toBeNull()
      expect(ambiguousLocalityIn('Bois Chéri', options, name => name)).toEqual({ name: 'Bois Cheri', options })
      expect(localityConflict('bois cheri', chosen)).toBe(true)
      expect(localityConflict(chosen, chosen)).toBe(false)
    }
    expect(localityConflict('Bois Chéri sud', 'Bois Cheri Moka')).toBe(true)
    expect(localityConflict('Bois Chéri sud', 'Bois Cheri South')).toBe(false)
    expect(localityEvidence('Bois Chéri\nContact 50000000\nMoka')?.locality).toBe('Bois Cheri Moka')
    expect(localityEvidence('sud')).toBeNull()
  })

  it('does not treat the first word of Pointe aux Piments as Pointe aux Sables', () => {
    const nearby = ['Pointe Aux Piments', 'Pointe Aux Sables'].map(name => ({ name, district: null }))
    expect(writtenInFull(['Pointe aux piment'], 'Pointe Aux Sables')).toBe(false)
    expect(crossCheckLocality({ chosen: 'Pointe Aux Sables', rows: nearby, customerTexts: ['At Pointe aux Pimeny'] }))
      .toMatchObject({ blocking: true, suggestion: 'Pointe Aux Piments' })
  })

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
