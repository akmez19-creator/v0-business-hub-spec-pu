import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { currentDeliveryPin, checkDeliveryPin } from '@/lib/whatsapp/delivery-pin'
import { locationBody } from '@/lib/whatsapp/message-body'
import { AI_AGENT_BUSINESSES } from './contract'
import { decide, type GateInput } from './gate'
import { verifiedPinClarification } from './pin-clarification'

const pg = new PGlite()
const item = vi.hoisted(() => vi.fn())
vi.mock('./held-review-store', () => ({ linkedItem:item }))
vi.mock('@/lib/messenger/pg', () => ({connectInboxDatabase:async () => ({
  query: (sql:string,args:unknown[]) => pg.query(sql,args), end:async()=>{},
})}))
const {phoneNumberId,pageId,code} = AI_AGENT_BUSINESSES[0]
const waId = '23050000001'
const key = 'whatsapp:' + phoneNumberId + ':' + waId
const at = Math.floor(Date.now()/1000)*1000 - 60_000
const clickedAt = new Date(at-10000).toISOString()
const adId = '12345678'
const product = {id:'test',name:'Fan'}
const turns = [
  {from:'customer' as const,text:'I want one',at:at-10000},
  {from:'customer' as const,text:'[delivery map pin shared]',at},
]
const context = {phoneNumberId,waId,contextVersion:2,turns}

beforeAll(async()=>{
  await pg.exec('create table whatsapp_messages(phone_number_id text,wa_id text,id text,direction text,type text,body text,raw jsonb,media_id text,ad_id text,created_at timestamptz,ad_source_type text,status text,error text);' +
    'create table whatsapp_conversations(phone_number_id text,wa_id text,latest_ad_id text,last_message_at timestamptz,last_inbound_at timestamptz,latest_ad_at timestamptz,activity_version integer);'+
    'create table inbox_reply_audits(thread_key text);create table inbox_ai_agent_actions(thread_key text,inbound_at timestamptz,decision text,provider_message_id text);')
})
beforeEach(async()=>{
  item.mockReset().mockResolvedValue(product)
  await pg.exec('truncate whatsapp_messages,whatsapp_conversations,inbox_reply_audits,inbox_ai_agent_actions')
  await pg.query('insert into whatsapp_conversations values ($1,$2,$3,$4,$4,$5,2)',[phoneNumberId,waId,adId,new Date(at),clickedAt])
  await pg.query("insert into inbox_ai_agent_actions values ($1,$2,'pending',null)",[key,new Date(at)])
})
afterAll(()=>pg.close())

async function seed(name?:string) {
  const location={latitude:-20.25,longitude:57.48,name}
  const body=locationBody(location)!
  for (const [i,turn] of turns.entries()) {
    const id='wa.'+i
    const type=i?'location':'text'
    const raw={id,type,from:waId,timestamp:String(turn.at/1000),_inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false},
      ...(i?{location}:{text:{body:turn.text},referral:{source_type:'ad',source_id:adId}})}
    await pg.query("insert into whatsapp_messages values ($1,$2,$3,'in',$4,$5,$6,null,$7,$8,$9,null,null)",
      [phoneNumberId,waId,id,type,i?body:turn.text,JSON.stringify(raw),i?null:adId,new Date(turn.at),i?null:'ad'])
  }
  const evidence=currentDeliveryPin([{direction:'in',type:'text',body:turns[0].text},{direction:'in',type:'location',body}])!
  return {context,product,business:code,pageId,adId,clickedAt,evidence,check:checkDeliveryPin(evidence,null,null)}
}

it.each([undefined,'Vacoas Market'])('allows just a fixed private question, never an order (%s)',async name=>{
  const result = await verifiedPinClarification(await seed(name))
  expect(result?.pinQuestion.kind).toBe(name?'landmark':'area')
  const input:GateInput={business:code,channel:'whatsapp',assist:result as GateInput['assist'],ordersEnabled:true,
    openOrders:0,thread:{outsideWindow:false,canSend:true,adId},today:'2026-12-28',previousOutbound:null}
  expect(decide(input)).toEqual({kind:'send',order:null,reply:result?.reply})
  for (const override of [{openOrders:1},{previousOutbound:'What is your locality?'},{channel:'messenger' as const},
    {thread:{...input.thread,outsideWindow:true}},{thread:{...input.thread,canSend:false}},{thread:{...input.thread,adId:'other'}}]) {
    expect(decide({...input,...override}).kind).toBe('hold')
  }
  for (const override of [{reply:'Confirmed'},{afterSales:true},{readyToOrder:true},{addition:true},{order:{}},{intent:'complaint'}]) {
    expect(decide({...input,assist:{...input.assist,...override} as GateInput['assist']}).kind).toBe('hold')
  }
})

it.each([
  "update whatsapp_messages set raw=raw||'{\"forwarded\":true}'",
  "update whatsapp_messages set raw=raw-'location' where type='location'",
  "update whatsapp_messages set body='Location shared: https://maps.google.com/?q=-20,57' where type='location'",
  "update whatsapp_messages set raw=raw||'{\"from\":\"23050000002\"}'",
  "update whatsapp_messages set raw=raw-'referral'",
  "update whatsapp_conversations set activity_version=3",
  "update whatsapp_messages set body='Cancel please' where type='text'",
  "update inbox_ai_agent_actions set decision='failed'",
  "insert into inbox_reply_audits select thread_key from inbox_ai_agent_actions",
])('protects changed or uncertain evidence (%s)',async sql=>{
  const input=await seed()
  await pg.exec(sql)
  expect(await verifiedPinClarification(input)).toBeNull()
})

it('keeps mixed messages, replacements, previous staff, stale ads and missing links out',async()=>{
  const input=await seed()
  for (const text of ['Can I get my money back?', 'I need a job', 'cancel', 'I want one but need an exchange', 'https://maps.app.goo.gl/test']) {
    expect(await verifiedPinClarification({...input,context:{...context,turns:[{...turns[0],text},turns[1]]}})).toBeNull()
  }
  expect(await verifiedPinClarification({...input,context:{...context,turns:[{...turns[0],from:'business'},turns[1]]}})).toBeNull()
  expect(await verifiedPinClarification({...input,clickedAt:null})).toBeNull()
  expect(await verifiedPinClarification({...input,evidence:{...input.evidence,issue:'replacement'}})).toBeNull()
  item.mockResolvedValueOnce(null)
  expect(await verifiedPinClarification(input)).toBeNull()
})

it.each(['Shop, cancel please','I want a refund','Rider job application'])('holds a mixed native location label %s',async label=>{
  expect(await verifiedPinClarification(await seed(label))).toBeNull()
})
