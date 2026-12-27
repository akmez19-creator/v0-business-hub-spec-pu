import {expect,it,vi} from 'vitest'
import {plan,type RecordRow,type Turn} from './store'
import type {Settings} from './contract'
import {applicantFacts} from './conversation'
import {acceptedWindow,invitation,languages,type Lang} from './invitations'
import {endsRecruitmentExchange,isRecruitmentThanks} from './closing'
import {withWorkRegionPrompt,workRegionLanguage,workRegionPrompt,workRegionResponse,workRegions} from './work-regions'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))

const slot={id:'example',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',autoInvite:true,paused:false,booked:0,capacity:0}
const venue='Sample office\nhttps://example.test/maps?q=test'
function booked(lang:Lang) {
  const offer='Thanks.\n\n'+invitation(slot,venue,lang)
  const reply=acceptedWindow('yes',offer,[slot],venue)!.reply
  return {offer,reply,full:withWorkRegionPrompt(reply)}
}
function turn(body:string,seconds:number,reply?:string):Turn {
  return {body,received:new Date(1000*seconds),inbound_id:'in'+seconds,acknowledged:true,reason:null,restricted:false,resolved:false,
    claimed:null,status:reply?'sent':null,reply:reply??null,outbound_id:reply?'out'+seconds:null,sent_at:reply?new Date(1000*(seconds+1)):null}
}
const exchange=(text:string,lang:Lang='en')=>[turn(text,100),turn('yes',80,booked(lang).full)]
for (const lang of languages) {
  it('adds the optional preference only to a new exact booking · '+lang,()=>{
    const {reply,full,offer}=booked(lang)
    expect(full).toBe(reply+'\n\n'+workRegionPrompt(lang))
    expect(withWorkRegionPrompt(offer,lang)).toBe(offer)
    expect(withWorkRegionPrompt(full)).toBe(full)
    expect(withWorkRegionPrompt('Please confirm for tomorrow.')).toBe('Please confirm for tomorrow.')
    expect(workRegionLanguage(full)).toBe(lang)
    expect(workRegionLanguage(reply)).toBeNull()
    expect(workRegionLanguage(offer)).toBeNull()
    expect(workRegionLanguage(workRegionPrompt(lang))).toBeNull()
    expect(acceptedWindow('Yes',full,[slot],venue)).toBeNull()
    expect(endsRecruitmentExchange(full)).toBe(true)
    expect(endsRecruitmentExchange(offer)).toBe(false)
    expect(endsRecruitmentExchange(full+' Please confirm?')).toBe(false)
  })
}
it.each([
  ['en','Centre plz',['Centre'],'Thanks'],
  ['fr','Merci beaucoup. Je souhaiterais travailler dans le centre et dans le nord si ce serais possible.',['Centre','North'],'Merci'],
  ['fr','Je voudrais travailler dans le nord et dans l’ouest, si c’est possible.',['North','West'],'Merci'],
  ['en','North, Center and West',['North','Centre','West'],'Thanks'],
  ['en','I’d prefer to work in the East & South please',['East','South'],'Thanks'],
  ['fr','Je préfère le Nord et l’Ouest, merci.',['North','West'],'Merci'],
  ['fr','Centre, Sud, Est',['Centre','South','East'],'Merci'],
  ['mfe','Mo prefer travay dan nor ek sid',['North','South'],'Mersi'],
  ['mfe','Sant / Lwes / Les',['Centre','West','East'],'Mersi'],
  ['en','All five regions',['North','Centre','West','South','East'],'Thanks'],
] as const)('keeps canonical work preferences and acknowledges in the prompt language · %s %s',(language,text,regions,thanks)=>{
  const turns=exchange(text,language)
  const answer=workRegionResponse(turns)
  expect(answer?.regions).toEqual(regions)
  expect(answer?.language).toBe(language)
  expect(answer?.draft.startsWith(thanks)).toBe(true)
  expect(answer?.draft).not.toMatch(/home|residence|booked|interview|assigned|\?/)
  expect(endsRecruitmentExchange(answer?.draft)).toBe(true)
  expect(workRegions(turns)).toEqual(regions)
  const sent=[turn(text,100,answer?.draft),turns[1]]
  expect(workRegionResponse(sent)).toBeNull()
  expect(workRegions(sent)).toEqual(regions)
  expect(workRegions([turn('merci',115),...sent])).toEqual(regions)
})
it('joins only the immediate uninterrupted set of answers',()=>{
  const turns=[turn('Centre',110),...exchange('North')]
  const response=workRegionResponse(turns)
  expect(response?.regions).toEqual(['North','Centre'])
  expect(workRegions([turn('Centre',110,response?.draft),...turns.slice(1)])).toEqual(['North','Centre'])
  expect(workRegionResponse([turn('Centre',161),...exchange('North')])).toBeNull()
  expect(workRegions([turn('Centre',100),...exchange('North')])).toEqual([])
  expect(workRegions([turn('And my order?',106),...exchange('North')])).toEqual([])
  expect(workRegionResponse([turn('West',200),turn('East',108,'Staff reply'),...turns.slice(1)])).toBeNull()
})
it.each(['Yes','Ok','Thanks','Thank you!','merci','mersi','ok thanks'])('a short reply never indicates preference · %s',message=>{
  expect(workRegionResponse(exchange(message))).toBeNull()
  if (message!=='Yes') expect(isRecruitmentThanks(message)).toBe(true)
})
it.each(['Dans le nord si ce serait possible','Centre si c’est possible','Merci beaucoup. Je vis dans le centre et dans le nord.',
  'Je souhaiterais travailler dans le centre ou dans le nord si ce serait possible.',
  'Je souhaiterais travailler dans le centre et dans le nord si vous payez le carburant.',
  'Je souhaiterais travailler dans le nord si ce serait possible ?', 'Je voudrais travailler dans le centre et dans Curepipe',
  'Centre plz cancel my appointment','Centre plz and can I change the date', 'Centre plz?', 'Centre or South plz',
  'North or West','North West','North-West','North?','I live in the North','South if possible','North but I live in East',
  'East, my order please','North and stop','I can attend','change to South','Wednesday','Pas le Nord','Mo rest dan sid','Curepipe',
  'North, North','All','North +','[North]','North 2','North or cancel','North + South?','East, 50000000','North, go to https://example.test'])
('preserves uncertain, personal, conditional and mixed turns · %s',text=>{
  expect(workRegionResponse(exchange(text))).toBeNull()
  expect(workRegions(exchange(text))).toEqual([])
})
it('requires a sent matching prompt, matching applicant, original timing, no staff takeover or uncertain attempts',()=>{
  const [answer,question]=exchange('North')
  const check=(turns:Turn[])=>{
    expect(workRegionResponse(turns)).toBeNull()
    expect(workRegions(turns)).toEqual([])
  }
  for (const patch of [{status:'unknown' as const},{outbound_id:null},{sent_at:null},{sent_at:answer.received},{reply:booked('en').reply},
      {reply:workRegionPrompt('en')},{reply:booked('en').full+' extra'},{reply:'Other question?\n\n'+workRegionPrompt('en')},
      {reply:booked('en').reply+'\nCan you call me?\n\n'+workRegionPrompt('en')},{reply:booked('fr').reply+'\n\n'+workRegionPrompt('en')}])
    check([answer,{...question,...patch}])
  for (const patch of [{team:{id:'x',at:new Date(),form:false,delivered:true}},{reviewProof:'failed' as const},{reason:'staff review'},
      {unsafeHistory:true},{restricted:true},{resolved:true},{status:'sending' as const},{channel:'manual'},{applicant_id:'other'}]) {
    check([{...answer,...patch},question])
    check([answer,{...question,...patch}])
  }
  check([turn('North',86400*7+81),question])
  check([{...answer,claimed:new Date()},question])
})

it.each([
  ['en','North and West',['North','West'],/North.*West/],
  ['en','Centre plz',['Centre'],/Centre/],
  ['fr','Merci beaucoup. Je souhaiterais travailler dans le centre et dans le nord si ce serais possible.',['Centre','North'],/Centre.*Nord/],
] as const)('acknowledges booked preferences without changing the original town or interview · %s %s',(lang,body,regions,labels)=>{
  const now=Math.floor(Date.now()/1000)
  const a:RecordRow={id:'example',stage:'scheduled',slot_id:slot.id,name:'Sample',contact:'test',channel:'messenger',
    business:'MBM',owner_id:null,owner_name:null,details:'',updated_at:new Date()}
  const settings:Settings={mode:'automatic',intake:'open',collect:true,faq:true,invite:false,location:venue,rate:75,adIds:[]}
  const {offer,full}=booked(lang)
  const prior=[turn('YES',now-60,full),turn('I live in Curepipe.',now-150,offer)]
  const turns=[turn(body,now-12),...prior]
  const before=JSON.stringify({a,turns,slot})
  const result=plan(a,turns,settings,[slot])
  expect(result).toMatchObject({open:true,automatic:true,reason:null,verifyVisitOrigin:true,draft:workRegionResponse(turns)?.draft})
  expect(result.draft).toMatch(labels)
  expect(acceptedWindow('yes',result.draft,[slot],venue)).toBeNull()
  expect(workRegions(turns)).toEqual(regions)
  expect(applicantFacts(prior).home).toBe('Curepipe')
  expect(applicantFacts(turns).home).toBe('Curepipe')
  expect(JSON.stringify({a,turns,slot})).toBe(before)
  const changed={...slot,start:'2099-12-29T06:00:00Z',end:'2099-12-29T08:00:00Z'}
  for (const blocked of [
    plan(a,turns,settings,[changed]),
    plan({...a,owner_id:'user',owner_name:'Member'},turns,settings,[slot]),
    plan({...a,channel:'manual'},turns,settings,[slot]),
    plan(a,turns,{...settings,mode:'paused'},[slot]),
    plan(a,[{...turns[0],body:'North and West. Cancel my order.'},...prior],settings,[slot]),
  ]) expect(blocked.automatic).toBe(false)
})
