import { expect, it, vi } from 'vitest'
import { applicationReceipt } from './application'
import type { Settings, Slot } from './contract'
import { acceptedWindow, offeredInterview } from './invitations'
import { formLicencePrompt, licenceAndWork, licencePrompt } from './licence-answer'
import { attachmentHold, CHANNEL_HELD, CHANNEL_REVIEW, CHECKED, FOLLOWUP_HELD, maxWait, PRIVATE_HELD, PRIVATE_REVIEW } from './pending'
import { isLaterInterviewRequest, isTentativeVisit, privateAnswer } from './private-answer'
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

const hoursAnswer='Part time my free time from 08:00 to 12:00'
const hoursPrompt='Thanks for sharing your availability. The working hours haven’t been confirmed, so I can’t guarantee those shifts. Would you like to continue your rider application?'
const townCheck='Just to check, do you mean Rose Hill as your home town?'
const sent=(age:number,body:string,reply:string)=>turn(body,age,{status:'sent',reply,claimed:ago(age-5),sent_at:ago(age-10),outbound_id:'sent-'+age})
const followup=(body:string,previous:string,text:string)=>[
  turn(text,160,{privateProof:'text',reviewProof:'direct',reason:CHECKED}),sent(240,body,previous),
]
it('offers the next open visit only after the hours follow-up and a verified complete intake',()=>{
  const history=[...followup(hoursAnswer,hoursPrompt,'Sure'),
    sent(320,'Yes valid driving licence.... What are you proposing?? For full time or part time',
      'I don’t have confirmed working hours for full-time or part-time riders yet. Are you looking for full-time or part-time work?'),
    sent(450,'Yes car Curepipe',licenceAndWork),sent(580,'I want to apply as a rider',home)]
  const slots=[{...slot,paused:true},later]
  const draft=answer(history,applicant,slots)
  expect(offeredInterview(draft!,slots,settings.location)?.slot.id).toBe(later.id)
  expect(draft).not.toMatch(/interview is confirmed|booked|Curepipe|08:00|guarantee/i)
  expect(answer(history,applicant,[])).toBeUndefined()
  expect(answer(history,booked)).toBeUndefined()
  expect(answer(history.slice(0,2))).toContain('own vehicle?')
  history[0].reason=PRIVATE_REVIEW
  expect(privateAnswer(applicant,history,control,slots,true)?.draft).toBe(draft)
  history[2].reply=offer
  expect(privateAnswer(applicant,history,control,slots,true)).toBeNull()
})
it('keeps the confirmed home and asks only for the missing vehicle after RHill',()=>{
  const history=[...followup('RHill',townCheck,'Yes'),
    sent(320,'Have a valid driving license. Full time','Thanks for the details. Which town or village do you live in?')]
  expect(answer(history)).toBe('Thanks for confirming. Do you have your own vehicle?')
  history[0].reason=PRIVATE_REVIEW
  expect(privateAnswer(applicant,history,control,diary,true)?.draft).toBe('Thanks for confirming. Do you have your own vehicle?')
  history.push(sent(400,'I live in Curepipe',licenceAndWork))
  expect(privateAnswer(applicant,history,control,diary,true)).toBeNull()
})
it.each([[hoursAnswer,hoursPrompt,'Sure'],['R Hill',townCheck,'Yes']])('ties a short continuation to one verified question · %#',(body,question,yes)=>{
  const valid=()=>followup(body,question,yes)
  for(const text of [yes+'?',yes+' if possible','No','Ok',yes+' but not available',yes+'\nI want two','Stop'])
    expect(answer(followup(body,question,text))).toBeUndefined()
  expect(answer(followup('Something else',question,yes))).toBeUndefined()
  expect(answer(followup(body,'Could you come on Monday? '+question,yes))).toBeUndefined()
  for (const patch of [{reviewProof:undefined},{privateProof:undefined},{reviewProof:'failed'},{acknowledged:true}]) {
    const history=valid()
    Object.assign(history[0],patch)
    expect(answer(history)).toBeUndefined()
  }
  const extra=valid()
  extra.splice(1,0,turn('Sure',180))
  expect(answer(extra)).toBeUndefined()
})

