import { describe, expect, it } from 'vitest'
import { intakeFacts } from './intake'

const applicant = (text: string) => ({ role: 'applicant' as const, text })
const team = (text: string) => ({ role: 'team' as const, text })
const opening = team('Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?')
const next = team('Do you have a valid driving licence? Are you looking for full-time or part-time work?')
const noFacts = { vehicle: null, home: null, licence: null, availability: null }
const facts = (...answers: string[]) => intakeFacts([opening, ...answers.map(applicant)])

describe('rider application intake', () => {
  it('connects a short answer to the only yes/no question when the other answer is present', () => {
    expect(intakeFacts([opening, applicant('Yes in port louis'), next, applicant('Yes full time')]))
      .toEqual({ vehicle: 'own', home: 'Port Louis', licence: 'valid', availability: 'full' })
    expect(facts('quatre borne')).toEqual({ ...noFacts, home: 'Quatre Bornes' })
    expect(intakeFacts([team('Which town or village do you live in? Do you have a valid driving licence?'),
      applicant('Goodlands'), applicant('Yes since 2017')])).toEqual({ ...noFacts, home: 'Goodlands', licence: 'valid' })
  })
  it('combines explicit Kreol and French statements without taking content from the team', () => {
    expect(facts('Wiii mo ena mo loto mo rest vacoas', 'Wiii mo ena permi valid part time'))
      .toEqual({ vehicle: 'own', home: 'Vacoas', licence: 'valid', availability: 'part' })
    expect(facts('Mo ena mo prop moto')).toEqual({ ...noFacts, vehicle: 'own' })
    expect(facts('Oui, j’ai ma propre voiture. J’habite à Vacoas.', 'J’ai un permis valide. Temps plein.'))
      .toEqual({ vehicle: 'own', home: 'Vacoas', licence: 'valid', availability: 'full' })
  })
  it('separates two vehicles, home and work and accepts a licence spelling correction', () => {
    expect(intakeFacts([opening, applicant('Yes i have both a car and a scooter. I live at Le Hochet Terre rouge and i work in plaine verte'),
      next, applicant('Yes i have a valid deiving license for automatic . I am looking for part time')]))
      .toEqual({ vehicle: 'own', home: 'Le Hochet', licence: 'valid', availability: 'part' })
  })
  it.each([
    ['Bon accueil, flacq', { home: 'Bon Accueil' }],
    ['Trou deau douce flacq', { home: "Trou D'Eau Douce" }],
    ['Trou d’Eau Douce, Flacq', { home: "Trou D'Eau Douce" }],
    ['Souillac, south.', { home: 'Souillac' }],
    ["Yes i do I'm from l'escalier", { vehicle: 'own', home: "L'Escalier" }],
    ['Yes. Private car', { vehicle: 'own' }],
    ['Yes own car, vacoas', { vehicle: 'own', home: 'Vacoas' }],
    ['No vehicle. Chemin Grenier.', { vehicle: 'none', home: 'Chemin Grenier' }],
    ['Yes i have my own motocycle', { vehicle: 'own' }],
    ['Port louis.. Yes.', { vehicle: 'own', home: 'Port Louis' }],
    ['Yes own private car Lives at st julien dhotman', { vehicle: 'own', home: "Saint Julien d'Hotman" }],
    ['yes ihave a valid license.. im from chemin grenier', { licence: 'valid', home: 'Chemin Grenier' }],
    ['Have my own car', { vehicle: 'own' }],
    ['Got a car', { vehicle: 'own' }],
    ['Yes do have a valid driving license Full time', { licence: 'valid', availability: 'full' }],
    ['Am looking for partime', { availability: 'part' }],
    ['I live in lallmatie', { home: 'Lalmatie' }],
    ['am interested i have license of car and bus,live at Plaine Magnien', { licence: 'valid', home: 'Plaine Magnien' }],
    ['Port Louis Yes I have a driving license', { home: 'Port Louis', licence: 'valid' }],
    ['If I got a car could I apply', {}],
    ['I have a driving licence number 123456', {}],
    ['Got a car?', {}],
    ['I do not have my own car', { vehicle: 'none' }],
  ] as const)('extracts only stated answers from %s', (text, expected) => {
    expect(facts(text)).toEqual({ ...noFacts, ...expected })
  })
  it('limits short paired answers to the matching prompt and rejects uncertain places', () => {
    for (const text of ['Port Louis yes', 'Yes. Private car', 'Yes own car, Vacoas']) {
      expect(intakeFacts([next, applicant(text)])).toEqual(noFacts)
      expect(intakeFacts([team('Can you attend?'), applicant(text)])).toEqual(noFacts)
    }
    for (const text of ['Port Louis or Vacoas yes', 'Bon Accueil, south', 'Yes private car insurance', 'Yes own car rental', 'Curepipe flacq', 'South'])
      expect(facts(text)).toEqual(noFacts)
  })
  it('accepts validity only in answer to a driving licence question', () => {
    expect(intakeFacts([next, applicant('Yes, it is valid'), applicant('Part time')]))
      .toEqual({ ...noFacts, licence: 'valid', availability: 'part' })
    expect(intakeFacts([team('Do you have a valid driving licence?'), applicant('Yes, it’s valid.')]).licence).toBe('valid')
    expect(facts('Yes, it is valid')).toEqual(noFacts)
    expect(intakeFacts([next, applicant('Yes, it is valid?')])).toEqual(noFacts)
    expect(intakeFacts([next, applicant('Yes, it is valid but expires soon')])).toEqual(noFacts)
  })
  it.each([
    'Hi Are you looking for drivers? I’ve my own vehicle',
    'Are you hiring? I have a car.',
    'Yes i have an ak 12 march',
    'I have a Nissan March AK12',
  ])('recognises an explicit vehicle statement in %s', text => {
    expect(facts(text)).toEqual({ ...noFacts, vehicle: 'own' })
  })
  it.each(['Yes I have a car and a valid driving licence', 'I got car license and my own vehicle'])(
    'keeps separate licence and vehicle evidence in %s', text => {
      expect(facts(text)).toEqual({ ...noFacts, vehicle: 'own', licence: 'valid' })
    })
  it.each(['I have a valid licence', 'I have a licence for a car', 'I got car license', 'Yes I have a driving licence fill time'])(
    'does not infer a vehicle or availability from %s', text => {
      expect(facts(text)).toEqual({ ...noFacts, licence: 'valid' })
    })
  it('keeps work preference separate from residence', () => {
    expect(facts('I have a car and I want to work in Curepipe')).toEqual({ ...noFacts, vehicle: 'own' })
    expect(facts('I live in Beau Bassin but work in Port Louis').home).toBe('Beau Bassin')
    expect(intakeFacts([team('Which area would you like to work in?'), applicant('Goodlands')])).toEqual(noFacts)
    expect(facts('I live in Curepipe or Vacoas').home).toBeNull()
  })
  it.each([
    'Do you live in Grand Port, or are you asking about working there? If you live there, which town or village are you from?',
    'Vous habitez à Grand Port ou vous souhaitez y travailler ? Si vous y habitez, dans quelle ville ou quel village ?',
    'Ou res dan Grand Port ouswa ou pe demann pou travay laba? Si ou res laba, dan ki landrwa exakteman?',
  ])('accepts the village after a home vs work clarification: %s', prompt => {
    expect(intakeFacts([opening, applicant('Yes'), applicant('Grand Port'), team(prompt), applicant('Mahébourg')]))
      .toEqual({ ...noFacts, home: 'Mahebourg' })
  })
  it.each(['Yes', 'Yes since 2017', 'Yes in Port Louis?', 'Grand Port', 'I am 26', '23', '2017', '57888888',
    'What if I have a car?', 'Do I need a valid driving licence?', 'Full or part time?', 'Full time or part time',
    'I am not looking for full time', 'I might buy a car', 'I want to work in Curepipe'])(
    'does not guess missing details from %s', text => expect(facts(text)).toEqual(noFacts))
  it('requires the right preceding question and keeps booking consent out of intake', () => {
    expect(intakeFacts([team('I have a car in Curepipe. Can you attend? Reply YES to confirm.'), applicant('Yes')])).toEqual(noFacts)
    expect(intakeFacts([team('Do you have a valid driving licence?'), applicant('Yes')]).licence).toBe('valid')
    expect(intakeFacts([next, applicant('Yes')])).toEqual(noFacts)
    expect(intakeFacts([team('Do you have a valid driving licence?'), applicant('25'), applicant('Yes')])).toEqual(noFacts)
    expect(intakeFacts([team('Do you have a valid driving licence?'), applicant('Yes since 2099')])).toEqual(noFacts)
  })
  it('records negatives, invalidates conflicts and recognises explicit corrections', () => {
    expect(facts('I don’t own a car', 'I have a licence but it expired')).toEqual({ ...noFacts, vehicle: 'none', licence: 'invalid' })
    expect(facts('Mo pena loto', 'Mo pena permi')).toEqual({ ...noFacts, vehicle: 'none', licence: 'invalid' })
    expect(facts('I have no vehicle', 'I now own a car').vehicle).toBe('own')
    expect(facts('I live in Goodlands', 'Actually I live in Curepipe').home).toBe('Curepipe')
    expect(facts('I live in Curepipe', 'I live in Goodlands').home).toBeNull()
    expect(facts('Full time', 'Part time').availability).toBeNull()
    expect(facts('Full time', 'Actually part time').availability).toBe('part')
  })
})
