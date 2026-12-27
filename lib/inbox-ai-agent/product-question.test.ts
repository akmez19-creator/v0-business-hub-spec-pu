// Every original event here is synthetic. No network client or saved inbox.
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { fromMessenger, fromWhatsApp } from '@/lib/inbox/unified'
import { AI_AGENT_BUSINESSES } from './contract'
import type { AssistResponse } from './client'
import { productQuestion } from './product-question'
import { readQueueHeads } from './queue-heads'

const pg = new PGlite()
vi.mock('@/lib/messenger/pg', () => ({
  connectInboxDatabase: async () => ({ query: (sql:string,args?:unknown[]) => pg.query(sql,args), end: async () => {} }),
}))
const learned = vi.hoisted(()=>vi.fn())
vi.mock('./staff-question', async original => ({
  ...await original<typeof import('./staff-question')>(), staffProductQuestion:learned,
}))

const business = AI_AGENT_BUSINESSES[0]
const {pageId,phoneNumberId} = business
const person='23050000000'
const at = new Date(Date.now()-30_000).toISOString()
const answer = 'Which product would you like? You can send the name or a photo.'
beforeAll(async()=>{
  vi.stubEnv('BUILD_AT',new Date(Date.now()-60_000).toISOString())
  await pg.exec(`
    create table messenger_messages(page_id text,psid text,mid text,direction text,body text,raw jsonb,attachments jsonb,created_at timestamptz default now());
    create table messenger_conversations(page_id text,psid text,done_at timestamptz,ad_id text,product text,product_id text);
    create table messenger_ad_refs(page_id text,sender_id text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text,direction text,type text,body text,raw jsonb,media_id text,ad_id text,created_at timestamptz default now());
    create table whatsapp_conversations(phone_number_id text,wa_id text,first_ad_id text,latest_ad_id text);
    create table inbox_ad_clicks(channel text,page_id text,phone_number_id text,customer_id text);
    create table inbox_ai_agent_actions(id integer,thread_key text,inbound_message_id text,decision text);
    create table inbox_reply_audits(thread_key text);
    create table inbox_thread_stars(thread_key text);
    create table inbox_thread_marks(thread_key text);
    create table inbox_ai_agent_thread_controls(thread_key text,paused boolean);
    create schema recruitment;
    create table recruitment.turns(channel text,inbound_id text);
    create table recruitment.applicants(channel text,business text,contact text);
    create table deliveries(status text,contact_1 text,contact_2 text);
    create function normalize_mru_phone(text) returns text as 'select right($1,8)' language sql;
  `)
  await pg.query('insert into messenger_conversations values($1,$2)',[pageId,person])
  await pg.query('insert into whatsapp_conversations values($1,$2)',[phoneNumberId,person])
},30000)
beforeEach(async()=>{
  learned.mockReset().mockResolvedValue(false)
  await pg.exec('truncate messenger_messages, whatsapp_messages, inbox_ai_agent_actions, inbox_reply_audits, deliveries, messenger_ad_refs, inbox_ad_clicks, inbox_thread_marks, inbox_thread_stars, inbox_ai_agent_thread_controls, recruitment.turns, recruitment.applicants')
})
afterAll(async()=>{vi.unstubAllEnvs();await pg.close()})

async function sample(wa=false,text='I want 2') {
  const key=[wa?'whatsapp':'messenger',wa?phoneNumberId:pageId,person].join(':')
  const common={lastFromCustomer:true,messageCount:1}
  const thread=wa ? fromWhatsApp({...common,phoneNumberId,waId:person,canSend:true,lastSnippet:text,lastMessageAt:at})
    : {...fromMessenger({...common,pageId,customer:{id:person},id:'example',updatedTime:at,snippet:text}), key}
  const msg={id:'original',text,attachments:[],fromBusiness:false,createdAt:at}
  const assist:AssistResponse={
    success:true,servedBy:'openai',intent:'other',reply:'Which product would you like to order?',readyToOrder:false,
    salesScope:{kind:'review',detail:'No exact active-ad product could be identified for this enquiry.'},missing:['product'],
    order:{customerName:'Example', contact1:wa?'50000000':'',contact2:'',region:'',productName:'',productId:null,
      deliveryDate:'',amount:0,qty:2,salesType:'sale',notes:'',sourceDeliveryId:null},
  }
  if(wa) await pg.query("insert into whatsapp_messages values($1,$2,$3,'in','text',$4,$5)",[phoneNumberId,person,msg.id,text,
    {from:person,id:msg.id,type:'text',text:{body:text},_inbox:{contentSource:'webhook'}}])
  else await pg.query("insert into messenger_messages values($1,$2,$3,'in',$4,$5)",[pageId,person,msg.id,text,
    {sender:{id:person},recipient:{id:pageId},message:{mid:msg.id,text}}])
  await pg.query("insert into inbox_ai_agent_actions values(1,$1,$2,'pending')",[key,msg.id])
  const candidate={key,business,thread}
  return {candidate,ask:()=>productQuestion(candidate,[msg],assist,1),assist,msg}
}