it('clarifies a paired location and keeps two place names out of the reply',()=>{
  const text='Yes my own car. \nLive  in the south \nExample (-Other town)'
  expect(answer(exchange(home,text))).toContain('Which town or village should I use')
  expect(answer(exchange(home,text))).not.toMatch(/Example|Other town|Reply YES/)
  for (const other of ['My car is for sale','Yes my own car. \nLive  in the south \nExample (-Other town) but not interested',text+'?',text+' cancel']) {
    expect(answer(exchange(home,other))).toBeUndefined()
  }
})
it('answers a verified pay question split from application facts, without using facts to book',()=>{
  const split=(...parts:string[])=>{
    const turns=exchange(home,'Salary and working hours?',...parts)
    turns[0].reviewProof='registered'
    return turns
  }
  const h=split('I have my own car','I have a valid driving licence')
  expect(answer(h)).toMatch(/Rs 95.*don’t have confirmed working hours/)
  expect(answer(h)).not.toContain('Reply YES')
  h[0].reviewProof=undefined
  expect(answer(h)).toBeUndefined()
  for (const body of ['Yes','Stop','Need 2','My order','I have a car?','What time is the interview?','I have a car, but no licence']) {
    expect(answer(split('I have my own car',body))).toBeUndefined()
  }
})
it('keeps vehicle details after an invitation separate from consent and checks the same live slot again',()=>{
  const h=exchange(offer,'Yes','I own a car','And goods vehicle too')
  const text=answer(h)
  expect(text).toContain('No visit is booked yet')
  expect(offeredInterview(text!,diary,settings.location)?.slot.id).toBe(slot.id)
  expect(answer(h,applicant,[{...slot,paused:true},later])).toBeUndefined()
  expect(answer(exchange(offer,'Yes','I own a car','I cannot come'))).toBeUndefined()
  expect(answer(exchange(offer,'Yes'))).toBeUndefined()
})
it('answers both-work-pattern questions without choosing a preference or assuming a licence',()=>{
  const prior='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
  const pay=exchange(prior,'Yes I have everything','How much is the salary for part time','And full time')
  expect(answer(pay)).toMatch(/Rs 95.*don’t have a confirmed salary.*prefer/)
  expect(answer(pay,applicant,diary,{...control,settings:{...settings,faq:false}})).toBeUndefined()
  expect(answer(exchange(prior,'Hours for full time and part time please'))).toMatch(/don’t have confirmed working hours/)
  for(const suffix of ['My order','I want two','Yes','Stop','Book me']) {
    expect(answer(exchange(prior,'Hours for full time and part time please',suffix))).toBeUndefined()
  }
})

const retryOffer='Thanks for explaining. I can’t arrange a phone interview here. Here’s another date if it suits you.\n\n'+offer.split('\n\n')[1]
const tentative='Will try my best. 👍🏻'
const details='Already forward these details'
it('answers an alternative date request only for an exact open offer and an available later day',()=>{
  const h=exchange(offer,'Can i get another date?')
  const draft=answer(h)!
  expect(offeredInterview(draft,diary,settings.location)?.slot.id).toBe(later.id)
  expect(draft).not.toMatch(/interview is confirmed/)
  expect(answer(h,applicant,[{...slot,paused:true},later])).toBeUndefined()
  for (const next of [{...later,paused:true},{...later,autoInvite:false},
    {...later,start:'2099-12-28T11:00:00Z',end:'2099-12-28T12:00:00Z'}]) {
    expect(answer(h,applicant,[slot,next])).toContain('only interview date')
    expect(answer(h,applicant,[slot,next])).not.toContain('Reply YES')
  }
  expect(answer(exchange(offer.replace('Example office','Elsewhere'),'Can i get another date?'))).toBeUndefined()
})
it('does not turn a tentative answer into attendance or restart intake',()=>{
  const h=exchange(retryOffer,tentative)
  const draft=answer(h)!
  expect(acceptedWindow(tentative,retryOffer,diary,settings.location)).toBeNull()
  expect(draft).toContain('No visit has been booked')
  expect(acceptedWindow('YES',draft,diary,settings.location)?.slot.id).toBe(slot.id)
  expect(draft).not.toMatch(/vehicle|village|interview is confirmed/)
  expect(answer(h,applicant,[{...slot,paused:true},later])).toBeUndefined()
  expect(answer(exchange(home,tentative))).toBeUndefined()
  for(const suffix of ['?',' No',' I want two',' 🛑',' YES']) expect(answer(exchange(retryOffer,tentative+suffix))).toBeUndefined()
})
it('apologises for a repeated form without inventing facts or relying on unverified older history',()=>{
  const h=exchange(home,details)
  expect(answer(h)).toBeUndefined()
  h[1].body=tentative
  h.push(sent(840,'I work during the interview',retryOffer))
  const apology=answer(h)!
  expect(apology).toContain('Sorry for asking again')
  expect(apology).not.toMatch(/Reply YES|vehicle|village|received|confirmed/)
  h[0].reviewProof='direct'
  const draft=answer(h)!
  expect(draft).toContain('Sorry for asking again')
  expect(offeredInterview(draft,diary,settings.location)?.slot.id).toBe(slot.id)
  expect(answer(h,applicant,[{...slot,paused:true},later])).toBe(apology)
  h[1].reply=own
  expect(answer(h)).toBeUndefined()
})
it.each([[home,details],[retryOffer,tentative],[offer,'Can i get another date?']])('keeps private follow-up safeguards and duplicate checks · %#',(question,body)=>{
  const h=exchange(question,body)
  if (question===home) h[1].body=tentative
  const draft=answer(h)!
  expect(draft).toBeTruthy()
  expect(answer(h,booked)).toBeUndefined()
  expect(answer(h,applicant,diary,{...control,settings:{...settings,faq:false}})).toBeUndefined()
  expect(answer([{...h[0],privateProof:undefined},h[1]])).toBeUndefined()
  expect(answer([h[0],{...h[1],status:'unknown'}])).toBeUndefined()
  expect(answer([h[0],turn('Yes',200),h[1]])).toBeUndefined()
  h[0].reason=h[0].storedReason=PRIVATE_REVIEW
  expect(privateAnswer(applicant,h,control,diary,true)?.draft).toBe(draft)
  h.push(sent(860,'A previous message',draft))
  expect(privateAnswer(applicant,h,control,diary,true)).toBeNull()
})

