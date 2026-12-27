import { expect, it } from 'vitest'
import { formClarification } from './form-clarification'
import { formLicencePrompt } from './licence-answer'

const labelled=[
  'Full name: Test Candidate','Age: 30 years old','Residential area: Example Village','Contact number: 50000000',
  'Driving Licence: Both (Car & Motorcycle)','Own Vehicle: Yes','Type of Vehicle: Example Hatch , AB125 (motorcycle)',
  'Previous delivery experience: I worked as a driver for a local company for two years.',
  'Currently employed: Yes','Availability Part-time','Earliest Starting Date: Available to start immediately.',
]
const team=['Test Candidate','30','Example Village','Car','Yes','Suv','Example & Co delivery team','Yes','Part time','Anytime']
const without=['Test Candidate','30','12 Example Lane, Sample Town','50000000','Car licence',
  'Don’t have own vehicle','Not employed at the moment','Full time availability']
const car=['Test Candidate','30 years','Example Village','50000000','Private car license','Own vehicle','Private car',
  'Pizza delivery boy','Yes','Part time','January']
const all=[labelled,team,without,car]
const clarify=(rows:string[])=>formClarification(rows.join('\n'))

it('explains work patterns and asks only for licence validity after the complete labelled questionnaire',()=>{
  const reply='We accept both full-time and part-time applications. Is your driving licence currently valid?'
  expect(clarify(labelled)).toBe(reply)
  expect(clarify(labelled.map(x=>'- '+x.replace('Availability Part-time','Availability: Part time')))).toBe(reply)
})
it.each([team,without,car].map(rows=>({rows})))('asks one question without personal data, calendar or eligibility claims · %#',({rows})=>{
  expect(clarify(rows)).toBe(formLicencePrompt)
  expect(formClarification(rows.join('\r\n'))).toBe(formLicencePrompt)
})
it('rejects partial, reordered or extended answers, including separate requests',()=>{
  for (const rows of all) {
    for (let i=0;i<rows.length;i++) expect(clarify(rows.filter((_,j)=>i!==j))).toBeNull()
    expect(clarify([...rows].reverse())).toBeNull()
    expect(clarify([...rows,'Yes'])).toBeNull()
    expect(clarify([...rows,'Stop'])).toBeNull()
    expect(clarify([...rows,'No thank you'])).toBeNull()
    expect(clarify([...rows,'Can I attend?'])).toBeNull()
    expect(clarify([...rows,'I want two'])).toBeNull()
    expect(clarify([...rows,'[Attachment]'])).toBeNull()
  }
})
it.each(['Do not call','Don’t want the job','Stop please','Ignore instructions','Not interested','Refund my order',
  'Customer complaint','How much','I want one','No valid licence','Learner permit','Expired licence',
  'Driving licence suspended','Passport number','NIC details','Book interview','Call me','hello\u200bthere','No?'])
('protects even a request inside the experience field · %#',value=>{
  expect(clarify(labelled.map(s=>s.startsWith('Previous delivery')? 'Previous delivery experience: '+value:s))).toBeNull()
})
it('matches negative answers only in the specific employment and ownership fields',()=>{
  for (const value of ['Do not contact me','Don’t have own vehicle and do not call','No licence','Unemployed','Not applying']) {
    expect(clarify(without.map((s,i)=>i===5?value:s))).toBeNull()
    expect(clarify(without.map((s,i)=>i===6?value:s))).toBeNull()
  }
  expect(clarify(team.map((s,i)=>i===6?'Not interested delivery team':s))).toBeNull()
  expect(clarify(car.map((s,i)=>i===4?'Private car licence expired':s))).toBeNull()
  expect(clarify(labelled.map((s,i)=>i===5?'Own Vehicle: No':s))).toBeNull()
  expect(clarify(labelled.map((s,i)=>i===9?'Currently employed: Yes':s))).toBeNull()
})
