import { afterEach, expect, it, vi } from 'vitest'
import { applicationReceipt } from './application'
import { acceptedWindow, offeredInterview } from './invitations'
import { plan, type RecordRow, type Turn } from './store'
import { intakeConfirmation, intakeFacts } from './intake'
import type { Settings, Slot } from './contract'
import { continuationQuestion } from './continuation-questions'
vi.mock('server-only',()=>({}))
vi.mock('@/lib/messenger/pg',()=>({}))

const applicant:RecordRow={id:'a',name:'Applicant',stage:'new',contact:'contact',channel:'whatsapp',business:'MBM',
  owner_id:null,owner_name:null,slot_id:null,details:'',updated_at:new Date()}
const window:Slot={id:'open',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',autoInvite:true,paused:false,booked:3,capacity:1}
const settings:Settings={mode:'automatic',adIds:[],intake:'open',collect:true,faq:true,invite:false,rate:75,location:'Venue'}
const facts={home:'Rose Hill',licence:'valid' as const,vehicle:'own' as const,availability:null}
const offer=applicationReceipt(true,'en',window,settings.location)
const turn=(body:string,seconds=10,reply?:string):Turn=>({
  body,inbound_id:'in-'+seconds,received:new Date(Date.now()-seconds*1000),acknowledged:false,restricted:false,
  reason:null,resolved:false,reply:reply??null,status:reply?'sent':null,claimed:reply?new Date(Date.now()-(seconds-1)*1000):null,
  sent_at:reply?new Date(Date.now()-(seconds-2)*1000):null,outbound_id:reply?'out-'+seconds:null,
})
function ask(text:string,previous:string,prior?:Turn) {
  const pending=[turn(text)], sent=turn('Previous response',30,previous)
  return {turns:[...pending,sent,...prior?[prior]:[]],previous:sent,pending,facts,settings,diary:[window]}
}
afterEach(()=>vi.useRealTimers())
it('explains applying for a certificate after attending without creating an appointment',()=>{
  const request=ask('Certificate of character need to apply',offer)
  const draft=continuationQuestion(request)?.draft
  expect(draft).toMatch(/attend the interview.*afterwards.*don’t send documents/)
  expect(draft).not.toMatch(/confirmed|Reply YES|upload/)
  expect(continuationQuestion({...request,diary:[]})).toBeNull()
})
it.each([['yes for the 3rd time','your own vehicle','vehicle'],['Yes, told u','a valid driving licence','licence']])(
  'treats %s only as an answer to the one missing question', (text,question,field)=>{
    const prompt='Thanks for the details. Do you have '+question+'?'
    expect(intakeConfirmation(prompt,text)).toHaveProperty(field)
    for (const context of [offer,prompt+' Are you available?', 'Which town or village do you live in?'])
      expect(intakeConfirmation(context,text)).toBeNull()
    for (const bad of [text+'?',text+' but not anymore',text+' cancel my order'])
      expect(intakeConfirmation(prompt,bad)).toBeNull()
    expect(acceptedWindow(text,offer,[window],settings.location)).toBeNull()
  })
it('does not infer a licence without a question or from a qualified answer',()=>{
  const text='Yes I do hold a valid one'
  expect(intakeFacts([{role:'applicant',text}]).licence).toBeNull()
  const prompt={role:'team' as const,text:'Do you have a valid driving licence?'}
  expect(intakeFacts([prompt,{role:'applicant',text}]).licence).toBe('valid')
  expect(intakeFacts([prompt,{role:'applicant',text:text+' but it expired'}]).licence).not.toBe('valid')
})
it('requires the full offer and preserved conversation for a scheduling question',()=>{
  const a=ask('Can I come on Tuesday at 10',offer)
  const answer=plan(applicant,a.turns,settings,[window])
  expect(answer).toMatchObject({automatic:true,reason:null,routine:true})
  expect(answer.draft).toContain('Monday')
  expect(answer.draft).not.toContain('Reply YES')
  for(const next of [{owner_id:'owner'},{stage:'withdrawn' as const},{details:'hold'},{slot_id:'booked'}])
    expect(plan({...applicant,...next},a.turns,settings,[window]).draft).not.toBe(answer.draft)
  for(const next of [{mode:'paused' as const},{intake:'closed' as const},{faq:false},{collect:false}])
    expect(continuationQuestion({...a,settings:{...settings,...next}})).toBeNull()
  for(const status of ['failed','unknown','sending'] as const) {
    a.previous.status=status
    expect(continuationQuestion(a)).toBeNull()
  }
})
it('offers the verified time with explicit consent and no guarantee of shifts',()=>{
  const a=ask("Part-time. I have a full-time job during the week, so I'm available on evenings and weekends.",
    'Thanks for the details. Are you looking for full-time or part-time work?')
  const draft=continuationQuestion(a)?.draft
  expect(draft).toContain('can’t confirm')
  expect(offeredInterview(draft!,[window],settings.location)?.slot).toBe(window)
  expect(continuationQuestion({...a,diary:[]})).toBeNull()
  expect(continuationQuestion({...a,facts:{...facts,licence:null}})).toBeNull()
  a.pending[0].body+=' Cancel my order.'
  expect(continuationQuestion(a)).toBeNull()
})
it('keeps a tentative follow-up unbooked and expires tomorrow in Mauritius',()=>{
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2099-12-27T13:00:00Z'))
  const a=ask('Thank you. Will try to make it tomorrow',
    'You can confirm right here in this chat tomorrow morning. I don’t have a verified phone number to share. We’ll check the available time when you reply. There’s no appointment booked yet.',
    turn('Can I come later?',60,'If that time doesn’t work, which other day would suit you?'))
  a.pending[0].acknowledged=true
  a.turns.push(turn('details',120,offer))
  expect(acceptedWindow(a.pending[0].body,offer,[window],settings.location)).toBeNull()
  expect(continuationQuestion(a)).toMatchObject({checkPrior:2,draft:expect.stringContaining('Reply YES')})
  vi.setSystemTime(new Date('2099-12-27T20:00:00Z'))
  expect(continuationQuestion(a)).toBeNull()
})
it('requires the earlier question for a brief follow-up and no unresolved attempt',()=>{
  const a=ask('Both','Which town do you live in, Vacoas or Quatre Bornes?')
  expect(continuationQuestion(a)?.draft).toContain('town or village')
  a.turns.push({...turn('old',90),status:'unknown'})
  expect(continuationQuestion(a)).toBeNull()
})
it('never guesses an ad or books an appointment from unconfirmed details',()=>{
  const first=turn('Hello! Can I get more info on this?',30)
  const next=turn('I have my own vehicle ,can I have an appointment, thanks.')
  const a={turns:[next,first],pending:[first,next],previous:null,facts,settings,diary:[window]}
  expect(continuationQuestion(a)).toBeNull()
  first.verifiedJobSource=true
  expect(continuationQuestion(a)?.draft).toContain('town or village')
  expect(continuationQuestion(a)?.draft).not.toMatch(/confirmed|Reply YES/)
})

it('continues an intact evening application with one question, no invitation',()=>{
  const fields=['Name: Example Applicant','Age: 28','Résidentiel area: Rose Hill','Contact number: 50000000',
    'Divine licence : car','Own véhicule: Yes','Type of véhicule: Toyota','Previous delivery expérience: 2yrs driver',
    'Currently employed: Yes','Availability: part time after 18hr','Earliest starting: any time'].join('\n')
  const source=turn('hello',90)
  source.team={id:'staff',at:new Date(Date.now()-65000),delivered:true,form:true}
  const a=ask(fields,'Thanks for asking about fuel. Our recruitment team needs to confirm this with you.',source)
  a.previous.body='Concernig fuel'
  const candidate={...a,facts:{...a.facts,licence:null}}
  expect(continuationQuestion(candidate)?.draft).toContain('valid driving licence?')
  a.pending[0].body=fields+'\nI also want a refund'
  expect(continuationQuestion(candidate)).toBeNull()
})
it('asks for missing information after an alternative work schedule, without promising it',()=>{
  const a=ask('Ok\nOk\nOtherwise frm 5 pm to 8 pm','I can note your availability, but I can’t guarantee those shift times.')
  expect(continuationQuestion(a)?.draft).toContain('can’t confirm those shift times')
  a.pending[0].body+=' if fuel is included'
  expect(continuationQuestion(a)).toBeNull()
})
