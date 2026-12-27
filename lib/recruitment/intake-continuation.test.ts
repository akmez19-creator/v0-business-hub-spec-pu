import { describe, expect, it } from 'vitest'
import { intakeFacts, needsHomeClarification } from './intake'
import { planRecruitmentReply } from './routing'
import { jobQuestion } from './questions'

const opening = 'Do you have your own vehicle? Which town or village do you live in?'
const licence = 'Do you have a valid driving licence?'
const next = licence + ' Are you looking for full-time or part-time work?'
const settings = { mode:'automatic', intake:'open', collect:true, faq:true, invite:true, rate:75, location:'La Marie', adIds:[] } as const
const facts = (prompt:string, text:string) => intakeFacts([{role:'team',text:prompt},{role:'applicant',text}])
const planned = (lastReply:string, text:string) => planRecruitmentReply({
  name:'Test', details:'', stage:'new', history:[], settings:{...settings,adIds:[]}, lastReply, text,
})

describe('informal replies to rider intake questions', () => {
  it.each([
    ['Yes i do have my own motorcycle. Im from Mon Desir Vacoas', 'Mon Desir Vacoas'],
    ['Yes I’ve my own transport. Triolet.', 'Triolet'],
    ['Yes l have my own vehicles car and moto, l live at rose belle', 'Rose Belle'],
  ])('moves on to the licence question for %s', (text, home) => {
    expect(facts(opening,text)).toEqual({vehicle:'own',home,licence:null,availability:null})
    expect(planned(opening,text)).toMatchObject({automatic:true,draft:expect.stringContaining(licence)})
    expect(planned(opening,text).draft).not.toContain('town or village')
  })
  it('distinguishes a home address from a current location', () => {
    expect(facts(opening,'I live at mare d’albert').home).toBe("Mare d'Albert")
    const text = 'I’m in Quatre Bornes'
    expect(facts(opening,text).home).toBeNull()
    expect(needsHomeClarification(text,opening)).toBe(true)
    expect(jobQuestion({text,previous:opening,facts:facts(opening,text),settings:{...settings,adIds:[]},diary:[],acknowledged:false})).toContain('live in')
    expect(needsHomeClarification(text,licence)).toBe(false)
  })
  it.each(['Yes I have', 'Yes I do have'])('takes %s as vehicle ownership after the single vehicle prompt', text => {
    const own = 'Thanks for the details. Do you have your own vehicle?'
    expect(facts(own,text)).toEqual({vehicle:'own',home:null,licence:null,availability:null})
    expect(facts(opening,text).vehicle).toBeNull()
    expect(facts(own,text+'?').vehicle).toBeNull()
    expect(facts('Do you have your own vehicle? Do you have a valid driving licence?',text).vehicle).toBeNull()
    expect(planned(own,text)).toMatchObject({automatic:true,draft:expect.stringContaining('town or village')})
  })
  it.each(['Yes I have', 'Yes i do have', 'Yes i do since 2021'])('ties %s only to a direct licence prompt', text => {
    expect(facts(licence,text).licence).toBe('valid')
    expect(facts(next,text)).toEqual({vehicle:null,home:null,licence:'valid',availability:null})
    expect(facts(opening,text).licence).toBeNull()
    expect(facts('Can you attend?',text).licence).toBeNull()
    expect(planned(next,text).automatic).toBe(true)
  })
  it.each(['Yes', 'Yes i have?', 'Yes i do since 2099', 'Yes i have but expired', 'Yes I have my own transport', 'Yes I have an order'])('does not infer a licence from %s', text => {
    expect(facts(next,text).licence).toBeNull()
  })
  it('preserves mixed and staff review holds', () => {
    expect(planned(opening,'Yes I have my own motorcycle. Im from Mon Desir Vacoas. Cancel my order.').automatic).toBe(false)
    expect(planned(next,'Yes I have. I want to speak to the manager.').automatic).toBe(false)
    expect(planned(next,'Yes I do have. It expired.').automatic).toBe(false)
  })
  it.each(['Yes I’ve my own transport. Triolet or Vacoas.', 'Yes I’ve my own transport for work in Triolet.', 'Yes I’ve my own transport. Triolet?'])('does not guess home from %s', text => {
    expect(facts(opening,text).home).toBeNull()
  })
})