it('recognises a tentative response to our invitation without reopening a paused slot',()=>{
  const paused=[{...slot,paused:true}]
  expect(isTentativeVisit(tentative,retryOffer,paused,settings.location)).toBe(true)
  expect(isTentativeVisit(tentative,home,diary,settings.location)).toBe(false)
  expect(isTentativeVisit('Yes',offer,diary,settings.location)).toBe(false)
  expect(isTentativeVisit(tentative,offer,diary,'Other office')).toBe(false)
  expect(answer(exchange(retryOffer,tentative),applicant,paused)).toBeUndefined()
})
it('checks both lines of a request for a later visit against the open calendar',()=>{
  const lines=['A bit later please','As I am not available in the time frame provided']
  const h=exchange(offer,...lines)
  expect(offeredInterview(answer(h)!,diary,settings.location)?.slot.id).toBe(later.id)
  expect(answer(h,applicant,[slot])).toBeUndefined()
  expect(answer(h,applicant,[later])).toBeUndefined()
  expect(answer(exchange(offer,...lines,'Yes'))).toBeUndefined()
  expect(answer(exchange(home,...lines))).toBeUndefined()
})
const afternoon={...slot,id:'pm',start:'2099-12-28T10:00:00Z',end:'2099-12-28T12:00:00Z'}
const bothTimes=[later,afternoon,slot]
it.each([
  ['A bit later please','As I am not available in the time frame provided'],
  ['A bit later please'],['Can I come later?'],['Could I attend in the afternoon?'],
  ['Do you have an afternoon slot?'],['Afternoon please'],['Is there a later time?'],
])('offers the same-day 14:00–16:00 window before a later date, without booking · %#',(...bodies)=>{
  expect(isLaterInterviewRequest(bodies,offer,bothTimes,settings.location)).toBe(true)
  expect(acceptedWindow(bodies.join('\n'),offer,bothTimes,settings.location)).toBeNull()
  const draft=answer(exchange(offer,...bodies),applicant,bothTimes)!
  expect(draft).toMatch(/No visit has been booked.*\n\n.*14:00–16:00/)
  expect(offeredInterview(draft,bothTimes,settings.location)?.slot.id).toBe(afternoon.id)
  expect(acceptedWindow('YES',draft,bothTimes,settings.location)?.slot.id).toBe(afternoon.id)
  expect(answer(exchange(offer,...bodies),booked,bothTimes)).toBeUndefined()
})
it('respects another day, paused alternatives, exact offers and previously declined times',()=>{
  for (const text of ['Can I get another date?', 'Could I have a different day?']) {
    expect(isLaterInterviewRequest([text],offer,bothTimes,settings.location)).toBe(false)
    const draft=answer(exchange(offer,text),applicant,bothTimes)!
    expect(offeredInterview(draft,bothTimes,settings.location)?.slot.id).toBe(later.id)
  }
  const request='A bit later please'
  const h=exchange(offer,request)
  for (const slots of [[slot,later,{...afternoon,paused:true}],[slot,later,{...afternoon,autoInvite:false}]]) {
    expect(offeredInterview(answer(h,applicant,slots)!,slots,settings.location)?.slot.id).toBe(later.id)
  }
  expect(isLaterInterviewRequest([request],home,bothTimes,settings.location)).toBe(false)
  expect(isLaterInterviewRequest([request],offer,bothTimes,'Another office')).toBe(false)
  expect(answer(exchange(offer,request,'Only if transport is free'),applicant,bothTimes)).toBeUndefined()
  expect(answer(exchange(offer,request,'Yes'),applicant,bothTimes)).toBeUndefined()
  expect(answer(exchange(offer,'Can I come later if I am free?'),applicant,bothTimes)).toBeUndefined()
  for (const refusal of ['I cannot attend in the afternoon','Afternoon is not possible','I can attend mornings only'])
    expect(answer([...h,sent(850,refusal,home)],applicant,bothTimes)).toBeUndefined()
  const old=applicationReceipt(false,'en',afternoon,settings.location)
  expect(answer([...h,sent(850,'Earlier request',old)],applicant,bothTimes)).toBeUndefined()
  expect(answer(h,applicant,bothTimes,{...control,settings:{...settings,faq:false}})).toBeUndefined()
})
it('leaves explicit certificate acceptance to booking and recognises the exact subsequent region question',()=>{
  const text="Yes. I don't have certificate of character. YES I WILL ATTEND"
  expect(answer(exchange(offer,text))).toBeUndefined()
  const booking=acceptedWindow(text,offer,diary,settings.location)!
  const prompt=withWorkRegionPrompt(booking.reply,'en')
  expect(prompt).toContain('afterwards.\n\nWhere would you prefer to work?')
  expect(answer(exchange(prompt,'North','West'),booked)).toContain('North, West')
  expect(answer(exchange(prompt.replace('afterwards.','beforehand.'),'North'),booked)).toBeUndefined()
  expect(answer(exchange(prompt,'North'),{...booked,slot_id:later.id})).toBeUndefined()
  expect(answer(exchange(home,text))).toBeUndefined()
  expect(answer(exchange(offer,text),booked)).toBeUndefined()
  expect(answer(exchange(offer,text+' but not sure'))).toBeUndefined()
})
it('distinguishes applicant preferences from confirmed shifts and licence status',()=>{
  const hours='I don’t have confirmed working hours for full-time or part-time riders yet. Which days and times would suit you?'
  const availability='Ok so part time after 18 pm \nAnd weekend free'
  const work='Thanks for getting in touch about rider recruitment. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
  const option=answer(exchange(hours,availability))!
  expect(option).toMatch(/after 6 pm.*weekends.*Saturday.*Sunday.*8 am to noon.*afternoon/)
  expect(option).not.toMatch(/booked|interview|confirmed shift/i)
  expect(answer(exchange(option,'Both mornings'))).toContain('preferred days')
  expect(answer(exchange(option,'Sunday'))).toContain('8 am to noon')
  expect(answer(followup(availability,hoursPrompt,'Sure'))).toContain('own vehicle?')
  expect(answer(exchange(work,"I'm looking for part timer"))).toMatch(/prefer part-time work.*valid driving licence\?$/)
  expect(answer(exchange(hours,availability+' and uniform?'))).toBeUndefined()
  expect(answer(exchange(work,"I'm looking for part timer", 'Book me'))).toBeUndefined()
})
it('requires interview context before offering calendar information after a contact answer',()=>{
  const prior='You can reach our recruitment team right here in this chat. I don’t have a verified phone number to share. I’ve noted your request for the team.'
  const h=exchange(prior,'Can I come earlier like 8am')
  expect(answer(h)).toBeUndefined()
  h.push(sent(840,'I work during the interview',offer))
  expect(answer(h)).toBeUndefined()
  h[0].reviewProof='direct'
  expect(answer(h)).toContain('10:00–12:00')
  expect(answer(h)).not.toMatch(/8am|Reply YES|booked/)
  h.pop()
  h[0].reviewProof=undefined
  h[1].body='Can I call you about my interview?'
  expect(answer(h)).toContain('10:00–12:00')
})

