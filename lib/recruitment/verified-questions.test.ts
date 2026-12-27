import { it, expect } from 'vitest'
import { jobQuestion } from './questions'
import { applicationReceipt } from './application'
import { acceptedWindow, invitation } from './invitations'
import { routineReply, reviewAfterReply } from './follow-up-replies'
import type { Settings, Slot } from './contract'

const settings:Settings={mode:'automatic',intake:'open',rate:75,collect:true,faq:true,invite:false,location:'Test venue',adIds:[]}
const facts={vehicle:null,home:null,licence:null,availability:null}
const slot:Slot={id:'a',start:'2099-12-28T06:00:00Z',end:'2099-12-28T08:00:00Z',capacity:0,booked:5,paused:false,autoInvite:true}
const day=new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',weekday:'long'}).format(new Date(slot.start))
const offer=applicationReceipt(false,'en',slot,settings.location)
const input={previous:offer,settings,diary:[slot],facts,acknowledged:true}
it('clarifies a proposed date and keeps a fresh consent target',()=>{
  const text='Can it be on Tuesday if possible\nYes\nCan attend on '+day+' at 10am'
  expect(acceptedWindow(text,offer,[slot],settings.location)).toBeNull()
  const reply=jobQuestion({...input,text})
  expect(reply).toContain('Please confirm')
  expect(reply).toContain(invitation(slot,settings.location,'en'))
  expect(acceptedWindow('yes',reply,[slot],settings.location)?.slot.id).toBe(slot.id)
  for (const other of [text+'?',text+' if possible',text+' cancel my order',text.replace('10am','10pm'),text.replace('10am','11am')])
    expect(jobQuestion({...input,text:other})).toBeNull()
  expect(jobQuestion({...input,text,diary:[{...slot,paused:true}]})).toBeNull()
})
it.each(['I will be at wrk','No. I cannot attend it, I work during the day',day+' I am busy can u schedule another day around 13hr00 thks'])('checks the diary instead of booking when unavailable · %s',text=>{
  expect(jobQuestion({...input,text})).toContain('Which day')
  expect(jobQuestion({...input,text,previous:''})).toBeNull()
  expect(jobQuestion({...input,text,booked:slot})).toBeNull()
  expect(jobQuestion({...input,text,settings:{...settings,faq:false}})).toBeNull()
})
it('answers a work pattern question after a separate licence response, without offering a shift',()=>{
  const prior={...input,acknowledged:false,previous:'Do you have a valid driving licence? Are you looking for full-time or part-time work?'}
  for(const text of ['Yes valid driving licence\nDetails of both full time n part time plz','Yes,private car and taxi\nInfo about full time and part time pls thanks']){
    const answer=jobQuestion({...prior,text})
    expect(answer).toContain('Rs 75')
    expect(answer).toContain('available shifts')
    expect(answer).not.toContain('driving licence?')
    expect(jobQuestion({...prior,text:'Cancel my order\n'+text})).toBeNull()
  }
  expect(jobQuestion({...prior,text:'That depends'})).toContain('Which hours')
  expect(jobQuestion({...prior,text:'That depends',previous:'Are you coming?'})).toBeNull()
})
it.each([['Concernig fuel'],['Ok','When can I start plz ?'],['Ok thanks for your reply','Wat about the average of delivery per day or week?']])('keeps staff review after acknowledging a question · %s',(...bodies:string[])=>{
  const ctx={settings,facts,acknowledged:false,previous:null,staffForm:true,hasNotes:false}
  const reply=routineReply({...ctx,bodies})
  expect(reply).toBeTruthy()
  expect(reviewAfterReply(reply!)).toContain('Confirm the working terms')
  expect(routineReply({...ctx,bodies:['Cancel my order',...bodies]})).toBeNull()
})