it.each([false,true])('checks exact unquoted quantity request without using staff examples (WA %s)',async wa=>{
  const {ask}=await sample(wa)
  expect(await ask()).toBe(answer)
  expect(learned).not.toHaveBeenCalled()
})
it('uses verified staff evidence only for the narrow secondary question',async()=>{
  const {ask}=await sample(true,'Can I get one?')
  expect(await ask()).toBeNull()
  learned.mockResolvedValue(true)
  expect(await ask()).toBe(answer)
  expect(learned).toHaveBeenCalledWith(business.code,'whatsapp','Can I get one?')
})
it.each(['I want 2 fans','2','I need 2 but please cancel','I want 2 jobs','Can I change to 2','I want 2\nWhy?','I want 2 for Rs 500'])('does not generalise to %s',async text=>{
  const {ask}=await sample(false,text)
  expect(await ask()).toBeNull()
  expect(learned).not.toHaveBeenCalled()
})
it.each([
  [false,`update messenger_messages set raw=raw || '{"referral":{}}'`],
  [false,`update messenger_messages set attachments='[{"type":"image"}]'`],
  [false,`insert into messenger_ad_refs select page_id,psid from messenger_messages`],
  [false,`insert into messenger_messages select page_id,psid,'prior','out','Earlier' from messenger_messages`],
  [false,`insert into inbox_reply_audits select thread_key from inbox_ai_agent_actions`],
  [true,`update whatsapp_messages set raw=raw || '{"context":{"id":"prior"}}'`],
  [true,`update whatsapp_messages set raw=raw || '{"referral":{}}'`],
  [true,`insert into deliveries values('pending','50000000',null)`],
  [true,`insert into deliveries values('assigned',null,'50000000')`],
  [true,`update inbox_ai_agent_actions set decision='held'`],
  [true,`insert into inbox_ai_agent_thread_controls select thread_key,true from inbox_ai_agent_actions`],
  [false,`insert into inbox_thread_stars select thread_key from inbox_ai_agent_actions`],
  [false,`insert into inbox_thread_marks select thread_key from inbox_ai_agent_actions`],
  [false,`insert into recruitment.turns values('messenger','original')`],
  [true,`insert into recruitment.applicants values('whatsapp','${business.code}','${person}')`],
] as const)('keeps conflicting native evidence on hold (%s, %s)', async (wa,sql)=>{
  const {ask}=await sample(wa)
  await pg.exec(sql)
  expect(await ask()).toBeNull()
})
it('keeps products, offers, mixed recruitment context and order fields out of clarification',async()=>{
  const {ask,candidate,assist}=await sample()
  for (const flag of [{jobAdReview:true},{recruitment:true},{recruitmentContext:true},{product:'Known'},{adName:'Known'},{orderOnFile:true}]) {
    const before={...candidate.thread}
    candidate.thread={...before,...flag}
    expect(await ask()).toBeNull()
    candidate.thread=before
  }
  assist.order!.productId='known'
  expect(await ask()).toBeNull()
  assist.order!.productId=null
  assist.reply='Which product? It costs Rs 800.'
  expect(await ask()).toBeNull()
})
it('checks the native latest ID per channel, including same-time ties and an outbound row',async()=>{
  const first=await sample()
  const second=await sample(true)
  await pg.exec("insert into whatsapp_messages select phone_number_id,wa_id,'z','out','text','Replied',null,null,null,created_at from whatsapp_messages")
  const heads = await readQueueHeads([first.candidate,second.candidate])
  expect(heads.get(first.candidate.key)).toEqual({id:'original',incoming:true,decided:true})
  expect(heads.get(second.candidate.key)).toEqual({id:'z',incoming:false,decided:false})
})
