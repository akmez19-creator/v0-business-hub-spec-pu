import { expect, it, vi } from 'vitest'
import { applicationReceipt } from './application'
import type { Settings, Slot } from './contract'
import { acceptedWindow, offeredInterview } from './invitations'
import { formLicencePrompt, licenceAndWork, licencePrompt } from './licence-answer'
import { attachmentHold, CHANNEL_HELD, CHANNEL_REVIEW, CHECKED, FOLLOWUP_HELD, maxWait, PRIVATE_HELD, PRIVATE_REVIEW } from './pending'
import { privateAnswer } from './private-answer'
import type { Control, RecordRow, Turn } from './store'
import { isWorkRegionAcknowledgement, withWorkRegionPrompt } from './work-regions'

vi.mock('server-only',()=>({}))

// Synthetic inputs after channel verification. No database or message sender.
const ago=(seconds:number)=>new Date(Date.now()-seconds*1000)
const applicant:RecordRow={id:'test',name:'Example',business:'MBM',contact:'example',channel:'whatsapp',
  stage:'new',slot_id:null,details:'',owner_id:null,owner_name:null,updated_at:ago(60)}
const settings:Settings={mode:'automatic',intake:'open',collect:true,faq:true,invite:false,
  location:'Example office',rate:95,adIds:[]}
const control:Control={settings,revision:2,installed_at:ago(8000),mode_since:ago(6000),last_scan:ago(120)}
const slot:Slot={id:'one',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',autoInvite:true,
  capacity:1,booked:5,paused:false}
const later={...slot,id:'two',start:'2099-12-29T06:00:00Z',end:'2099-12-29T08:00:00Z'}
const diary=[slot,later]
const booked:RecordRow={...applicant,stage:'scheduled',slot_id:slot.id}
const offer=applicationReceipt(false,'en',slot,settings.location)
const confirmed=withWorkRegionPrompt(acceptedWindow('YES',offer,diary,settings.location)!.reply,'en')
const own='Thanks for the details. Do you have your own vehicle?'
const home=own+' Which town or village do you live in?'
const shift='I understand you’d like to know the part-time hours before applying. I don’t have a confirmed shift time to share yet. You’re welcome to check back here before deciding.'

function turn(body:string,age:number,extra:Partial<Turn>={}):Turn {
  return {inbound_id:'in-'+age,body,received:ago(age),status:null,reason:null,reply:null,claimed:null,sent_at:null,
    outbound_id:null,acknowledged:false,restricted:false,resolved:false,...extra}
}
function exchange(previous:string,...texts:string[]) {
  const history=texts.reverse().map((body,i)=>turn(body,120+i*30))
  history[0].privateProof='text'
  history.push(turn('I want to apply for a rider job',700,{status:'sent',reply:previous,outbound_id:'out',
    claimed:ago(680),sent_at:ago(675)}))
  return history
}
function form() {
  return turn('I want to apply for a rider job',900,{team:{id:'staff',at:ago(800),form:true,delivered:true}})
}
const answer=(turns:Turn[],a=applicant,slots=diary,c=control)=>privateAnswer(a,turns,c,slots)?.draft

