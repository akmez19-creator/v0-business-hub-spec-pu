import { expect, it } from 'vitest'
import { applicationReceipt } from './application'
import { acceptedWindow, invitation } from './invitations'
import { jobQuestion } from './questions'
import { termsAcknowledgement } from './terms'
import { plan, type RecordRow, type Turn } from './store'
import type { Settings, Slot } from './contract'

const settings: Settings = {
  mode:'automatic', intake:'open', faq:true, collect:true, invite:true, rate:75,
  location:'Made By Moris Office, La Marie\nhttps://example.org/location', adIds:[],
}
const slot: Slot = {id:'A', start:'2099-12-28T06:00:00Z', end:'2099-12-28T08:00:00Z', capacity:0, booked:12, paused:false, autoInvite:true}
const offer=applicationReceipt(false,'en',slot,settings.location)
const input={settings, previous:offer, diary:[slot], acknowledged:true, facts:{vehicle:null, licence:null, home:null, availability:null}}
const venue='Kindly let me kwn the place where the interview is being carried out'
const question='At 1.30 is that possible'
const distance='La marie is too far??\nYou don’t have any other branche\nI live in the nord'
const volume='How much delivery will you give per day?'

function proposed(bodies:string[],previous:string=offer) {
  const received=(i:number)=>new Date(Date.now()-i*2000)
  const row:RecordRow={id:'test',business:'MBM',channel:'whatsapp',name:'Applicant',details:'',contact:'test',
    stage:'new',slot_id:null,owner_id:null,owner_name:null,updated_at:received(1)}
  const turns:Turn[]=bodies.slice().reverse().map((body,i)=>({
    body,inbound_id:'in'+i,received:received(i+1),status:null,sent_at:null,reply:null,outbound_id:null,
    acknowledged:previous===offer,restricted:false,reason:null,resolved:false,claimed:null,
  }))
  turns.push({...turns[0],body:'Interested',inbound_id:'first',received:received(20),sent_at:received(19),claimed:received(19),
    reply:previous,status:'sent',outbound_id:'previous'})
  return plan(row,turns,settings,[slot])
}

it.each([question, 'At 13:30 is that possible?', distance, 'La marie is too far??\nI live in the nord',
  'You don’t have any other branche', venue+'\nPlz'])('only offers the exact existing window after %s',text=>{
  const response=proposed(text.split('\n'))
  expect(response.automatic).toBe(true)
  expect(response.draft).toContain(invitation(slot,settings.location,'en'))
  expect(response.draft?.match(/Reply YES/g)).toHaveLength(1)
  expect(response.draft).not.toMatch(/1[.:]30|13:30|no other branch|interview is confirmed|booked|nord/i)
  expect(acceptedWindow(text,offer,[slot],settings.location)).toBeNull()
  expect(acceptedWindow('yes',response.draft,[slot],settings.location)?.slot.id).toBe(slot.id)
  expect(jobQuestion({...input,text,diary:[{...slot,paused:true}]})).toBeNull()
  expect(jobQuestion({...input,text,settings:{...settings,location:'A different place'}})).toBeNull()
  expect(jobQuestion({...input,text,settings:{...settings,faq:false}})).toBeNull()
})

it('never confirms a suggested time or another venue without the actual outstanding offer',()=>{
  for(const text of [question,distance]) {
    expect(jobQuestion({...input,text,previous:''})).toBeNull()
    expect(jobQuestion({...input,text,booked:slot})).toBeNull()
    expect(jobQuestion({...input,text,settings:{...settings,collect:false}})).toBeNull()
  }
  const text=venue+'\nPlz'
  const booked=jobQuestion({...input,text,booked:slot})
  expect(booked).toContain(settings.location)
  expect(booked).not.toContain('Reply YES')
  const enquiry=jobQuestion({...input,text,previous:'',acknowledged:false})
  expect(enquiry).toContain(settings.location)
  expect(enquiry).not.toContain('Reply YES')
})

it.each(['I live in the nord', 'At 15.80 is that possible?', 'At 23:30 pm is that possible?', 'Plz', 'Other branch?', 'Curepipe is too far',
  question+' if I get the job?', question+'\nYes', distance+'\nCancel my order', venue+'\nChange my booking',
  venue+'\nPlz\nWhere is my order?'])('keeps the original safeguards on %s',text=>{
  expect(jobQuestion({...input,text})).toBeNull()
})

it('distinguishes daily volume from rates before and after an invitation',()=>{
  const previous='Do you have your own vehicle? Which town or village do you live in?'
  const result=proposed([volume],previous)
  expect(result.automatic).toBe(true)
  expect(result.draft).toContain('delivery volume')
  expect(result.draft).not.toMatch(/Rs|\d|guarantee/)
  expect(proposed([volume]).draft).toContain(invitation(slot,settings.location,'en'))
  expect(termsAcknowledgement(volume+' How much per parcel?')).toBeNull()
})

import { routineReply } from './follow-up-replies'

const flexible={
  previous:'Thanks for the details. Are you looking for full-time or part-time work?',
  settings,staffForm:false,acknowledged:false,hasNotes:false,window:slot,
  facts:{home:'Lalmatie',vehicle:'own' as const,licence:'valid' as const,availability:null},
}
it.each(['Full time or part time it doesn’t matter for me','Either one is fine','I can work full-time or part-time'])('offers a visit without choosing a schedule for %s',body=>{
  const result=routineReply({...flexible,bodies:[body]})
  expect(result).toContain('either full-time or part-time')
  expect(result).toContain(invitation(slot,settings.location,'en'))
  expect(acceptedWindow(body,result!,[slot],settings.location)).toBeNull()
  expect(acceptedWindow('yes',result!,[slot],settings.location)?.slot.id).toBe(slot.id)
})
it.each(['Full time or part time?', 'I can work full time or part time if you pay for fuel',
  'Either one is fine?','I can work full time or part time, cancel my order'])('never takes a condition or question as a completed application: %s',body=>{
  expect(routineReply({...flexible,bodies:[body]})??'').not.toContain('invited')
})
it('requires the right prompt, details, controls and calendar before a flexible offer',()=>{
  for (const patch of [{hasNotes:true},{acknowledged:true},{previous:'Where are you from?'},
    {window:{...slot,paused:true}},{facts:{...flexible.facts,licence:null}},
    {facts:{...flexible.facts,home:null}},{settings:{...settings,collect:false}}])
    expect(routineReply({...flexible,...patch,bodies:['Either one is fine']})??'').not.toContain('invited')
})
