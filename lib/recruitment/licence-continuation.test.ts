import { expect, it, vi } from 'vitest'
import { applicantFacts } from './conversation'
import { contextualAction } from './context-reply'
import { licenceAnswer, licencePrompt, licenceAndWork, formLicencePrompt } from './licence-answer'
import { plan, type Control, type Turn, type RecordRow } from './store'
import type { Slot } from './contract'
import { CHECKED, FOLLOWUP, FOLLOWUP_HELD } from './pending'
import { acceptedWindow } from './invitations'

vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))

const ago=(seconds:number)=>new Date(Date.now()-1000*seconds)
const a:RecordRow={id:'sample',contact:'test',channel:'whatsapp',business:'MBM',stage:'new',slot_id:null,
  name:'Test',owner_id:null,owner_name:null,details:'',updated_at:ago(1)}
const c:Control={revision:1,installed_at:ago(3500),mode_since:ago(3000),last_scan:ago(60),
  settings:{mode:'automatic',intake:'open',collect:true,faq:true,invite:false,rate:75,location:'Test office',adIds:[]}}
const slot:Slot={id:'a',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',capacity:1,booked:1,autoInvite:true,paused:false}
const closed={...slot,id:'previous',start:'2099-12-27T06:00:00Z',paused:true}
const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const form='Drivers license : car\nOwn vehicle : yes\nType : small car\nNo previous delivery experience\nAvailability : part time\nEarliest start date: January 10th'
const applicant=(seconds:number,body:string,reply?:string):Turn=>({
  inbound_id:'sample-'+seconds,body,received:ago(seconds),reason:null,status:reply?'sent':null,
  sent_at:reply?ago(seconds-4):null,claimed:reply?ago(seconds-2):null,outbound_id:reply?'out-'+seconds:null,
  reply:reply??null,restricted:false,resolved:false,acknowledged:false,
})
function history(body:string) {
  return [{...applicant(180,body),reviewProof:'direct' as const},
    applicant(250,'Yes l have my own vehicles car and moto, l live at Rose Belle',licenceAndWork),
    applicant(380,'Interested in rider work',opening)]
}
function repeated() {
  const h=history('Yes a valid license\nPart time')
  h[0]=applicant(210,h[0].body,licencePrompt)
  h.unshift({...applicant(160,'Yes already mentioned'),reviewProof:'direct'})
  return h
}
function questionnaire() {
  const h=history('Yes')
  h[1]=applicant(250,form,formLicencePrompt)
  h[2]={...applicant(380,'Interested in rider work'),team:{form:true,delivered:true,id:'form',at:ago(360)}}
  return h
}
function act(h:Turn[],diary=[closed,slot]) {
  const turns=[{...h[0],reason:CHECKED,storedReason:CHECKED},...h.slice(1)]
  return contextualAction(a,turns,c,diary)
}
it.each([
  ['Yes a valid license\nPart time','part'],
  ['Yes l have both privately car and motorcycle driving license. I want à full time job.','full'],
  ['Yes I have both car and motorcycle driving licences. I prefer part-time work.','part'],
])('offers the current interview once for a paired answer · %#',(body,pref)=>{
  const h=history(body)
  expect(applicantFacts(h)).toEqual({home:'Rose Belle',licence:'valid',availability:pref,vehicle:'own'})
  const action=act(h)
  expect(action?.kind).toBe('answer')
  if (action?.kind!=='answer') throw Error('No invitation')
  expect(action.draft).toContain(pref+'-time')
  expect(acceptedWindow(body,licenceAndWork,[slot],c.settings.location)).toBeNull()
  expect(acceptedWindow('YES',action.draft,[slot],c.settings.location)?.slot.id).toBe(slot.id)
  expect(plan(a,h,c.settings,[closed,slot],undefined,c).draft).toBe(action.draft)
  expect(act(h,[closed])).toBeNull()
  expect(act(h,[])).toBeNull()
  h[0].reason=h[0].storedReason=FOLLOWUP
  expect(contextualAction(a,h,c,[slot],true)?.kind).toBe('answer')
  h[0].reason=h[0].storedReason=FOLLOWUP_HELD
  expect(contextualAction(a,h,c,[slot])).toBeNull()
})
it('uses a repeat only with an earlier verified declaration and a matching single question',()=>{
  const h=repeated()
  expect(act(h)).toMatchObject({kind:'answer',draft:expect.stringContaining('Reply YES')})
  h[1].body='I mentioned it'
  expect(act(h)).toBeNull()
  expect(act(history('Yes already mentioned'))).toBeNull()
})
it('asks for the missing town instead of guessing one from a form or treating yes as consent',()=>{
  const h=questionnaire()
  h[1].body+='\nAddress: Beau Bassin/Rose Hill'
  expect(applicantFacts(h)).toEqual({home:null,licence:'valid',vehicle:'own',availability:'part'})
  expect(act(h)).toMatchObject({kind:'answer',draft:'Thanks for confirming. Which town or village do you live in?'})
  expect(applicantFacts(h.slice(1)).licence).toBeNull()
  h[2].team!.delivered=false
  expect(act(h)).toBeNull()
})
it('keeps the questionnaire answers when the applicant clarifies their town next',()=>{
  const h=questionnaire()
  h[0]=applicant(180,'Yes','Thanks for confirming. Which town or village do you live in?')
  h.unshift(applicant(120,'Curepipe'))
  expect(applicantFacts(h)).toEqual({home:'Curepipe',licence:'valid',vehicle:'own',availability:'part'})
})
it('preserves a licence without turning a question into a work preference',()=>{
  const h=history('Yes valid driving licence.... What are you proposing?? For full time or part time')
  expect(applicantFacts(h)).toMatchObject({licence:'valid',availability:null})
  const action=act(h)
  expect(action).toMatchObject({kind:'answer',draft:expect.stringContaining('Rs 75 per successful customer delivery')})
  if (action?.kind==='answer') {
    expect(action.draft).toContain('Are you looking for full-time or part-time work?')
    expect(action.draft).not.toMatch(/interview|booked|licence/i)
  }
})
it.each(['Yes','Yes?','Yes a valid licence? Part time','No licence Part time','Yes a valid licence, part time if possible',
  'Yes a valid licence part time stop','Yes a valid licence part time, cancel my order','Yes a valid licence part time or full time',
  'I have both car and motorcycle driving licence.','I want full time', 'Yes my friend has a valid licence part time',
  'Yes a valid licence part time book it','Yes valid driving licence part time. Can I come tomorrow?'])('does not widen consent · %#',text=>{
  expect(licenceAnswer(licenceAndWork,text)).toBeNull()
  expect(licenceAnswer('Can you attend the interview?',text)).toBeNull()
})
it.each([{unsafeHistory:true},{restricted:true},{acknowledged:true},{team:{form:false,delivered:true,id:'staff',at:ago(150)}},
  {status:'unknown' as const},{reviewProof:undefined,recentExchange:true},{resolved:true},{verifiedIntakeQuote:true}])
('requires the original intake evidence, ownership and delivery state · %#',change=>{
  const h=repeated()
  Object.assign(h[0],change)
  expect(act(h)).toBeNull()
})

it('answers short hours questions paired with a registered greeting after rechecking both native messages',()=>{
  const h=(body:string):Turn[]=>[
    {...applicant(150,body),reviewProof:'registered',reason:CHECKED},
    applicant(161,'Hello! Can I get more info on this?'),
  ]
  const turns=h('Hours working plz?')
  const draft=contextualAction(a,turns,c,[])
  expect(draft?.kind).toBe('answer')
  expect(draft && 'draft' in draft && draft.draft).toContain('don’t have confirmed working hours')
  expect(contextualAction(a,[{...turns[0],reason:FOLLOWUP},turns[1]],c,[],true)?.kind).toBe('answer')
  for(const proof of ['direct','failed',undefined] as const) {
    expect(contextualAction(a,[{...turns[0],reviewProof:proof},turns[1]],c,[])).toBeNull()
  }
  expect(contextualAction(a,turns,{...c,settings:{...c.settings,faq:false}},[])).toBeNull()
  for (const body of ['Hours working plz? My order','I want to stop','My delivery?','Hours working plz? YES']) {
    expect(contextualAction(a,h(body),c,[])?.kind).not.toBe('answer')
  }
})
