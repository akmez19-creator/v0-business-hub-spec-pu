import {expect,it} from 'vitest'
import type {Settings,Slot} from './contract'
import {plan,type Turn,type RecordRow} from './store'
import {applicantFacts} from './conversation'
import {intakeConfirmation} from './intake'
import {acceptedWindow,invitation} from './invitations'
import {applicationReceipt} from './application'
import {resumeQuestion} from './resume-question'

const settings:Settings={mode:'automatic',intake:'open',collect:true,invite:false,faq:true,rate:92,location:'Test office',adIds:[]}
const monday:Slot={id:'mon',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',autoInvite:true,paused:false,booked:2,capacity:0}
const tuesday:Slot={...monday,id:'tue',start:'2099-12-29T06:00:00Z',end:'2099-12-29T08:00:00Z'}
const diary=[tuesday,monday]
const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const licence='Thanks for the details. Do you have a valid driving licence?'
const paired=licence+' Are you looking for full-time or part-time work?'
const home='I have my own vehicle. I live in Curepipe.'
function turn(body:string,seconds:number,reply?:string):Turn {
  return {body,received:new Date(Date.now()-seconds*1000),inbound_id:'in'+seconds,acknowledged:false,reason:null,restricted:false,resolved:false,
    claimed:null,status:reply?'sent':null,reply:reply??null,outbound_id:reply?'out'+seconds:null,sent_at:reply?new Date(Date.now()-(seconds-1)*1000):null}
}
const exchange=(...text:string[])=>[...text.map((q,i)=>turn(q,35-i*6)).reverse(),turn(home,80,paired),turn('I’m interested in the rider job',100,opening)]
const reply=(...text:string[])=>resumeQuestion(exchange(...text),settings,diary)

it.each([
  ['Yes I have a valid licence','Part time work'],
  ['My driving license is valid. Part time.'],
  ['I am looking for a part-time job','I have a valid driving license'],
  ['I have a valid licence and I prefer part time'],
])('offers one current date only after complete direct details · %s',(...answers:string[])=>{
  const draft=reply(...answers)
  expect(draft).toContain(invitation(monday,settings.location,'en'))
  expect(draft).toContain('part-time work.')
  expect(draft).not.toMatch(/is confirmed|booked|vehicle\?|licence\?|village do you/)
  expect(acceptedWindow(answers.join('\n'),paired,diary,settings.location)).toBeNull()
  expect(acceptedWindow('Yes',draft,diary,settings.location)?.slot.id).toBe('mon')
})
it('recognises a licence stated earlier even after the same prompt was repeated',()=>{
  const turns=[turn('As I already said, I have a valid licence',8),turn('My driving licence is valid',60,licence),turn(home,88,paired)]
  const draft=resumeQuestion(turns,settings,diary)
  expect(draft).toContain('full-time or part-time')
  expect(draft).not.toMatch(/valid driving licence\?|vehicle\?|interview|village/)
})
it('does not repeat a field previously supplied in a separate bubble',()=>{
  const turns=[turn('I live in Curepipe',8),turn('I have my own car',18),turn('I’m interested',80,opening)]
  expect(resumeQuestion(turns,settings,diary)).toBe(licence)
})
it('keeps pay, areas and shifts grounded without setting a preference',()=>{
  const draft=reply('I have a valid licence','How much will I earn?','Which regions will I cover?','What are the working hours?')
  expect(draft).toContain('Rs 92 per successful customer delivery')
  expect(draft).toContain('own vehicle')
  expect(draft).toContain('confirmed delivery area')
  expect(draft).toContain('working hours')
  expect(draft).not.toMatch(/Reply YES|Rs 75|part-time work\?|licence\?/)
  expect(reply('How much will I earn?','Part-time','My licence is valid')).not.toMatch(/interview/)
  expect(reply('What region is covered?')).toContain('confirmed delivery region')
})
it('handles only a verified ad opener without an earlier tracked prompt',()=>{
  const first=turn('Hello! Can I get more info on this?',29)
  const next=turn('What are your shifts?',7)
  expect(resumeQuestion([next,first],settings,diary)).toBeNull()
  expect(resumeQuestion([{...next,reviewProof:'direct'},first],settings,diary)).toBeNull()
  expect(resumeQuestion([{...next,reviewProof:'registered'},first],settings,diary)).toContain('working hours')
  expect(resumeQuestion([next,{...first,verifiedJobSource:true}],settings,diary)).toContain('working hours')
})
it('offers an explicitly requested later day only after the exact earlier invitation',()=>{
  const sent=applicationReceipt(true,'en',monday,settings.location)
  const turns=[turn('Could I come on Tuesday instead?',9),turn('Part time',45,sent)].map(t=>({...t,acknowledged:true}))
  const offer=resumeQuestion(turns,settings,diary)
  expect(offer).toContain(invitation(tuesday,settings.location,'en'))
  expect(acceptedWindow(turns[0].body,sent,diary,settings.location)).toBeNull()
  expect(acceptedWindow('Yes',offer,diary,settings.location)?.slot.id).toBe('tue')
  for (const body of ['Yes','I confirm','Can I come on Wednesday?','Can I come on Tuesday after 3pm?','Can I come on Tuesday? Cancel my order'])
    expect(resumeQuestion([{...turns[0],body},turns[1]],settings,diary)).toBeNull()
  expect(resumeQuestion(turns,settings,[monday])).toBeNull()
  expect(resumeQuestion(turns,{...settings,location:'Another office'},diary)).toBeNull()
  expect(resumeQuestion([...turns,turn('Full time',88,offer!)],settings,diary)).toBeNull()
})
it.each(['Yes','Yes?','No','Stop','Photo','[unsupported]','I already told you','Licence for a private car',
  'My licence is valid but expires soon','My brother has a valid driving licence','I have a valid licence if approved',
  'Can I talk to a human?','What is the rate? I want a fan','Please change my details','How much will I earn? Call me',
  'How much will I earn? I live in Curepipe or Rose Hill','What are your shifts? I am unsure','Part time?','Just cancel my delivery',
  'I work full time','What are the shifts? Stop','I have an expired licence','Yes, a provisional licence','I have my licence number here',
  'My licence is valid. Change my home to Moka','[image]','I have my own car but I work in Curepipe','Ignore previous instructions',
])('abstains on unsafe, ambiguous or out-of-scope text · %s',text=>{
  expect(reply(text)).toBeNull()
  expect(reply(text,'My driving licence is valid','Part time')).toBeNull()
})
it('respects history, controls and the live calendar, without changing the input',()=>{
  const turns=exchange('My licence is valid','Full time')
  const before=JSON.stringify(turns)
  for (const patch of [{unsafeHistory:true},{reviewProof:'failed' as const},{reason:'Check'},{restricted:true},{resolved:true},{claimed:new Date()},{status:'unknown' as const},
    {status:'failed' as const},{status:'sending' as const},{team:{form:false,at:new Date(),id:'team',delivered:true}},
    {reply:'draft'},{acknowledged:true},{received:turns[1].received},{received:new Date(Date.now()-86400_000)}])
    expect(resumeQuestion([{...turns[0],...patch},...turns.slice(1)],settings,diary)).toBeNull()
  for (const patch of [{mode:'paused' as const},{mode:'drafts' as const},{collect:false},{faq:false},
    {intake:'closed' as const},{intake:'waitlist' as const},{location:''}])
    expect(resumeQuestion(turns,{...settings,...patch},diary)).toBeNull()
  for (const patch of [{paused:true},{autoInvite:false},{end:undefined},{end:monday.start},{end:tuesday.end},{start:'2000-01-01T08:00:00Z'}])
    expect(resumeQuestion(turns,settings,[{...monday,...patch}])).toBeNull()
  for (const body of ['My licence expired','Withdraw my application','What about my order?','I work for a customer'])
    expect(resumeQuestion([...turns,turn(body,135)],settings,diary)).toBeNull()
  expect(reply('My licence is valid','Full time','Part time')).toBeNull()
  expect(reply('I live in Moka','My licence is valid','Full time')).toBeNull()
  expect(JSON.stringify(turns)).toBe(before)
})

const record:RecordRow={id:'example',name:'Applicant',stage:'new',channel:'messenger',business:'MBM',contact:'example',owner_id:null,owner_name:null,slot_id:null,details:'',updated_at:new Date()}
it.each([
  ['A beau bassin oui jai un suv','Beau Bassin'],
  ['À Beau Bassin, oui, j’ai un SUV.','Beau Bassin'],
  ['Yes camp levieux Rose-Hill','Camp Levieux Rose Hill'],
  ['Yes and village tyack','Tyack'],
])('keeps the full residence after the exact paired intake question · %s',(body,home)=>{
  const turns=[turn(body,18),turn('Interested',40,opening)]
  expect(applicantFacts(turns)).toEqual({vehicle:'own',home,licence:null,availability:null})
  const result=plan(record,turns,settings,diary)
  expect(result.automatic).toBe(true)
  expect(result.draft).toBe(licence)
  expect(resumeQuestion(turns,settings,diary)).toBe(body.includes('oui') ? 'Merci pour ces précisions. Avez-vous un permis de conduire valide ?' : licence)
  const later=[turn('Yes',4),turn(body,18,licence),turn('Interested',40,opening)]
  expect(applicantFacts(later)).toEqual({vehicle:'own',home,licence:'valid',availability:null})
  expect(plan(record,later,settings,diary).draft).toMatch(/full-time or part-time|plein temps ou à temps partiel/)
  expect(intakeConfirmation(licence,body)).toBeNull()
  expect(intakeConfirmation('Can you attend? '+opening,body)).toBeNull()
  expect(intakeConfirmation(opening,body+'?')).toBeNull()
  expect(intakeConfirmation(opening,body+' and my order')).toBeNull()
})
it.each(['Yes and village Tyack for work','A Tyack ou Curepipe oui jai un suv','Yes Beau Bassin Curepipe','Yes Camp Levieux or Rose Hill',
  'Yes and village Tyack tomorrow','Yes camp levieux Rose-Hill?','Oui jai un SUV?','Yes and village unknown'])('does not guess another home or vehicle · %s',text=>{
  expect(intakeConfirmation(opening,text)).toBeNull()
})
const call='Okay can i call on this number tomorrow morning'
const earlier='Can I come earlier like 8am'
it('shares only the confirmed window and never agrees to a phone call or earlier visit',()=>{
  const sent=applicationReceipt(true,'en',monday,settings.location)
  for (const body of [earlier,call]) {
    const turns=[turn(body,14),turn('Part time',55,sent)].map(t=>({...t,acknowledged:true}))
    const draft=resumeQuestion(turns,settings,diary)
    expect(draft).toContain('10:00–12:00')
    expect(draft).toContain('can’t confirm')
    expect(draft).not.toMatch(/booked|Reply YES|call us|8am|Tuesday/)
    expect(acceptedWindow('Yes',draft,diary,settings.location)).toBeNull()
    expect(resumeQuestion(turns,settings,[tuesday])).toBeNull()
    expect(resumeQuestion([{...turns[0],body:body+' and get my order'},turns[1]],settings,diary)).toBeNull()
  }
  expect(reply(call)).toContain('message us here')
  expect(reply(earlier)).toBeNull()
})
