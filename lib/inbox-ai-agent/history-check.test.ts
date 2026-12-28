import { expect, it } from 'vitest'
import type { LeadMessage } from '@/lib/inbox/lead-actions'
import { cancellationInHistory, recentSnapshot, salesHistoryView, sameHistory } from './history-check'

const at=(hours=0)=>new Date(Date.UTC(2026,11,28)-hours*3600000).toISOString()
const bubble=(id:string,text:string,hours=0,fromBusiness=false):LeadMessage=>({id,text,fromBusiness,createdAt:at(hours),attachments:[]})
const words=(n:number)=>Array.from({length:n},(_,i)=>bubble('m'+i,'Here is my number'))

it.each([['whatsapp',100,1000],['messenger',500,5000]] as const)('never expands the %s draft context but looks for cancellations beyond it',(channel,cap,depth)=>{
  const history=[bubble('first','Cancel my order',1), ...words(depth-1)]
  const recent=recentSnapshot(channel,{messages:history,readVersion:'5'})
  expect(recent.messages).toEqual(history.slice(-cap))
  expect(recent.readVersion).toBe('5')
  expect(cancellationInHistory(history,recent.messages)).toBe(true)
  history[1]=bubble('answer','This was already cancelled',1,true)
  expect(cancellationInHistory(history,recent.messages)).toBe(false)
  history[1]=bubble('one','Please')
  history[0]=bubble('first','Cancel my order',25)
  expect(cancellationInHistory(history,recent.messages)).toBe(false)
})

it('protects applicant details split across the previous boundary, but keeps a clear new purchase',()=>{
  const application=bubble('job','I want to apply for a delivery rider job',2)
  const replies=[bubble('a','Here is my number'),bubble('b','50000000')]
  expect(salesHistoryView([application,...replies],replies).held).toBe(true)
  const purchase=bubble('buy','I want to buy a portable fan')
  const recent=[...replies,purchase]
  expect(salesHistoryView([application,...recent],recent)).toEqual({held:false,messages:[purchase]})
  expect(salesHistoryView([{...application,createdAt:at(169)},...replies],replies)).toEqual({held:false,messages:replies})
})

it('keeps recent application and cancellation checks when older dates are unavailable',()=>{
  const old={...bubble('old','hi'),createdAt:null}
  const current=[bubble('m','I want to apply for a delivery rider job')]
  expect(salesHistoryView([old,...current],current).held).toBe(true)
  const cancel=[bubble('c','Cancel my order',200),bubble('d','Thanks')]
  expect(cancellationInHistory([old,...cancel],cancel)).toBe(true)
})

it('invalidates a draft when the WhatsApp revision, media or text changed even under the same id',()=>{
  const first={messages:words(2),readVersion:'777'}
  expect(sameHistory(first,structuredClone(first))).toBe(true)
  expect(sameHistory(first,{...first,readVersion:'778'})).toBe(false)
  const newer=structuredClone(first)
  newer.messages[0].attachments.push({type:'image',url:null})
  expect(sameHistory(first,newer)).toBe(false)
  expect(sameHistory(first,{...first,messages:[{...first.messages[0],text:'No'},first.messages[1]]})).toBe(false)
})