it.each([
  ['Yes i lived in port louis',/live in now/],
  ['Yes. Flacq and Quatre cocos',/two places/],
  ['Yes\nP Magnien',/full name of your home/],
  ['Yes i have my own car\nQborne',/full name of your home/],
] as const)('asks for a single current home without using an abbreviation as a fact · %#',(text,match)=>{
  const history=exchange(home,...text.split('\n'))
  expect(answer(history)).toMatch(match)
  expect(answer(history)).not.toMatch(/booked|Reply YES|confirmed for/)
  expect(answer([{...history[0],privateProof:undefined},...history.slice(1)])).toBeUndefined()
  expect(answer(exchange(home,text+' but cancel my order'))).toBeUndefined()
})
it('answers a later-month question with current morality guidance and no booking',()=>{
  const text='I need to get my morality certificate first. Can i schedule the meeting in january?'
  const ask=exchange(offer,text)
  expect(answer(ask)).toMatch(/apply for your Certificate.*afterwards.*January.*Nothing has been booked/)
  expect(answer(ask,applicant,[...diary,{...slot,id:'jan',start:'2100-01-03T06:00:00Z',end:'2100-01-03T08:00:00Z'}])).toMatch(/January 2100/)
  expect(answer(exchange(offer,text+' Do not contact me'))).toBeUndefined()
  expect(answer(exchange(home,text))).toBeUndefined()
})

