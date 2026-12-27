import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { attachmentHold, CHECKED, PRIVATE_REVIEW } from './pending'
import { verifiedShiftExchange, verifiedShiftQuestionSql } from './shift-exchange'
import type { Turn } from './store'

type Event = Parameters<typeof verifiedShiftExchange>[1][number]
const question='What are your shifts?'
const prompt='Thanks for asking about the delivery job. Shift times haven’t been confirmed. What hours would work for you, and which town or village do you live in?'

function sample() {
  const now=Math.floor(Date.now()/1000)*1000
  const at=(age:number)=>new Date(now-age*1000)
  const rows:[string,number][]=[
    ['Hello! Can I get more info on this?',21001], [question,21000], [prompt,15480],
    ['I live in Port Louis',1080], ['Am available from 5.30 pm to 12.00 am',1053], ['Everyday',1044],
  ]
  const events:Event[]=rows.map(([body,age],i)=>({
    id:'event'+i,app:'example',channel:'whatsapp',unowned:true,available:true,created_at:at(age),body,
    originalType:i<2?'unsupported':'text',direction:i===2?'out':'in',delivered:i===2,externalProof:i===2,
    nativeText:i>=2,plainExchange:i>=2,original:i>2,reviewable:i!==2,failed:false,intact:true,
    verifiedMedia:false,verifiedMessengerQuote:false,quote:null,quoteSender:null,
    registered:false,adId:i===0?'101':null,receiptOpening:i===0,shiftQuestion:i===1,
  }))
  const turns:Turn[]=events.filter(e=>e.direction==='in').reverse().map(e=>({
    body:e.body!,received:e.created_at,inbound_id:e.id,reason:null,claimed:null,status:null,
    restricted:false,resolved:false,acknowledged:false,sent_at:null,outbound_id:null,reply:null,
  }))
  Object.assign(turns[3],{status:'sent',reply:prompt,outbound_id:events[2].id,claimed:at(15481),sent_at:at(15479)})
  return {events,turns,proof:()=>verifiedShiftExchange(turns,events,events.length-1)}
}

it.each([null,CHECKED,PRIVATE_REVIEW])('uses the exact delivered exchange without transferring its proof, reason %s',reason=>{
  const {turns,proof}=sample()
  turns[0].storedReason=turns[0].reason=reason
  turns[4].reason=turns[4].storedReason=attachmentHold
  const before=structuredClone(turns)
  expect(proof()).toBe(true)
  expect(turns).toEqual(before)
  expect(turns[0].privateProof).toBeUndefined()
})

it.each([
  [0,{receiptOpening:false}],[0,{adId:null}],[1,{shiftQuestion:false}],[1,{quote:'message'}],
  [1,{body:'Where is my order?'}],[1,{app:'different'}],[1,{channel:'messenger'}],
  [2,{externalProof:false}],[2,{delivered:false}],[2,{failed:true}],[2,{body:'New offer'}],
  [3,{original:false}],[3,{nativeText:false}],[4,{plainExchange:false}],[4,{recoveredText:true}],
  [4,{verifiedMedia:true}],[5,{reviewable:false}],[5,{originalType:'unsupported'}],[5,{available:false}],
] as const)('rejects changed or unsupported native content at row %s · %#',(i,patch)=>{
  const {events,proof}=sample()
  Object.assign(events[i],patch)
  expect(proof()).toBe(false)
})

it.each([
  [0,{claimed:new Date()}],[1,{reason:attachmentHold}],[0,{reason:'Do not reply'}],[1,{team:{id:'new'}}],
  [2,{restricted:true}],[3,{status:'unknown'}],[3,{claimed:new Date()}],[4,{unsafeHistory:true}],[4,{resolved:true}],
] as const)('requires intact application history · %#',(i,patch)=>{
  const {turns,proof}=sample()
  Object.assign(turns[i],patch)
  expect(proof()).toBe(false)
})

it('does not treat unverified timing, intervening activity or an altered answer as availability',()=>{
  const {events,turns,proof}=sample()
  events[5].body=turns[0].body='Everyday, but please stop'
  expect(proof()).toBe(false)
  events[5].body=turns[0].body='Everyday'
  events[5].created_at=turns[0].received=events[4].created_at
  expect(proof()).toBe(false)
  const other=sample()
  other.events.splice(3,0,{...other.events[2],id:'untracked'})
  expect(other.proof()).toBe(false)
})

it('checks the retained question against its own webhook, sender, message ID and bounded timestamp',async()=>{
  const db=new PGlite()
  try {
    await db.exec(`create table messages(id text,wa_id text,created_at timestamptz,direction text,status text,
      body text,ad_id text,type text,raw jsonb,media_id text,error text)`)
    const timestamp=Math.floor(Date.now()/1000)-600
    const raw={id:'source',from:'sender',type:'text',text:{body:question},timestamp:String(timestamp+1),
      unsupported:{type:'unknown',raw_type:'unknown'},errors:[{code:131060}],
      _inbox:{contentSource:'webhook',provisionalTimestamp:false,receiptOnly:false}}
    await db.query("insert into messages values('source','sender',to_timestamp($1),'in',null,$2,null,'unsupported',$3,null,null)",
      [timestamp,question,raw])
    const check=async(patch:object)=>{
      await db.query('update messages set raw=$1',[{...raw,...patch}])
      return (await db.query<{ok:boolean}>('select ('+verifiedShiftQuestionSql+') as ok from messages m')).rows[0].ok
    }
    expect(await check({})).toBe(true)
    expect(await check({imported:false,from_user_id:null,type:'unsupported'})).toBe(true)
    for(const patch of [{from:'other'},{id:'other'},{type:'image'},{text:{body:'Stop'}},{context:{id:'reply'}},
      {timestamp:String(timestamp-1)},{timestamp:String(timestamp+61)},{timestamp:'invalid'},
      {referral:{}},{imported:true},{image:{}},{errors:[{code:131060},{code:131060}]},{errors:[{code:400}]}]){
      expect(await check(patch)).toBe(false)
    }
    await db.exec("update messages set media_id='file'")
    expect(await check({})).toBe(false)
  } finally {await db.close()}
},30000)
