import { expect, it } from 'vitest'
import { intakeFollowup } from './intake-followup'
import type { Turn } from './store'

const greeting='Hello! Can I get more info on this?'
const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const homeLicence='Thanks for the details. Which town or village do you live in? Do you have a valid driving licence?'
const repeated='Thanks for the details. Do you have your own vehicle? Which town or village do you live in?'
const schedule='Do you have part time job?\n\nMonday to Friday am free as from 6am to 10am and afternoon as from 9pm\n\nSaturday and Sunday free\n\nYes I have my own car and valid driving licence since 2010.'
function thread(...pairs:[string,string?][]):Turn[] {
  const ago=(n:number)=>new Date(Date.now()-n*1000)
  return pairs.reverse().map(([body,reply],i)=>({
    body,inbound_id:'in'+i,received:ago(60+i*20),status:reply?'sent':null,reply:reply??null,
    outbound_id:reply?'out'+i:null,claimed:reply?ago(55+i*20):null,sent_at:reply?ago(54+i*20):null,
    reason:null,restricted:false,resolved:false,acknowledged:false,
    privateProof:i===0?'text':undefined,reviewProof:i===0?'registered':undefined,
  }))
}
const hours=()=>thread([greeting,opening],[schedule])
const towns=()=>thread([greeting,opening],['I have my own car. Am at rose hill',homeLicence],['Yes. Am at Ebene'])
const role=()=>thread([greeting,opening],['living in terre rouge'],['yes i do have a car'],
  ['and i want to have information how does this work',repeated],['??'])

it('answers the part-time question without repeating details or promising a shift',()=>{
  const draft=intakeFollowup(hours(),1)
  expect(draft).toMatch(/accept part-time.*can’t promise.*town or village do you live in\?$/)
  expect(draft).not.toMatch(/vehicle|car|licen[cs]e|which days|weekend|interview/i)
  for (const body of [schedule+' Cancel my order',schedule.replace('2010','2099'),schedule.replace('valid','expired'),
    schedule.replace('own','borrowed'),schedule.replace('6am','11am'),schedule.replace('free','unavailable')]) {
    const h=hours()
    h[0].body=body
    expect(intakeFollowup(h,1)).toBeNull()
  }
})
it('asks for home only without interpreting a yes or treating either location as home',()=>{
  const h=towns()
  expect(intakeFollowup(h,1)).toMatch(/which town or village do you live in\?$/)
  expect(intakeFollowup(h,1)).not.toMatch(/Ebene|Rose Hill|licen[cs]e|confirm|valid/i)
  for (const body of ['Yes','Yes. Am at rose hill','Yes. Am at Ebene or Port Louis','Yes. Am at North','Yes. Am at Ebene for work']) {
    h[0].body=body
    expect(intakeFollowup(h,1)).toBeNull()
  }
})
it('answers the preceding role question before asking for a licence only with full proof',()=>{
  const h=role()
  expect(intakeFollowup(h,1)).toMatch(/deliver parcels to customers.*valid driving licence\?$/)
  h[0].reviewProof=undefined
  expect(intakeFollowup(h,1)).toMatch(/deliver parcels to customers.*continue your rider application\?$/)
  h[1].body='How does my order work?'
  expect(intakeFollowup(h,1)).toBeNull()
})
for (const sample of [hours,towns,role]) {
  it('requires an uninterrupted verified '+sample.name+' exchange',()=>{
    const h=sample()
    expect(intakeFollowup(h,2)).toBeNull()
    for (const patch of [{privateProof:undefined},{acknowledged:true},{unsafeHistory:true},
      {resolved:true},{restricted:true},{reviewProof:'failed' as const},{body:'Yes'}])
      expect(intakeFollowup([{...h[0],...patch},...h.slice(1)],1)).toBeNull()
    h[1].reply='Can you attend the interview?'
    expect(intakeFollowup(h,1)).toBeNull()
  })
}

it('clarifies planned access to a vehicle without inferring present ownership',()=>{
  const h=thread([greeting,opening],['Am buying a brand new car 2027',repeated],['Am interested to join your team'],['Am in belle mare'])
  expect(intakeFollowup(h,2)).toMatch(/already have a vehicle/)
  expect(intakeFollowup(h,1)).toBeNull()
  for(const body of ['Yes','Stop','Am in belle mare and want to order','Am in belle mare?']) {
    expect(intakeFollowup([{...h[0],body},...h.slice(1)],2)).toBeNull()
  }
})