it('continues a verified split application without asking again for the same work preference',()=>{
  const sent=(age:number,body:string,reply:string)=>turn(body,age,{status:'sent',reply,claimed:ago(age-1),sent_at:ago(age-4),outbound_id:String(age)})
  const history=[
    turn('Am from Rosehill',100,{reviewProof:'registered',privateProof:'text'}),
    turn('Yes I hv my own vehicle',120),sent(220,'Full time',home),
    turn('Yes I have my driving license',226),
    sent(330,'Am from Rosehill','Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'),
    turn('Yes I do hv',338),sent(600,'Hello! Can I get more info on this?','Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?')]
  expect(answer(history)).toMatch(/invited to a rider interview.*\n[\s\S]*Reply YES/)
  expect(answer(history,applicant,[])??'').not.toMatch(/Reply YES/)
  expect(answer(history.map((x,i)=>i===3 ? {...x,body:'No licence'}:x))).not.toEqual(answer(history))
  expect(answer(history.map((x,i)=>i===5 ? {...x,body:'stop'}:x))).toBeUndefined()
})

it('only uses a separately rechecked invitation after a request for a contact number',()=>{
  const contact='You can reach our recruitment team right here in this chat. I don’t have a verified phone number to share. I’ve noted your request for the team.'
  const h=exchange(contact,'Can I come earlier like 8am')
  h[1].body='Give me a contact number'
  h.push(sent(840,'Yes I have a driving licence',offer))
  expect(answer(h)).toBeUndefined()
  h[0].contactAfterOffer=true
  expect(answer(h)).toContain('10:00–12:00')
  h[2].reply='A different question'
  expect(answer(h)).toBeUndefined()
})
it('quotes the calendar on a relative-day request without interpreting it as acceptance',()=>{
  const previous='The interview calendar shows Tuesday, 29 December 2026, 10:00–12:00 (Mauritius time). I can’t arrange a different time here.'
  const h=exchange(previous,'Ok for tomorrow around 10r30')
  expect(answer(h)).toMatch(/No visit has been booked.*2099/)
  expect(answer(h)).not.toMatch(/2026|Reply YES/)
  for(const body of ['Ok for tomorrow around 10r30 but cancel','My order tomorrow around 10r30','Tomorrow','OK for tomorrow around 25:30']) {
    expect(answer(exchange(previous,body))).toBeUndefined()
  }
})

