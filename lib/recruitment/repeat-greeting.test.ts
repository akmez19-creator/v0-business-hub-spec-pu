import { expect, it } from 'vitest'
import type { PrivateEvent } from './private-history'
import type { Turn } from './store'
import { attachmentHold, CHECKED, maxWait, PRIVATE_HELD, PRIVATE_REVIEW, WAITING } from './pending'
import { verifiedRepeatGreeting } from './repeat-greeting'

const sender='23050000000'
const ad={registered:true,adId:'job-1',plainExchange:false,original:false}
const quote={quoteSender:sender,quote:'1',plainExchange:false,original:false}
const greeting='Hello! Can I get more info on this?'
const question='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
function sample() {
  const at=(s:number)=>new Date(Date.now()-s*1000)
  const rows=[greeting,question,'je suis intereC','floreal curepipe',"oui j'ai une moto",greeting]
  const events:(PrivateEvent & {adId?:string,available:boolean})[]=rows.map((body,i)=>({
    id:String(i),body,created_at:at([10700,10650,10430,10400,10380,60][i]),
    app:'application',channel:'whatsapp',available:true,unowned:true,failed:false,intact:true,
    direction:i===1?'out':'in',delivered:i===1,nativeText:true,reviewable:true,originalType:'text',
    registered:false,original:i!==1,plainExchange:true,quote:null,quoteSender:null,verifiedMedia:false,
    verifiedMessengerQuote:false,externalProof:i===1,...(i===0?ad:{}),
  }))
  const turns:Turn[]=events.filter(e=>e.direction==='in').reverse().map(e=>({
    inbound_id:e.id,body:e.body!,received:e.created_at,restricted:false,reason:null,resolved:false,
    status:null,claimed:null,sent_at:null,outbound_id:null,reply:null,acknowledged:false,
  }))
  Object.assign(turns[4],{status:'sent',outbound_id:'1',reply:question,claimed:at(10652),sent_at:at(10648)})
  return {turns,events,check:()=>verifiedRepeatGreeting(turns,events,events.length-1,sender)}
}