it.each([
  [home,'R Hill',/Rose Hill.*home town/],
  [home,'Yes I hv my own car am from Rosehill',/valid driving licence.*full-time or part-time/],
  ['Avez-vous votre propre véhicule ? Dans quelle ville ou quel village habitez-vous ?','A Beau Bassin oui j’ai un SUV',/permis de conduire valide/],
  [home,'Floreal Curepipe oui j’ai une moto',/Floréal ou à Curepipe/],
  [licenceAndWork,'Yea',/prefer full-time or part-time/],
  [licencePrompt,'Yes ofc',/own vehicle/],
  [licenceAndWork,'Part time my free time from 08:00 to 12:00',/can’t guarantee those shifts/],
] as const)('continues the exact intake prompt without inventing facts · %#',(previous,text,pattern)=>{
  const draft=answer(exchange(previous,text))
  expect(draft).toMatch(pattern)
  expect(draft).not.toMatch(/invited|interview is confirmed|you qualify|you are hired/i)
})
it('requires the specific licence prompt and verified prior questionnaire before an invitation',()=>{
  const history=exchange(formLicencePrompt,'Yess')
  history[1].body='Locality: Curepipe\nDL: Car\nOwn car\nAvl: Part time'
  expect(answer(history)).toBeUndefined()
  history.push(form())
  const draft=answer(history)!
  expect(offeredInterview(draft,diary,settings.location)?.slot.id).toBe(slot.id)
  expect(draft).not.toMatch(/interview is confirmed|Curepipe/)
  expect(answer(history,applicant,[])).toBeUndefined()
  expect(answer(history,booked)).toBeUndefined()
  history[0].body='Yes but only a learner licence'
  expect(answer(history)).toBeUndefined()
})
it('allows the open interview after an original completed staff form, never an earlier or second offer',()=>{
  const text='Residential area: Curepipe\nDriving Licence: Yes (car)\nOwn vehicle: Yes\nType of vehicle: Car\nAvailability: Yes part time'
  const history=[turn(text,120,{privateProof:'text',reviewProof:'direct'}),form()]
  const slots=[{...slot,paused:true},later]
  const draft=answer(history,applicant,slots)
  expect(draft).toContain('part-time work')
  expect(offeredInterview(draft!,slots,settings.location)?.slot.id).toBe(later.id)
  expect(draft).not.toMatch(/team will review|Curepipe|interview is confirmed/i)
  expect(answer(history,applicant,[])).toBeUndefined()
  history[0].acknowledged=true
  expect(answer(history)??'').not.toMatch(/reply yes/i)
  history[0].acknowledged=false
  history[1].team!.delivered=false
  expect(answer(history)).toBeUndefined()
})
it('keeps a polite closing separate from an affirmative or a request to change a visit',()=>{
  const prior='Thanks for letting me know. We don’t have a confirmed interview date available.'
  expect(answer(exchange(prior,'Thanks anyway'))).toContain('Nothing has been booked')
  const request='The next interview window is next Tuesday. Are you still interested?'
  for(const texts of [['Yes'],['Ok','Yes'],['Yes','Yes'],['No thanks'],['Cancel my visit']])
    expect(answer(exchange(request,...texts))).toBeUndefined()
  expect(answer(exchange('Thanks for your order','Thank you'))).toBeUndefined()
})
it('preserves explicit acceptance for the booking path, and offers only an open alternative after refusal',()=>{
  for (const text of ['YES','Yes 👍🏻','Yes I can attend','Oui','Wi','Yes if my licence arrives','Yes?','No?'])
    expect(answer(exchange(offer,text))).toBeUndefined()
  expect(answer(exchange(offer,'Ok','Yes'))).toBeUndefined()
  const history=exchange(offer,'No')
  const draft=answer(history)
  expect(offeredInterview(draft!,diary,settings.location)?.slot.id).toBe(later.id)
  expect(draft).not.toContain('interview is confirmed')
  for(const next of [{...later,paused:true},{...later,autoInvite:false}])
    expect(answer(history,applicant,[slot,next])??'').not.toMatch(/reply yes/i)
  expect(answer(history,booked)).toBeUndefined()
  expect(answer(exchange(offer,'Yes I can'))??'').not.toMatch(/interview is confirmed/i)
})
it('records a work preference only after the matching scheduled confirmation and leaves the booking untouched',()=>{
  const history=exchange(confirmed,'North','West')
  const original=structuredClone({booked,history,diary})
  const response=answer(history,booked)
  expect(response).toContain('North, West')
  expect(isWorkRegionAcknowledgement(response!)).toBe(true)
  expect({booked,history,diary}).toEqual(original)
  expect(answer(history)).toBeUndefined()
  expect(answer(history,{...booked,slot_id:later.id})).toBeUndefined()
  expect(answer(history,booked,[{...slot,paused:true}])).toBe(response)
  expect(answer(history,booked,[])).toBeUndefined()
  expect(answer(exchange(confirmed,'I live in the West'),booked)).toBeUndefined()
  expect(answer(exchange(confirmed,'North','Cancel my order'),booked)).toBeUndefined()
  expect(answer(exchange(response!,'Ok and rate per delivery'),booked)).toContain('Rs 95 per successful customer delivery')
  expect(answer(exchange(response!,'Yes'),booked)).toBeUndefined()
})
it.each([
  [own,['Yess','What kind of delivery'],/deliver parcels/],
  [own,['Yes my private car.','Is it foodstuff or ordered parcel delivery.'],/deliver parcels/],
  [licencePrompt,['Yes','What you mean by successful customer delivery pls'],/customer has received the parcel.*Rs 95/],
  [shift,['Okay','If ever you know the time Can you plz reach out to me'],/working hours are still unconfirmed/],
  [offer,['On Wednesday is it possible?','Or tomorrow afternoon'],/10:00–12:00/],
  [offer,['I dnt hv morality yet'],/Certificate of Character/],
] as const)('uses all the verified lines for an answer without implying attendance · %#',(previous,texts,pattern)=>{
  const history=exchange(previous,...texts)
  const draft=answer(history)
  expect(draft).toMatch(pattern)
  expect(draft).not.toMatch(/reply yes|interview is confirmed/i)
  expect(answer(history,applicant,diary,{...control,settings:{...settings,faq:false}})).toBeUndefined()
  expect(answer(exchange(previous,'I want two',...texts))).toBeUndefined()
})
it('uses an independently verified file only to request a written response',()=>{
  const history=exchange(licencePrompt,'Sample.pdf')
  Object.assign(history[0],{reason:attachmentHold,privateProof:'file'})
  expect(answer(history)).toMatch(/type your answer/i)
  expect(answer(history)).not.toMatch(/Sample|invited|confirmed|.pdf/i)
  expect(answer(history,booked)).toBeUndefined()
  history[0].channelProof='attachment'
  expect(answer(history)).toBeUndefined()
  history[0].channelProof=undefined
  history[0].privateProof=undefined
  expect(answer(history)).toBeUndefined()
})
it('reconstructs the same answer only on the dedicated queue and never repeats a sent draft',()=>{
  const history=exchange(own,'Yess','What kind of delivery')
  const draft=answer(history)
  expect(draft).toContain('deliver parcels')
  for(const reason of [null,CHECKED,FOLLOWUP_HELD,CHANNEL_HELD,attachmentHold]) {
    history[0].reason=history[0].storedReason=reason
    expect(answer(history)).toBe(draft)
    expect(privateAnswer(applicant,history,control,diary,true)).toBeNull()
  }
  history[0].reason=history[0].storedReason=PRIVATE_REVIEW
  const before=structuredClone(history)
  expect(answer(history)).toBeUndefined()
  const next=privateAnswer(applicant,history,control,diary,true)
  expect(next?.draft).toBe(draft)
  expect(next?.count).toBe(2)
  expect(history).toEqual(before)
  history.push(turn('Earlier question',950,{status:'sent',reply:draft,claimed:ago(910),outbound_id:'older',sent_at:ago(900)}))
  expect(privateAnswer(applicant,history,control,diary,true)).toBeNull()
})
it('checks eligibility for the whole group even when native evidence is available',()=>{
  const valid=()=>exchange(own,'Yess','What kind of delivery')
  for (const override of [{stage:'withdrawn'},{stage:'declined'},{stage:'hired'},{stage:'shortlisted'},
    {owner_id:'someone'},{owner_name:'someone'},{details:'manual'},{contact:null},{channel:'manual'},
    {slot_id:slot.id},{stage:'scheduled',slot_id:null}] as const)
    expect(answer(valid(),{...applicant,...override})).toBeUndefined()
  for (const patch of [{collect:false},{intake:'waitlist'},{intake:'closed'},{mode:'drafts'},{mode:'paused'}] as const)
    expect(answer(valid(),applicant,diary,{...control,settings:{...settings,...patch}})).toBeUndefined()
  for (const patch of [{privateProof:undefined},{received:ago(-10)},{received:ago(maxWait/1000+10)},
    {reason:PRIVATE_HELD},{reason:CHANNEL_REVIEW},{storedReason:CHECKED},{status:'unknown'},{status:'sending'},
    {status:'failed'},{claimed:ago(5)},{sent_at:ago(5)},{outbound_id:'out'},{reply:'draft'}]) {
    const history=valid()
    Object.assign(history[0],patch)
    expect(answer(history)).toBeUndefined()
  }
  for (const patch of [{reviewProof:'failed'},{restricted:true},{resolved:true},{unsafeHistory:true},
    {received:control.mode_since},{body:'Not interested'},{body:'Stop'},{body:'I want 2'},{body:'Talk to an agent'},
    {body:'Cancel my order'},{body:'Do not reply'},{team:{form:false,delivered:true}}]) {
    const history=valid()
    Object.assign(history[1],patch)
    expect(answer(history)).toBeUndefined()
  }
})
it('handles previously verified forms with abbreviated labels and no personal details in the invitation',()=>{
  const history=exchange(formLicencePrompt,'Yess ofc')
  history[1].body='Add: Rose Hill\nPh: 51111111\nDL: Private car license\nOwn car\nAvl: Part time\nEarliest str dte: anytime'
  history.push(form())
  expect(answer(history)).toContain('Reply YES')
  expect(answer(history)).not.toMatch(/51111111|Rose Hill|interview is confirmed/)
  history[1].body+='\nActually I do not have a licence'
  expect(answer(history)).toBeUndefined()
})
it('reuses the approved questions only when every line belongs to the application',()=>{
  expect(answer(exchange(own,'What does the job involve?','What documents should I bring?'))).toMatch(/Certificate of Character/)
  expect(answer(exchange(own,'Who pays for fuel?'))).toMatch(/confirmed details about fuel/)
  expect(answer(exchange(own,'Quel est le salaire ?'))).toMatch(/95/)
  for (const text of ['Where is it?','what time','When is the interview? What about my order?', 'Yes?','Address','Map','Who pays for fuel?\nYES'])
    expect(answer(exchange(own,text))).toBeUndefined()
})
it('answers a complete employment question in multiple bubbles, with no fixed shift or salary promise',()=>{
  const prior='I can’t confirm whether this number accepts calls. You can ask your questions about the rider role right here.'
  const exchangeWith=(...extra:string[])=>exchange(prior,'Okay i need to know the conditions','About salary?','And working hours for part timer?',...extra)
  expect(answer(exchangeWith())).toMatch(/Rs 95.*don’t have confirmed working hours.*Which days/)
  for(const x of ['Yes','What about my order?','Stop','I have a complaint','Move my interview']) expect(answer(exchangeWith(x))).toBeUndefined()
})
it('clarifies home rather than guessing from a region or relative location',()=>{
  for (const value of ['Same town','my own car. live in the north village area'])
    expect(answer(exchange(home,value))).toMatch(/town or village/)
  expect(answer(exchange(offer,'Same town'))).toBeUndefined()
})