const weekendContinue='Thanks, I’ve noted your preferred days and times for part-time deliveries. These are preferences. Would you like to continue your rider application?'
const weekendTimes='Thanks for letting us know you’re free after 6 pm and on weekends. I can’t promise evening shifts. For part-time deliveries, which days suit you, Saturday, Sunday or both? Would you prefer 8 am to noon or the afternoon?'
function weekendRole() {
  return [
    turn('Can I have more details on the job',120,{privateProof:'text',reviewProof:'registered',reason:CHECKED}),
    turn('Yes driver',124),
    sent(3854,'Both mornings',weekendContinue),
    sent(4010,'Part time after 6 pm and weekends free',weekendTimes),
    sent(4100,'I have a valid driving licence','I don’t have confirmed working hours for full-time or part-time riders yet. Which days and times would suit you?'),
    sent(4200,'Yes car Curepipe',licenceAndWork),
    sent(4300,'Hello! Can I get more info on this?',home),
  ]
}
it('answers the two-part driver enquiry and offers only a current interview after complete verified intake',()=>{
  const h=weekendRole()
  const windows=[{...slot,paused:true},later]
  const reply=privateAnswer(applicant,h,control,windows)!
  expect(reply.count).toBe(2)
  expect(reply.draft).toMatch(/Riders deliver parcels to customers.*with your own vehicle.*Rs 95 per successful customer delivery.*collection details at the interview/)
  expect(reply.draft).not.toMatch(/Curepipe|shift|salary|interview is confirmed|booked/)
  expect(offeredInterview(reply.draft,windows,settings.location)?.slot.id).toBe(later.id)
  expect(acceptedWindow(h[1].body,reply.draft,windows,settings.location)).toBeNull()
  expect(acceptedWindow('YES',reply.draft,windows,settings.location)?.slot.id).toBe(later.id)
  expect(privateAnswer(applicant,h,control,windows,true)).toBeNull()
  h[0].reason=PRIVATE_REVIEW
  expect(privateAnswer(applicant,h,control,windows,true)?.draft).toBe(reply.draft)
  expect(privateAnswer(applicant,h,control,[],true)?.draft).not.toMatch(/invited|reply YES/i)
  h[2].reply='Can you make Monday?'
  expect(privateAnswer(applicant,h,control,windows,true)).toBeNull()
})
it('never treats a driver enquiry as proof of ownership or a licence',()=>{
  const h=weekendRole()
  expect(answer(h.slice(0,4))).toMatch(/Do you have your own vehicle\?$/)
  h[0].reviewProof=undefined
  const draft=answer(h)!
  expect(draft).toMatch(/deliver parcels.*own vehicle\?$/)
  expect(draft).not.toMatch(/invited|confirming your vehicle|reply YES/i)
  h[0].reviewProof='direct'
  const noSlot=answer(h,applicant,[{...slot,autoInvite:false}])!
  expect(noSlot).toContain('parcel collection')
  expect(noSlot).not.toContain('Reply YES')
  expect(answer(h,applicant,[],{...control,settings:{...settings,rate:0}})).not.toMatch(/Rs|salary/)
})
it('protects opt-outs, other prompts, stale replies and uncertain sends in a driver enquiry',()=>{
  const h=weekendRole()
  expect(answer(h,booked)).toBeUndefined()
  expect(answer(h,{...applicant,owner_name:'Team'})).toBeUndefined()
  expect(answer(h,{...applicant,channel:'messenger'})).toBeUndefined()
  expect(answer(h,applicant,diary,{...control,settings:{...settings,faq:false}})).toBeUndefined()
  for (const patch of [{body:'Can I have more details on the job and my order?'},{body:'Stop'},
    {acknowledged:true},{privateProof:undefined},{reviewProof:'failed'},{restricted:true},{received:ago(125)}]) {
    const changed=weekendRole()
    Object.assign(changed[0],patch)
    expect(answer(changed)).toBeUndefined()
  }
  for (const patch of [{status:'unknown'},{claimed:null},{sent_at:ago(122)},{reply:offer},{reply:weekendContinue+' Can you come?'}]) {
    const changed=weekendRole()
    Object.assign(changed[2],patch)
    expect(answer(changed)).toBeUndefined()
  }
  for (const body of ['No driver','Yes driver?','Yes driver. Cancel','Yes driver, but not interested','Yes driver Monday']) {
    const changed=weekendRole()
    changed[1].body=body
    expect(answer(changed)).toBeUndefined()
  }
})