it.each([null,CHECKED,PRIVATE_REVIEW])('proves the same exchange on read and claim without changing its messages · %s',reason=>{
  const {turns,events,check}=sample()
  turns[0].storedReason=turns[0].reason=reason
  const copy=structuredClone({turns,events})
  expect(check()).toBe(true)
  expect({turns,events}).toEqual(copy)
  Object.assign(events[5],ad)
  Object.assign(events[3],ad)
  expect(check()).toBe(true)
  events[3].adId='different'
  expect(check()).toBe(false)
  events[3].adId='job-1'
  events[5].adId='different'
  expect(check()).toBe(false)
})
it('requires a native WhatsApp quote of our tracked question with the verified business sender',()=>{
  const {turns,events,check}=sample()
  Object.assign(events[2],quote)
  turns[3].reason=attachmentHold
  expect(check()).toBe(true)
  expect(verifiedRepeatGreeting(turns,events,5)).toBe(false)
  expect(verifiedRepeatGreeting(turns,events,5,'23051111111')).toBe(false)
  for(const patch of [{quote:'other'},{quoteSender:null},{originalType:'unsupported'},{registered:true},
    {original:true},{plainExchange:true},{verifiedMessengerQuote:true}]) {
    const copy=structuredClone(events)
    Object.assign(copy[2],patch)
    expect(verifiedRepeatGreeting(turns,copy,5,sender)).toBe(false)
  }
})
it('accepts verified duplicate text in the answer group only with intact native evidence',()=>{
  const {turns,events,check}=sample()
  Object.assign(events[3],{originalType:'unsupported',recoveredText:true,original:false,plainExchange:false})
  turns[2].reason=attachmentHold
  expect(check()).toBe(true)
  events[3].recoveredText=false
  expect(check()).toBe(false)
  Object.assign(events[3],ad)
  expect(check()).toBe(true)
  events[3].nativeText=false
  expect(check()).toBe(false)
})
it.each([{channel:'messenger'},{unowned:false},{available:false},{app:'other'},{id:'local-X'},{body:'stop'},
  {intact:false},{nativeText:false},{failed:true},{originalType:'image'},{reviewable:false,externalProof:false},{verifiedMedia:true},
  {verifiedMessengerQuote:true},{quote:'other'},{quoteSender:sender}])('rejects incomplete or conflicting provider evidence · %#',patch=>{
  for(let i=0;i<6;i++) {
    const {events,check}=sample()
    Object.assign(events[i],patch)
    expect(check()).toBe(false)
  }
})
it.each([{team:{}},{acknowledged:true},{restricted:true},{resolved:true},{unsafeHistory:true},{reviewProof:'failed'},
  {status:'unknown'},{status:'failed'},{status:'sending'},{reply:'draft'},{reason:PRIVATE_HELD},{storedReason:WAITING},
  {channel:'manual'},{applicant_id:'another'},{body:'Yes'},{inbound_id:'changed'},{received:new Date()}])('preserves staff, mixed and uncertain holds · %#',patch=>{
  for(let i=0;i<5;i++) {
    const {turns,check}=sample()
    Object.assign(turns[i],patch)
    expect(check()).toBe(false)
  }
})
it.each(['Stop','Please change my order','oui','[Attachment]','floreal curepipe?'])('never reinterprets a different transcript · %s',text=>{
  const {events,turns,check}=sample()
  events[3].body=turns[2].body=text
  expect(check()).toBe(false)
})
it('requires the entire application history and excludes interleaved staff or later messages',()=>{
  const {events,turns,check}=sample()
  for(let i=0;i<=6;i++){
    const copy=structuredClone(events)
    copy.splice(i,0,{...events[1],id:'extra'})
    expect(verifiedRepeatGreeting(turns,copy,i===6?5:6,sender)).toBe(false)
  }
  expect(verifiedRepeatGreeting(turns.slice(1),events,5,sender)).toBe(false)
  events[1].delivered=false
  expect(check()).toBe(false)
  events[1].delivered=true
  events[0].adId=undefined
  expect(check()).toBe(false)
})
it.each([0,2,3,4,5])('requires strictly increasing, recent, grouped timestamps · %i',i=>{
  const {events,turns,check}=sample()
  events[i].created_at=turns[i===0?4:5-i].received=i===0?new Date(Date.now()-maxWait):events[i-1].created_at
  expect(check()).toBe(false)
})
it('rejects split responses over a minute apart and later future timestamps',()=>{
  const {events,turns,check}=sample()
  events[5].created_at=turns[0].received=new Date(Date.now()+60000)
  expect(check()).toBe(false)
  events[5].created_at=turns[0].received=new Date(Date.now()-5000)
  events[4].created_at=turns[1].received=new Date(+events[2].created_at+61000)
  expect(check()).toBe(false)
})

it('requires tracked send proof for a locally timed WhatsApp prompt',()=>{
  const {events,turns,check}=sample()
  events[1].reviewable=false
  expect(check()).toBe(true)
  turns[4].claimed=new Date(+events[1].created_at+1)
  expect(check()).toBe(false)
})

it.each([
  ['Je suis intéressée','Floréal, Curepipe',"Oui, j’ai ma propre moto."],
  ['Je souhaite postuler','Beau Bassin ou Rose Hill','Je possède une moto'],
  ["Ça m’intéresse !",'Quatre Bornes et Vacoas',"J'ai ma motocyclette"],
  ['Je suis intéressé par le poste de livreur.','Port Louis Terre Rouge','oui jai une moto'],
  ['Ce poste m’intéresse','Mahébourg, Rose Belle','Oui je possède ma propre moto'],
])('recognises an explicit French application with two complete place names · %#',(...lines)=>{
  const {turns,events,check}=sample()
  lines.forEach((body,i)=>{turns[3-i].body=events[i+2].body=body})
  expect(check()).toBe(true)
})

it.each([
  [2,'Je ne suis pas intéressé'],[2,'Je suis intéressé par votre produit'],[2,'Je suis intéressé si vous payez le carburant'],
  [2,'Je veux postuler ?'],[3,'Beau Bassin'],[3,'Belle Rose Flacq'],[3,'Vacoas ou domicile'],
  [3,'Curepipe Curepipe'],[3,'Curepipe Rose Hill Vacoas'],[3,'FUEL Rose Hill'],[3,'Vacoas et Port Louis?'],
  [4,"Oui j’ai une moto mais pas de permis"],[4,"Je n’ai pas de moto"],[4,'Oui moto'],[4,'Ma soeur a une moto'],
] as const)('keeps conditional, incomplete or unrelated replies visible · %#',(index,text)=>{
  const {turns,events,check}=sample()
  turns[5-index].body=events[index].body=text
  expect(check()).toBe(false)
})
