import {it,expect} from 'vitest'
import {applicantFacts} from './conversation'
import {isIntakePrompt,intakeConfirmation} from './intake'
import {acceptedWindow} from './invitations'
import {plan,type RecordRow,type Turn} from './store'
import type {Settings,Slot} from './contract'

const settings:Settings={collect:true,faq:true,mode:'automatic',intake:'open',adIds:[],location:'Test location',rate:75,invite:true}
const slot:Slot={id:'sample',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',autoInvite:true,paused:false,booked:0,capacity:1}
const record:RecordRow={id:'sample',name:'Applicant',stage:'new',channel:'messenger',business:'MBM',contact:'test',owner_id:null,owner_name:null,details:'',slot_id:null,updated_at:new Date()}
function turn(body:string,seconds:number,reply?:string):Turn {
  return {body,received:new Date(Date.now()-seconds*1000),inbound_id:'sample'+seconds,claimed:null,reason:null,resolved:false,restricted:false,
    status:reply?'sent':null,reply:reply??null,outbound_id:reply?'out'+seconds:null,sent_at:reply?new Date(Date.now()-(seconds-1)*1000):null,acknowledged:false}
}
const vehicle='Thanks for sending your details. Do you have your own vehicle for deliveries?'
const licence='Thanks for sending your details. Is your driving licence currently valid?'
const list='Example Applicant\nRoyal Road\n50000000\nOwn vehicle\nPart time\nAvailable'
const prompt='Thanks for sending your rider application details. '
it.each([
  [vehicle,'Yes','Which town or village'],
  [vehicle.replace('details','application'),'Yes i have','Which town or village'],
  [licence,'Yes','Do you have your own vehicle'],
  ['Thanks for sharing your vehicle and availability. Do you have a valid driving licence?', 'yes more than 25yrs','Do you have your own vehicle'],
  ['Thanks for the details. Do you have your own vehicle?','Yes à motorcycle','Which town or village'],
  ['Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?', 'Yes own vehicle live in the south Plaine Magnien','Do you have a valid driving licence'],
])('continues with one missing question for %s', (question,body,next)=>{
  const turns=[turn(body,10),turn('Interested',60,question)]
  expect(isIntakePrompt(question)).toBe(true)
  expect(acceptedWindow(body,question,[slot],settings.location)).toBeNull()
  const result=plan(record,turns,settings,[slot])
  expect(result.automatic).toBe(true)
  expect(result.draft).toBe('Thanks for the details. '+next+(next==='Which town or village'?' do you live in?':'?'))
})
it('retains form details, asks only the outstanding question and never treats the answer as attendance',()=>{
  const turns=[turn('Yes',10),turn('Curepipe',30,licence),turn('Yes i have',60,'Thanks for the details. Which town or village do you live in?'),turn(list,100,vehicle)]
  expect(applicantFacts(turns)).toEqual({licence:'valid',availability:'part',vehicle:'own',home:'Curepipe'})
  expect(plan(record,turns,settings,[slot]).draft).toMatch(/part-time work[\s\S]*Reply YES/)
  expect(plan(record,turns,settings,[slot]).draft).not.toMatch(/confirmed|50000000/)
  expect(plan(record,[{...turns[0],acknowledged:true},...turns.slice(1)],settings,[slot]).automatic).toBe(false)
})
it.each(['Yes?','yes if possible','Yes but expired','Yes cancel my order','Yes, I want a manager','No longer interested','Yes and what about fuel?'])('does not continue an ambiguous or mixed answer to the exact question · %s',text=>{
  const turns=[turn(text,10),turn(list,60,licence)]
  expect(plan(record,turns,settings,[slot]).automatic).toBe(false)
})
it.each([vehicle,licence,prompt+'Do you have your own vehicle?',prompt+'Do you have a valid driving licence?'])('keeps pauses, existing applications and takeovers intact for %s',question=>{
  const turns=[turn('Yes',10),turn(list,60,question)]
  for(const patch of [{stage:'scheduled',slot_id:slot.id},{stage:'withdrawn'},{details:'Staff note'},{owner_id:'agent'}] as const)
    expect(plan({...record,...patch},turns,settings,[slot]).automatic).toBe(false)
  expect(plan(record,turns,{...settings,mode:'paused'},[slot]).automatic).toBe(false)
  expect(plan(record,turns,{...settings,collect:false},[slot]).automatic).toBe(false)
  expect(plan(record,[{...turns[0],restricted:true},turns[1]],settings,[slot]).automatic).toBe(false)
})

it('requires an exact locality within the stated region and an uninterrupted intake prompt',()=>{
  const previous='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
  expect(intakeConfirmation(previous,'Yes own vehicle live in the south Souillac')).toEqual({home:'Souillac',vehicle:'own'})
  for(const place of ['the south Triolet','the south','the south Plaine Magnien or Souillac','the south around Plaine Magnien'])
    expect(intakeConfirmation(previous,'Yes own vehicle live in '+place)).toBeNull()
  expect(intakeConfirmation('Could you attend? '+vehicle,'Yes')).toBeNull()
  expect(intakeConfirmation(vehicle+' Can we call?','Yes')).toBeNull()
  expect(intakeConfirmation(licence,'Yes\nBut it expired')).toBeNull()
})
