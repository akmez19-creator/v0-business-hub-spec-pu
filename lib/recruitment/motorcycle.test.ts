import {expect,it} from 'vitest'
import type {Settings,Slot} from './contract'
import {applicantFacts} from './conversation'
import {acceptedWindow} from './invitations'
import {plan,type RecordRow,type Turn} from './store'

const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const vehicle='Thanks for the details. Do you have your own vehicle?'
const first='Yes, motocycle. I live in beau bassin'
const settings:Settings={collect:true,faq:true,mode:'automatic',intake:'open',adIds:[],location:'Test venue',rate:75,invite:true}
const slot:Slot={id:'test',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',autoInvite:true,paused:false,booked:0,capacity:1}
const applicant:RecordRow={id:'sample',name:'Applicant',stage:'new',channel:'whatsapp',business:'MBM',contact:'test',owner_id:null,owner_name:null,details:'',slot_id:null,updated_at:new Date()}
function turn(body:string,seconds:number,reply?:string):Turn {
  return {body,received:new Date(Date.now()-seconds*1000),inbound_id:'in'+seconds,claimed:null,reason:null,resolved:false,restricted:false,
    status:reply?'sent':null,reply:reply??null,outbound_id:reply?'out'+seconds:null,sent_at:reply?new Date(Date.now()-(seconds-1)*1000):null,acknowledged:false}
}
const start=turn('Interested in rider recruitment',80,opening)
function expectsLicence(turns:Turn[]) {
  expect(applicantFacts(turns)).toEqual({vehicle:'own',home:'Beau Bassin',licence:null,availability:null})
  const result=plan(applicant,turns,settings,[slot])
  expect(result.automatic).toBe(true)
  expect(result.draft).toMatch(/Do you have a valid driving licence\?/i)
  expect(result.draft).not.toMatch(/own vehicle|town or village|interview|booked|confirm|Reply YES/i)
  expect(acceptedWindow(turns[0].body,turns[1].reply,[slot],settings.location)).toBeNull()
}

it('uses the applicant’s motorcycle and Beau Bassin in the opening answer',()=>{
  expectsLicence([turn(first,10),start])
})
it('retains Beau Bassin when the old flow asked about the motorcycle a second time',()=>{
  expectsLicence([turn('Yes a motocycle',10),turn(first,40,vehicle),start])
})
it.each(['moto','motorcycle','motorbike'])('accepts the vehicle variant %s alongside an explicit home',kind=>{
  expectsLicence([turn('Yes, '+kind+'. I live in beau bassin',10),start])
})
it.each(['Yes a moto','Yes a motorcycle','Yes a motorbike'])('understands %s in response to the direct ownership question',text=>{
  expectsLicence([turn(text,10),turn('I live in Beau Bassin',40,vehicle),start])
})
it.each(['No, I do not own a motorcycle','Yes a motocycle if I can borrow it','Yes, a moto but it belongs to my brother',
  'Yes, my friend has a motorcycle','I have a motorcycle licence','Yes, a motorcycle licence only','Yes a motocycle?'])(
  'does not assume ownership for %s',body=>{
    const turns=[turn(body,10),turn('I live in Beau Bassin',40,vehicle),start]
    expect(applicantFacts(turns).vehicle).not.toBe('own')
    expect(plan(applicant,turns,settings,[slot]).draft??'').not.toMatch(/interview|booked|confirmed/i)
  })
it.each([first+'. Please cancel my order','Yes a moto, where is my order?','Yes a motocycle, I want to buy a fan'])(
  'keeps a mixed customer enquiry out of the automatic intake for %s',body=>{
    expect(plan(applicant,[turn(body,10),start],settings,[slot]).automatic).toBe(false)
  })

it('continues to availability then an invitation and waits for a separate yes to the visit',()=>{
  const firstAnswer=turn(first,60)
  const licence=plan(applicant,[firstAnswer,start],settings,[slot]).draft!
  const vehicleTurn={...firstAnswer,reply:licence,status:'sent',outbound_id:'licenceQuestion',sent_at:new Date(+firstAnswer.received+1000)} as Turn
  const yes=turn('Yes',40)
  const preference=plan(applicant,[yes,vehicleTurn,start],settings,[slot])
  expect(preference.automatic).toBe(true)
  expect(preference.draft).toMatch(/full-time or part-time/i)
  expect(preference.draft).not.toMatch(/vehicle|town|licence|confirmed|interview/i)
  const next=plan(applicant,[turn('Full time',10),turn('Yes',40,preference.draft!),vehicleTurn,start],settings,[slot])
  expect(next.automatic).toBe(true)
  expect(next.draft).toContain('Reply YES to confirm')
  expect(next.draft).not.toContain('interview is confirmed')
})
