import {expect,it} from 'vitest'
import type {Settings,Slot} from './contract'
import {applicantFacts} from './conversation'
import {intakeFacts,isIntakePrompt,isPositiveLicenceAnswer} from './intake'
import {acceptedWindow} from './invitations'
import {plan,type RecordRow,type Turn} from './store'

const paired='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
const licence='Thanks for sharing your application details. Is your driving licence currently valid?'
const vehicle='Thanks for sharing your application. Would you be using your own vehicle for deliveries?'
const settings:Settings={mode:'automatic',intake:'open',collect:true,invite:true,faq:true,location:'Test venue',rate:75,adIds:[]}
const slot:Slot={id:'open',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',paused:false,autoInvite:true,booked:0,capacity:1}
const applicant:RecordRow={id:'example',name:'Applicant',stage:'new',channel:'whatsapp',business:'MBM',contact:'test',owner_id:null,owner_name:null,details:'',slot_id:null,updated_at:new Date()}
function turn(body:string,seconds:number,reply?:string):Turn {
  return {body,received:new Date(Date.now()-seconds*1000),inbound_id:'in'+seconds,claimed:null,reason:null,resolved:false,restricted:false,
    status:reply?'sent':null,reply:reply??null,outbound_id:reply?'out'+seconds:null,sent_at:reply?new Date(Date.now()-(seconds-1)*1000):null,acknowledged:false}
}
const exchange=(...messages:string[])=>[
  ...messages.map((s,i)=>turn(s,30-i*5)).reverse(),
  turn('I have my own car. I live in Curepipe.',70,paired),
]

it.each([
  {messages:['Part time work','Yes a valid license'],availability:'part'},
  {messages:['Yes I have valide license','I am looking for part time job'],availability:'part'},
  {messages:['I can work full time and yes i do have a valid driving license.. Thank your Q'],availability:'full'},
])('offers the actual interview once after the two answers in $messages',({messages,availability})=>{
  const turns=exchange(...messages)
  expect(applicantFacts(turns)).toEqual({vehicle:'own',home:'Curepipe',licence:'valid',availability})
  const result=plan(applicant,turns,settings,[slot])
  expect(result.automatic).toBe(true)
  expect(result.draft).toContain(availability+'-time work')
  expect(result.draft).toContain('Reply YES to confirm.')
  expect(result.draft).not.toMatch(/licence\?|part-time work\?|is confirmed|booked/i)
  expect(acceptedWindow(turns[0].body,paired,[slot],settings.location)).toBeNull()
  expect(plan(applicant,[{...turns[0],acknowledged:true},...turns.slice(1)],settings,[slot]).automatic).toBe(false)
})
it.each([[licence,'licence','valid'],[vehicle,'vehicle','own']] as const)('reads yes only after the precise form follow-up %s',(prompt,key,value)=>{
  const turns=[turn('Yes',10),turn('Interested in the rider job',60,prompt)]
  expect(isIntakePrompt(prompt)).toBe(true)
  expect(applicantFacts(turns)[key]).toBe(value)
  const result=plan(applicant,turns,settings,[slot])
  expect(result.automatic).toBe(true)
  expect(result.draft).toContain(key==='vehicle'?'Which town or village':'Do you have your own vehicle')
  expect(acceptedWindow('Yes',prompt,[slot],settings.location)).toBeNull()
  expect(isIntakePrompt(prompt+' Can you attend?')).toBe(false)
  expect(applicantFacts([turn('Yes',10),turn('Interested',60,prompt+' Can you attend?')])[key]).toBeNull()
})
it.each(['Yes a valid license?', 'Yes if I get a valid license','Yes a valid licence for my friend','Yes a valid license but it expired',
  'Yes I have valide license if renewed','Yes a valid license, cancel my order','Yes a valid license and a question about fuel',
  'Yes a valid license or provisional', 'Maybe a valid license'])('never qualifies an uncertain licence answer · %s',text=>{
  expect(isPositiveLicenceAnswer(text)).toBe(false)
  const turns=exchange('Part time work',text)
  expect(applicantFacts(turns).licence).not.toBe('valid')
  expect(plan(applicant,turns,settings,[slot]).draft??'').not.toMatch(/Reply YES|confirmed/)
})
it('preserves earlier invalid licences and requires the relevant question',()=>{
  expect(intakeFacts([{role:'applicant',text:'Yes a valid license'}]).licence).toBeNull()
  const turns=exchange('Part time work','Yes a valid license')
  turns.push(turn('My licence expired.',90))
  expect(applicantFacts(turns).licence).toBe('invalid')
  expect(plan(applicant,turns,settings,[slot]).automatic).toBe(false)
})

const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const homeAndLicence='Thanks for the details. Which town or village do you live in? Do you have a valid driving licence?'
const first='Yes I have my own car and I leave at lallmatie'
const repeated='3 times I told you am from lallmatie village'

it('recognises the town in a paired car answer and in an independent clarification after a missed town',()=>{
  for (const turns of [
    [turn(first,15),turn('Rider recruitment',60,opening)],
    [turn(repeated,15),turn('I have my own car',60,homeAndLicence)],
    [turn(repeated,15),turn(first,60,homeAndLicence),turn('Rider recruitment',100,opening)],
  ]) {
    expect(applicantFacts(turns)).toEqual({vehicle:'own',home:'Lalmatie',licence:null,availability:null})
    const result=plan(applicant,turns,settings,[slot])
    expect(result.automatic).toBe(true)
    expect(result.draft).toContain('Do you have a valid driving licence?')
    expect(result.draft).not.toMatch(/Which town|Reply YES|booked/)
  }
})
it.each([
  'I leave at Lallmatie', first+' at 6',first+' for work',first+' or Curepipe',first+'?',first+' and I work in Flacq',
  'Yes I have my own car and I leave at 6',repeated+' or Curepipe',repeated+' for work',repeated+'?',repeated+' cancel my order',
  '3 times I told you am from unknown village',
])('does not infer home from a departure, two towns or another request · %s',text=>{
  expect(applicantFacts([turn(text,10),turn('Rider recruitment',40,opening)]).home).toBeNull()
})
it('requires a home prompt and never overwrites a different home with a repetition',()=>{
  for (const body of [first,repeated]) {
    expect(applicantFacts([turn(body,10),turn('Rider recruitment',40,paired)]).home).toBeNull()
    expect(applicantFacts([turn(body,10),turn('I live in Curepipe',40,opening)]).home).toBeNull()
  }
})

const both='Yes I have the valid license.yes full time'
it.each([[both,'full'],['Yes I have the valid driving licence. Yes part-time!','part']])('retains Lalmatie and reads both parts of %s', (text,availability)=>{
  const turns=[turn(text,10),turn('Yes I have my own vehicle.And I live in Lallmatie',45,paired),turn('Rider recruitment',70,opening)]
  expect(applicantFacts(turns)).toEqual({vehicle:'own',home:'Lalmatie',licence:'valid',availability})
  const result=plan(applicant,turns,settings,[slot])
  expect(result.automatic).toBe(true)
  expect(result.draft).toContain(availability+'-time work')
  expect(result.draft).toContain('Reply YES to confirm.')
  expect(result.draft).not.toMatch(/licence\?|booked|is confirmed/)
  expect(acceptedWindow(text,paired,[slot],settings.location)).toBeNull()
})
it.each([both+'?',both+' if I pass',both+' and my licence expired',both+' or part time',both+' but not sure',
  both+' for my friend',both+' and cancel my order'])('keeps an ambiguous combined answer out of the invitation path · %s',text=>{
  const turns=exchange(text)
  expect(applicantFacts(turns).licence).not.toBe('valid')
  expect(plan(applicant,turns,settings,[slot]).draft??'').not.toMatch(/Reply YES|confirmed/)
})
it('keeps the combined licence answer scoped to a paired prompt without overriding a prior invalid licence',()=>{
  expect(applicantFacts([turn(both,10),turn('Rider recruitment',40,opening)]).licence).toBeNull()
  expect(applicantFacts([...exchange(both),turn('My licence expired.',90)]).licence).toBe('invalid')
})