it.each([
  ['Hi, I’m still interested in the rider job',/following up/],
  ['Can I have more details on the job?',/Riders deliver parcels.*Rs 95 per successful customer delivery/],
  ['Are there any interview slots available?',/interview calendar shows.*Mauritius time/],
] as const)('resumes the verified intake question after a fresh standalone enquiry: %s',(body,response)=>{
  vi.stubEnv('BUILD_AT',ago(180).toISOString())
  try {
    const history=exchange(own,body)
    const reply=answer(history)
    expect(reply).toMatch(response)
    expect(reply).toMatch(/Do you have your own vehicle\?$/)
    expect(reply).not.toMatch(/Reply YES|you're invited|interview is confirmed/i)
    expect(answer(history,{...applicant,owner_id:'manager'})).toBeUndefined()
    history[0].privateProof=undefined
    expect(answer(history)).toBeUndefined()
  } finally {vi.unstubAllEnvs()}
})

it('leaves unverified, mixed and older enquiries alone and skips unavailable interviews',()=>{
  vi.stubEnv('BUILD_AT',ago(180).toISOString())
  try {
    const history=exchange(own,'Are there any interview slots available?')
    expect(answer(history,applicant,[{...slot,paused:true}])).toContain('don’t have another published')
    expect(answer(exchange(own,'More details please. Cancel my order'))).toBeUndefined()
    expect(answer(exchange(own,'More details please. Stop'))).toBeUndefined()
    expect(answer(exchange(own,'More details please','yes'))).toBeUndefined()
    vi.stubEnv('BUILD_AT',ago(60).toISOString())
    expect(answer(history)).toBeUndefined()
  } finally {vi.unstubAllEnvs()}
})

const weekendPeriod='Would you prefer 8 am to noon or the afternoon for those deliveries?'
const weekendChoice=()=>sent(320,'Part time after 6 pm and weekends free',weekendTimes)
it('continues after a verified day and period selected together or in two steps, never as consent to a visit',()=>{
  for (const day of ['Sunday afternoon','Both mornings','Saturday and Sunday afternoons']) {
    const history=[...followup(day,weekendContinue,'Sure!'),weekendChoice()]
    expect(answer(history)).toBe('Thanks for confirming. Do you have your own vehicle?')
    expect(answer(history.slice(0,2))).toBeUndefined()
    expect(answer(history,booked)).toBeUndefined()
  }
  const history=[...followup('Saturday',weekendPeriod,'Morning'),weekendChoice()]
  expect(answer(history)).toBe(weekendContinue)
  const complete=[...followup('Morning',weekendContinue,'Yes'),sent(320,'Saturday',weekendPeriod),sent(410,'Part time after 6 pm and weekends free',weekendTimes)]
  expect(answer(complete)).toBe('Thanks for confirming. Do you have your own vehicle?')
  complete[2].body='Maybe'
  expect(answer(complete)).toBeUndefined()
  for (const text of ['Yes','Morning?','morning cancel my order','Tomorrow','I cannot','Monday morning']) {
    history[0].body=text
    expect(answer(history)).toBeUndefined()
  }
})
it('requires the exact verified shift question and proof before continuing a routine availability answer',()=>{
  const hours='I don’t have confirmed working hours for full-time or part-time riders yet. Which days and times would suit you?'
  const history=followup('What are the working hours?',hours,'Sat & Sun mornings')
  expect(answer(history)).toBe('Thanks for sharing your availability. Do you have your own vehicle?')
  const askTimes=answer(followup('What are the working hours?',hours,'Saturday'))!
  expect(askTimes).toContain('08:00')
  const separate=[...followup('Saturday',askTimes,'Afternoon'),sent(340,'What are the working hours?',hours)]
  expect(answer(separate)).toBe(answer(history))
  expect(answer([{...separate[0],body:'Sunday morning'},...separate.slice(1)])).toBeUndefined()
  const askDay=answer(followup('What are the working hours?',hours,'Afternoon'))!
  expect(askDay).toContain('Which days')
  expect(answer([...followup('Afternoon',askDay,'Sat & Sun'),sent(340,'What are the working hours?',hours)])).toBe(answer(history))
  separate[2].reply='What date works for you?'
  expect(answer(separate)).toBeUndefined()
  for (const text of ['Yes','Sunday?','Sunday morning, order','Sunday morning and I cannot','book me Sunday afternoon']) {
    expect(answer(followup('What are the working hours?',hours,text))).toBeUndefined()
  }
  expect(answer(history,booked)).toBeUndefined()
  expect(answer(history,applicant,diary,{...control,settings:{...settings,faq:false}})).toBeUndefined()
  expect(answer([...history,sent(400,'Can I come to interview?',offer)])).toBeUndefined()
  expect(answer([{...history[0],reviewProof:undefined},history[1]])).toBeUndefined()
  expect(answer([history[0],{...history[1],acknowledged:true}])).toBeUndefined()
})
