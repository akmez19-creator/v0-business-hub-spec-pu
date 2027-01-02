// Every original event here is synthetic. No network client or saved inbox.
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromMessenger, fromWhatsApp } from '@/lib/inbox/unified'
import { AI_AGENT_BUSINESSES, AI_AGENT_EMAIL } from './contract'
import type { AssistResponse } from './client'
import { MISSING_PRODUCT, productQuestion } from './product-question'
import { liveProductRule, reserveLiveQuestion } from './live-product-question'
import { possibleClarification, recoveryCandidates, recoverProductQuestion } from './product-recovery'
import { reviewSalesHolds } from './held-review'
import { nextHolds } from './held-review-store'
const verify=vi.hoisted(()=>vi.fn(async():Promise<string|null>=>null))
vi.mock('./sales-offers',()=>({verifySalesOffer:verify}))
vi.mock('@/lib/facebook/rate-pause',()=>({metaRecentlyPaused:async()=>false}))
import { readQueueHeads } from './queue-heads'

const pg = new PGlite()
const beforeTransaction = vi.hoisted(()=>vi.fn())
vi.mock('@/lib/messenger/pg', () => ({
  connectInboxDatabase: async () => ({
    query: async (sql:string,args?:unknown[]) => {
      if (sql === 'begin') await beforeTransaction()
      return pg.query(sql,args)
    },
    end: async () => {},
  }),
}))
const learned = vi.hoisted(()=>vi.fn())
const staff = vi.hoisted(()=>vi.fn())
vi.mock('./staff-question', async original => ({
  ...await original<typeof import('./staff-question')>(), staffProductQuestion:learned, staffEvidence:staff,
}))

const send = vi.hoisted(() => vi.fn())
vi.mock('./client', async original => ({ ...await original<typeof import('./client')>(), sendReply: send }))
vi.mock('@/lib/recruitment/lookup', () => ({ recruitmentSignal: async () => false, freshJobClue: async () => false }))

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
  beforeTransaction.mockReset()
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

describe('one-off held product question with a real conditional SQL reservation', () => {
  const when = new Date(Math.floor(Date.now()/1000-900)*1000).toISOString()
  const decision = new Date(+new Date(when)+30_000).toISOString()
  const http = {baseUrl:'https://example.invalid', cookieHeader:''}
  const identity = 'synthetic-agent'
  beforeAll(async()=>{
    await pg.exec(`
      alter table messenger_messages add is_echo boolean default false, add app_id text;
      alter table messenger_conversations add last_message_at timestamptz, add last_snippet text, add last_from_customer boolean default true,
        add message_count int default 1, add ad_name text, add campaign_id text, add campaign_name text;
      alter table whatsapp_messages add status text, add ad_headline text;
      alter table whatsapp_conversations add last_message_at timestamptz, add last_snippet text, add last_inbound_at timestamptz,
        add first_ad_headline text, add first_ad_source_url text, add first_ad_name text, add first_ad_at timestamptz, add latest_ad_name text, add latest_ad_at timestamptz;
      alter table inbox_ai_agent_actions add created_at timestamptz, add inbound_at timestamptz, add decided_at timestamptz,
        add channel text, add business text, add customer_text text, add reason text, add reason_detail text, add reply_text text,
        add assist jsonb, add flagged_at timestamptz, add flagged_by text, add flag_note text, add followup jsonb, add delivery_id text,
        add audit_id bigint, add provider_message_id text, add "order" jsonb, add retry_requested_at timestamptz, add retry_requested_by text;
      alter table inbox_reply_audits add id bigint, add channel text, add business text, add user_id text, add created_at timestamptz default now(),
        add origin text, add customer_text text, add sent_text text, add order_action text;
      create table profiles(id text, approved boolean, role text, email text);
      create table inbox_ai_agent_config(business text, mode text, channels jsonb, updated_at timestamptz, killed_at timestamptz);
      create table inbox_ai_agent_presence(thread_key text, seen_at timestamptz);
      create table inbox_call_outcomes(thread_key text);
      create table inbox_autopilot_config(business_code text, enabled boolean);
      create table whatsapp_inbox_numbers(phone_number_id text, can_read boolean, can_send boolean);
      create table whatsapp_green_messages(phone_number_id text, wa_id text);
      create table inbox_autopilot_green_jobs(phone_number_id text, wa_id text);
      create table inbox_autopilot_green_sends(phone_number_id text, wa_id text);
      ${['controls','jobs','handoff_events','staff_tasks','followups'].map(t=>
        `create table inbox_autopilot_${t}(channel text,business_code text,owner_id text,customer_id text);`).join('')}
    `)
  })
  beforeEach(async()=>{
    await pg.exec('truncate profiles, inbox_ai_agent_config, inbox_ai_agent_presence, inbox_call_outcomes, inbox_autopilot_controls, whatsapp_inbox_numbers, whatsapp_green_messages')
    await pg.query(`insert into profiles values($1,true,'marketing_agent',$2)`,[identity,AI_AGENT_EMAIL])
    await pg.query(`insert into inbox_ai_agent_config values ($1,'live','{"messenger":true,"whatsapp":true}',now()-interval '1 day')`,[business.code])
    await pg.query('insert into whatsapp_inbox_numbers values ($1,true,true)',[phoneNumberId])
    send.mockReset().mockImplementation(async(_, {body})=>{
      await pg.query(`insert into inbox_reply_audits(thread_key,id,channel,business,user_id,origin,customer_text,sent_text,order_action)
        select thread_key,91,channel,business,$1,$2,$3,$4,$5 from inbox_ai_agent_actions where id=1`,
        [identity,body.audit.origin,body.audit.customerText,body.text??body.message,body.audit.orderAction])
      return {ok:true,body:{success:true}}
    })
  })
  async function held(wa=false, text='I want 2') {
    const {candidate:c, msg, assist, ask} = await sample(wa,text)
    msg.createdAt=when
    c.thread.updatedAt=when
    const {sourceDeliveryId:_, ...order}=assist.order!
    const saved={intent:assist.intent, readyToOrder:false, missing:['product','phone','locality'], afterSales:false,
      notice:null, specGap:false, unmatched:{product:null, locality:null}, order, servedBy:'openai', error:null, code:null}
    await pg.query(`update inbox_ai_agent_actions set decision='held', reason='sales_offer_unverified', reason_detail=$1,
      reply_text=$2, assist=$3, inbound_at=$4, created_at=$4, decided_at=$5, business=$6, channel=$7, customer_text=$8`,
      [MISSING_PRODUCT,assist.reply,saved,when,decision,business.code,c.thread.channel,text])
    await pg.query(`update ${wa?'whatsapp':'messenger'}_messages set created_at=$1,raw=raw||$2::jsonb`,
      [when,wa?{timestamp:String(Date.parse(when)/1000),_inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false}}:{timestamp:Date.parse(when)}])
    await pg.query(`update ${wa?'whatsapp':'messenger'}_conversations set last_message_at=$1,last_snippet=$2 ${wa?',last_inbound_at=$1':''}`,[when,text])
    const args={c,messages:[msg],expectedId:msg.id,http,identity,today:when.slice(0,10)}
    return {ask, args, assist, recover:()=>recoverProductQuestion(args)}
  }
  it.each([false,true])('sends once on concurrent prior-build recovery, retains history and links audit (WA %s)',async wa=>{
    const {ask,recover}=await held(wa)
    expect(await ask()).toBeNull()
    expect((await Promise.all([recover(),recover()])).sort()).toEqual(['sent','skip'])
    expect(await recover()).toBe('skip')
    expect(send).toHaveBeenCalledExactlyOnceWith(http,expect.objectContaining({
      path:wa?'/api/inbox/whatsapp':'/api/inbox/send',
      body:expect.objectContaining({[wa?'message':'text']:answer,audit:expect.objectContaining({orderAction:'none',aiOrder:null,sentOrder:null})}),
    }))
    const row=(await pg.query<{decision:string,reply_text:string,audit_id:bigint,assist:{productClarification:{originalReason:string,originalDecidedAt:string}}}>('select * from inbox_ai_agent_actions')).rows[0]
    expect(row.decision).toBe('sent')
    expect(Number(row.audit_id)).toBe(91)
    expect(row.reply_text).toBe(answer)
    expect(row.assist.productClarification.originalReason).toBe('sales_offer_unverified')
    expect(Date.parse(row.assist.productClarification.originalDecidedAt)).toBe(Date.parse(decision))
  })
  it.each(['timeout','warning','absent audit','rejected'])('never retries on %s',async condition=>{
    const {recover}=await held()
    if (condition==='timeout') send.mockRejectedValueOnce(new Error('timeout'))
    else send.mockResolvedValueOnce({ok:true,body:{success:condition!=='rejected', warning:condition==='warning'?'uncertain':undefined}})
    expect(await recover()).toBe('uncertain')
    expect(await recover()).toBe('skip')
    expect(send).toHaveBeenCalledTimes(1)
    expect((await pg.query('select reason from inbox_ai_agent_actions')).rows[0]).toEqual({reason:'send_unavailable'})
  })
  it.each([
    "update inbox_ai_agent_actions set reason='standby_model'",
    "update inbox_ai_agent_actions set reason_detail='Wrong product'",
    "update inbox_ai_agent_actions set reply_text='Which product? It costs Rs 500.'",
    "update inbox_ai_agent_actions set retry_requested_at=now()",
    "update inbox_ai_agent_actions set flagged_at=now()",
    "update inbox_ai_agent_actions set followup='{}'",
    "update inbox_ai_agent_actions set decided_at=now()",
    "update inbox_ai_agent_actions set provider_message_id='sent'",
    "update inbox_ai_agent_actions set assist=assist||'{\"servedBy\":\"gemini\"}'",
    "update inbox_ai_agent_actions set assist=assist||'{\"addition\":true}'",
    "update inbox_ai_agent_actions set assist=assist||'{\"missing\":[]}'",
    "update inbox_ai_agent_actions set delivery_id='existing'",
    "update profiles set approved=false",
    "update inbox_ai_agent_config set mode='watch'",
    "update inbox_ai_agent_config set channels='{}'",
    "update inbox_ai_agent_config set killed_at=now()",
    "insert into inbox_ai_agent_presence select thread_key,now() from inbox_ai_agent_actions",
    "insert into inbox_autopilot_controls select channel,business,split_part(thread_key,':',2),split_part(thread_key,':',3) from inbox_ai_agent_actions",
    "insert into inbox_call_outcomes select thread_key from inbox_ai_agent_actions",
    "insert into inbox_reply_audits(thread_key) select thread_key from inbox_ai_agent_actions",
    "insert into inbox_ai_agent_thread_controls select thread_key,true from inbox_ai_agent_actions",
    "insert into messenger_messages select page_id,psid,'reply','out','Answered' from messenger_messages",
    "insert into messenger_messages select page_id,psid,'earlier','in','Stop',null,null,created_at-interval '1 year' from messenger_messages",
    "update messenger_messages set attachments='[{}]'",
    "update messenger_messages set raw=raw||'{\"referral\":{}}'",
    "insert into recruitment.turns values('messenger','original')",
    "update whatsapp_inbox_numbers set can_send=false",
    "insert into whatsapp_green_messages select phone_number_id,wa_id from whatsapp_messages",
    "update whatsapp_messages set raw=raw||'{\"context\":{}}'",
    "insert into deliveries values('assigned','50000000',null)",
  ])('leaves a protected turn untouched for %s',async sql=>{
    const {recover}=await held(/whatsapp|deliveries/.test(sql))
    await pg.exec(sql)
    expect(await recover()).toBe('skip')
    expect(send).not.toHaveBeenCalled()
  })
  it('requires staff proof on a secondary phrase and checks for a new answer before claiming',async()=>{
    const {recover}=await held(false,'Can I get one?')
    expect(await recover()).toBe('skip')
    learned.mockImplementationOnce(async()=>{
      await pg.exec("insert into messenger_messages select page_id,psid,'another','out','Answered' from messenger_messages")
      return true
    })
    expect(await recover()).toBe('skip')
    expect(send).not.toHaveBeenCalled()
  })
  it('requires the current native id and an unexpired turn',async()=>{
    const {args,recover}=await held()
    args.expectedId='changed'
    expect(await recover()).toBe('skip')
    args.expectedId='original'
    args.c.thread.updatedAt=args.messages[0].createdAt=new Date(Date.now()-86400_000).toISOString()
    await pg.query('update inbox_ai_agent_actions set inbound_at=$1',[args.messages[0].createdAt])
    expect(await recover()).toBe('skip')
    expect(send).not.toHaveBeenCalled()
  })

  describe('scheduled Mega AI review',()=>{
    beforeAll(async()=>{
      await pg.exec(`
        alter table messenger_ad_refs add column ad_id text;
        alter table inbox_ad_clicks add column ad_id text, add column clicked_at timestamptz;
        alter table whatsapp_messages add column ad_source_type text;
        create table recruitment.control(settings jsonb);
        create table products(id text,name text,price numeric,is_active boolean,bundle_prices jsonb,has_variants boolean,is_b1g1 boolean,sold_out boolean);
        create table product_variants(product_id text,is_active boolean);
        create table page_post_ads(ad_id text,page_id text,product_id text,match_confidence text,post_id text,ad_name text);`)
    })
    beforeEach(async()=>{
      await pg.exec(`truncate recruitment.control,products,product_variants,page_post_ads;
        update messenger_conversations set ad_id=null, product_id=null,product=null,done_at=null;
        update whatsapp_conversations set first_ad_id=null,latest_ad_id=null,latest_ad_at=null`)
    })
    afterAll(async()=>{
      await pg.exec(`update messenger_conversations set ad_id=null, product_id=null,product=null,done_at=null;
        update whatsapp_conversations set first_ad_id=null,latest_ad_id=null,latest_ad_at=null`)
    })
    it('puts the current private turn ahead of a full historical batch without skipping old work',async()=>{
      const {args}=await held()
      await pg.exec(`insert into inbox_ai_agent_actions(id,thread_key,inbound_message_id,channel,decision,business,created_at,decided_at,inbound_at)
        select i,thread_key,'old'||i,channel,decision,business,created_at-interval '1 hour',
          decided_at-interval '1 hour',inbound_at-interval '1 hour'
        from inbox_ai_agent_actions cross join generate_series(2,89) i where id=1`)
      const db=pg as unknown as Parameters<typeof nextHolds>[0]
      const queued=[{key:args.c.key,at:when}]
      const batch=await nextHolds(db,[business.code],queued)
      expect(batch).toHaveLength(64)
      expect(batch[0].id).toBe('1')
      expect(batch[1].id).toBe('2')
      expect(new Set(batch.map(x=>x.id)).size).toBe(64)
      await pg.exec("update inbox_ai_agent_actions set retry_requested_at=now() where id=1")
      expect((await nextHolds(db,[business.code],queued)).some(x=>x.id==='1')).toBe(false)
    })
    async function review(wa=false,text='How much?') {
      const {args,recover}=await held(wa,text)
      const mark=vi.fn(async()=>{})
      const read=vi.fn<Parameters<typeof reviewSalesHolds>[0]['read']>(async()=>({messages:args.messages,readVersion:null}))
      const resolve=vi.fn(async (key:string)=>key===args.c.key?args.c.thread:null)
      const run=(limit=6)=>reviewSalesHolds({
        identity,http,deadline:Date.now()+200_000,limit,today:args.today,queued:new Map(),paused:new Set(),
        presence:new Map(),released:new Set(),businesses:[business.code],
        configs:{[business.code]:{channels:{messenger:true,whatsapp:true},mode:'live'}} as unknown as Parameters<typeof reviewSalesHolds>[0]['configs'],
        remaining:new Map([[business.code,5]]),read,mark,resolve,
      })
      const state=async()=> (await pg.query(`select decision,reason,assist#>>'{heldReview,status}' as status,
        assist#>>'{heldReview,reason}' as why,reply_text from inbox_ai_agent_actions where id=1`)).rows[0]
      return {run,mark,read,state,args,recover,resolve}
    }
    async function previousCheck(reason:string,extra:Record<string,unknown>={}) {
      const finding={status:'protected',reason,at:when,...extra}
      await pg.query("update inbox_ai_agent_actions set assist=jsonb_set(assist,'{heldReview}',$1::jsonb) where id=1",[finding])
    }
    it.each(['history','unsafe'])('allows precisely one newly verified answer after an older %s check',async reason=>{
      const {run,state,mark}=await review()
      await previousCheck(reason)
      await Promise.all([run(),run()])
      expect((await run()).checked).toBe(0)
      expect(await state()).toMatchObject({decision:'sent',status:'sent',why:'product'})
      expect(send).toHaveBeenCalledTimes(1)
      expect(mark).toHaveBeenCalledTimes(1)
    })
    it('ends a fresh check after one unresolved decision, preserving the original hold',async()=>{
      const {run,state,read}=await review(false,'What colour is this?')
      await previousCheck('history')
      expect((await run()).checked).toBe(1)
      await pg.exec(`update inbox_ai_agent_actions set assist=jsonb_set(assist,'{heldReview,at}','"2000-01-01T00:00:00.000Z"')`)
      expect((await run()).checked).toBe(0)
      expect(await state()).toMatchObject({reason:'sales_offer_unverified',status:'protected',why:'unsafe'})
      expect(read).toHaveBeenCalledTimes(1)
      expect(send).not.toHaveBeenCalled()
    })
    async function makeRetryDue() {
      await pg.exec(`update inbox_ai_agent_actions set assist=jsonb_set(assist,'{heldReview,next}','"2000-01-01T00:00:00.000Z"')
        where id=1 and assist#>>'{heldReview,status}'='waiting'`)
    }
    it('keeps the previous price-only restriction when the send budget expires during the read',async()=>{
      const {run,state,read,args}=await returningBuyer(true)
      await previousCheck('history',{version:3})
      const now=Date.now()
      const clock=vi.spyOn(Date,'now').mockReturnValue(now)
      read.mockImplementationOnce(async()=>{
        clock.mockReturnValue(now+126_000) // 74 seconds remain, less than the send reserve.
        return {messages:args.messages,readVersion:null}
      })
      try { await run() } finally { clock.mockRestore() }
      expect(await state()).toMatchObject({decision:'held',reason:'sales_offer_unverified',status:'waiting',why:'capacity'})
      const row=(await pg.query<{review:Record<string,unknown>}>("select assist->'heldReview' as review from inbox_ai_agent_actions where id=1")).rows[0]
      expect(row.review).toMatchObject({priceOnly:true,requiresOlderAd:true,recheckOf:{reason:'history',at:when}})
      expect(row.review).not.toHaveProperty('claimId')
      expect(send).not.toHaveBeenCalled()
      expect((await run()).checked).toBe(0)
      await makeRetryDue()
      await Promise.all([run(),run()])
      expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:'Blue lamp — Rs 485.'})
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0][1].body.audit).toMatchObject({orderAction:'none',sentOrder:null})
    })
    it('still requires the older ad after a version 3 check waited for a transcript',async()=>{
      const {run,state,read,args}=await returningBuyer(false,false)
      await previousCheck('history',{version:3})
      read.mockRejectedValueOnce(new Error('temporary read failure'))
      await run()
      expect(await state()).toMatchObject({status:'waiting',why:'verification'})
      // The latest ad alone would otherwise be a valid first-contact price question.
      Object.assign(args.c.thread,{adHistory:[]})
      await pg.exec("delete from inbox_ad_clicks where ad_id='888'; delete from messenger_ad_refs where ad_id='888'")
      await makeRetryDue()
      await run()
      expect(await state()).toMatchObject({decision:'held',status:'protected',why:'history'})
      expect(read).toHaveBeenCalledTimes(2)
      expect(send).not.toHaveBeenCalled()
    })
    it('shares the two retries across thread and transcript errors, even with an intervening delay',async()=>{
      const {run,state,resolve,read}=await review()
      resolve.mockRejectedValueOnce(new Error('thread read interrupted'))
      await run()
      expect(read).not.toHaveBeenCalled()
      expect(await state()).toMatchObject({status:'waiting',why:'verification'})
      await makeRetryDue()
      await run(0)
      expect(await state()).toMatchObject({status:'waiting',why:'capacity'})
      read.mockRejectedValue(new Error('transcript read interrupted'))
      for (let i=0;i<2;i++) {
        await makeRetryDue()
        await run()
      }
      expect(await state()).toMatchObject({status:'protected',why:'history'})
      expect(read).toHaveBeenCalledTimes(2)
      expect(send).not.toHaveBeenCalled()
    })
    it('retries a failed transcript read just twice without claiming or sending the old hold',async()=>{
      const {run,state,read,mark}=await review()
      await previousCheck('unsafe')
      read.mockRejectedValue(new Error('temporary read failure'))
      for (let attempt=1;attempt<=3;attempt++) {
        expect((await run()).checked).toBe(1)
        expect(await state()).toMatchObject({decision:'held',reason:'sales_offer_unverified',
          status:attempt<3?'waiting':'protected',why:attempt<3?'verification':'history'})
        const row=(await pg.query<{review:Record<string,unknown>}>("select assist->'heldReview' as review from inbox_ai_agent_actions where id=1")).rows[0]
        expect(row.review).not.toHaveProperty('claimId')
        expect((await run()).checked).toBe(0)
        await makeRetryDue()
      }
      expect((await run()).checked).toBe(0)
      expect(read).toHaveBeenCalledTimes(3)
      expect(send).not.toHaveBeenCalled()
      expect(mark).not.toHaveBeenCalled()
    })
    it.each([
      ['changed customer text',"update messenger_messages set body='Please cancel' where mid='original'"],
      ['staff reply',"insert into messenger_messages select page_id,psid,'staff','out','Answered' from messenger_messages"],
    ])('checks for a %s after the original transcript read failed',async(_,sql)=>{
      const {run,state,read}=await review()
      await previousCheck('history')
      read.mockRejectedValueOnce(new Error('temporary read failure'))
      await run()
      expect(await state()).toMatchObject({status:'waiting',why:'verification'})
      await pg.exec(sql)
      await makeRetryDue()
      expect((await run()).checked).toBe(1)
      expect(await state()).toMatchObject({decision:'held',reason:'sales_offer_unverified',status:'protected'})
      expect(send).not.toHaveBeenCalled()
    })
    it('retains the old finding across capacity deferral and stops after a failed native check',async()=>{
      const {run,read,state}=await review()
      await previousCheck('unsafe')
      await run(0)
      expect(read).not.toHaveBeenCalled()
      await pg.exec(`update inbox_ai_agent_actions set assist=jsonb_set(assist,'{heldReview,next}','"2000-01-01T00:00:00.000Z"');
        insert into inbox_thread_marks select thread_key from inbox_ai_agent_actions`)
      await run()
      expect(await state()).toMatchObject({status:'protected',why:'history'})
      await pg.exec('truncate inbox_thread_marks')
      expect((await run()).checked).toBe(0)
      expect(read).toHaveBeenCalledTimes(1)
      expect(send).not.toHaveBeenCalled()
    })
    it.each(['manual','other_turn','prior_reply','recruitment','public','order','closed','uncertain'])(
      'never reopens an old %s finding',async reason=>{
        const {run,read}=await review()
        await previousCheck(reason)
        expect((await run()).checked).toBe(0)
        expect(read).not.toHaveBeenCalled()
        expect(send).not.toHaveBeenCalled()
      })
    it.each([
      {claimId:'reserved'},{status:'reserved'},{version:2},{status:'sent'},{at:'unknown'},
      {at:new Date().toISOString()},
    ])('rejects a recent or nonstandard previous decision %#',async extra=>{
      const {run}=await review()
      await previousCheck('history',extra)
      expect((await run()).checked).toBe(0)
      expect(send).not.toHaveBeenCalled()
    })
    it.each([
      "update inbox_ai_agent_actions set reason='complaint_or_after_sales'",
      "update inbox_ai_agent_actions set reason='send_unavailable'",
      "update inbox_ai_agent_actions set reason='agent_has_it'",
      "update inbox_ai_agent_actions set reason='open_order_change'",
      "update inbox_ai_agent_actions set retry_requested_at=now()",
      "update inbox_ai_agent_actions set provider_message_id='unknown'",
      "update inbox_ai_agent_actions set flagged_by='owner'",
      "insert into inbox_ai_agent_thread_controls select thread_key,true from inbox_ai_agent_actions",
      "insert into messenger_messages select page_id,psid,'reply','out','Answered' from messenger_messages",
      "insert into inbox_reply_audits(thread_key) select thread_key from inbox_ai_agent_actions",
      "insert into inbox_thread_marks select thread_key from inbox_ai_agent_actions",
    ])('reapplies all stops to a stale finding · %s',async sql=>{
      const {run}=await review()
      await previousCheck('unsafe')
      await pg.exec(sql)
      await run()
      expect(send).not.toHaveBeenCalled()
    })
    it('interleaves active leads and older retries in the read budget, even on a full pass',async()=>{
      const {args}=await held()
      await pg.exec(`insert into inbox_ai_agent_actions(id,thread_key,inbound_message_id,channel,decision,business,created_at,decided_at,inbound_at,reason,assist)
        select i,thread_key||i::text,'msg'||i,channel,decision,business,created_at,decided_at,inbound_at,reason,
          case when i%2=0 then jsonb_set(assist,'{heldReview}','{"status":"protected","reason":"history","at":"2000-01-01T00:00:00.000Z"}') else assist end
        from inbox_ai_agent_actions cross join generate_series(2,125) i where id=1`)
      const queued=[{key:args.c.key,at:when},...Array.from({length:99},(_,i)=>({key:args.c.key+(i+2),at:when}))]
      const db=pg as unknown as Parameters<typeof nextHolds>[0]
      const batch=await nextHolds(db,[business.code],queued)
      expect(batch).toHaveLength(64)
      expect(batch.filter(x=>Number(x.id)>100)).toHaveLength(16)
      expect(batch.slice(0,8).map(x=>x.id)).toEqual(['1','2','3','101','4','5','6','102'])
    })
    it.each([true,false])('reviews outside list pagination and sends exactly once with an audit WA %s',async wa=>{
      const {run,state,mark}=await review(wa)
      await Promise.all([run(),run()])
      await run()
      expect(await state()).toMatchObject({decision:'sent',status:'sent',why:'product',reply_text:'Which product are you asking about?'})
      expect(send).toHaveBeenCalledTimes(1)
      expect(mark).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0][1].body.audit).toMatchObject({origin:'ai',orderAction:'none',sentOrder:null})
    })
    it.each(['image','document','location'])('checks original media without reading an ID, file or pin · %s',async media=>{
      const {run,state,args,read}=await review(true,'How much?')
      await pg.query(`update whatsapp_messages set type=$1,media_id='media',
        raw=(raw-'text')||jsonb_build_object('type',$1::text,$1::text,jsonb_build_object('id','media','caption',body))`,[media])
      await pg.exec("update inbox_ai_agent_actions set reason='attachment_unread'")
      read.mockResolvedValue({messages:[{...args.messages[0],attachments:[{type:'image',url:null}]}],readVersion:null})
      await run()
      if (media==='image') expect(await state()).toMatchObject({status:'sent',why:'attachment'})
      else expect(send).not.toHaveBeenCalled()
    })
    it('does not re-arm a lost send, even if there is no audit',async()=>{
      const {run,state,mark}=await review()
      send.mockRejectedValueOnce(new Error('lost'))
      expect((await run()).results[0]?.status).toBe('uncertain')
      await run()
      expect(await state()).toMatchObject({decision:'held',reason:'send_unavailable',status:'reserved'})
      expect(mark).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledTimes(1)
    })
    it('checks the whole batch fairly on successive runs without consuming send slots',async()=>{
      const {run,state}=await review()
      await pg.exec(`insert into inbox_ai_agent_actions(id,decision,channel,thread_key,business,created_at,decided_at,inbound_at,reason)
        select x,'held',channel,thread_key||x::text,business,created_at,decided_at-interval '10 seconds',inbound_at,reason
        from inbox_ai_agent_actions cross join generate_series(2,100) x`)
      expect((await run(0)).checked).toBe(64)
      expect((await run(0)).checked).toBe(36)
      expect(await state()).toMatchObject({status:'waiting',why:'capacity'})
      expect((await run()).checked).toBe(0)
      expect(send).not.toHaveBeenCalled()
      await pg.exec(`update inbox_ai_agent_actions set assist=jsonb_set(assist,'{heldReview,next}','"2000-01-01T00:00:00.000Z"') where id=1`)
      expect((await run()).results[0].status).toBe('sent')
    })
    it('does not block existing opt-in product recovery after classifying an older quantity request',async()=>{
      const {run,state,recover}=await review(false,'I want 2')
      await run()
      expect(await state()).toMatchObject({decision:'held',status:'protected'})
      expect(await recover()).toBe('sent')
    })
    it.each([
      "insert into inbox_thread_stars select thread_key from inbox_ai_agent_actions",
      "insert into inbox_ai_agent_presence select thread_key,now() from inbox_ai_agent_actions",
      "insert into recruitment.applicants select channel,business,split_part(thread_key,':',3) from inbox_ai_agent_actions",
      "insert into inbox_reply_audits(thread_key) select thread_key from inbox_ai_agent_actions",
      "insert into inbox_ai_agent_thread_controls select thread_key,true from inbox_ai_agent_actions",
      "update inbox_ai_agent_config set mode='off'",
      "update inbox_ai_agent_actions set retry_requested_at=now()",
      "update inbox_ai_agent_actions set reason='send_unavailable'",
      "update inbox_ai_agent_actions set reason='agent_has_it'",
      "update inbox_ai_agent_actions set delivery_id='existing'",
      "update inbox_ai_agent_actions set reason='no_draft',reason_detail='Out of credits'",
      "update inbox_ai_agent_actions set flagged_at=now()",
      "update inbox_ai_agent_actions set inbound_at=now()-interval '25 hours'",
      "update inbox_ai_agent_actions set assist=assist||'{\"afterSales\":true}'",
      "insert into messenger_messages select page_id,psid,'new','out','Answered' from messenger_messages",
      "insert into messenger_messages select page_id,psid,'stop','in','Stop',null,null,created_at-interval '1 day' from messenger_messages",
      "update messenger_messages set raw=raw||'{\"message_edit\":{}}'",
      "update whatsapp_inbox_numbers set can_send=false",
      "update whatsapp_messages set raw=raw||'{\"referral\":{\"source_id\":\"other\"}}'",
      "insert into deliveries values('assigned','50000000',null)",
    ])('blocks %s',async sql=>{
      const {run,mark}=await review(/whatsapp|deliveries/.test(sql))
      await pg.exec(sql)
      await run()
      expect(mark).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })
    it('checks staff replies arriving between transcript read and reservation',async()=>{
      const {run,read,args}=await review()
      read.mockImplementationOnce(async()=>{
        await pg.exec("insert into messenger_messages select page_id,psid,'human','out','Hello' from messenger_messages")
        return {messages:args.messages,readVersion:null}
      })
      await run()
      expect(send).not.toHaveBeenCalled()
    })
    async function priceAfterGap(wa:boolean,history=true,oldQuote='Blue lamp is Rs 475. Free delivery.',text='Can you check the price of a product?',followUp=false) {
      const ctx=await review(wa,text)
      Object.assign(ctx.args.c.thread,{adId:'999',product:'Blue lamp',productId:'111',adClickedAt:when,
        snippet:text,messageCount:history?3:1})
      await pg.exec(`insert into products(id,name,price,is_active,has_variants,is_b1g1,sold_out)
        values('111','Blue lamp',485,true,false,false,false);
        update inbox_ai_agent_actions set assist=jsonb_set(assist,'{order,qty}','1')`)
      await pg.query("insert into page_post_ads(ad_id,page_id,product_id,match_confidence) values('999',$1,'111','exact')",[pageId])
      if (wa) await pg.exec(`
        update whatsapp_conversations set first_ad_id='999',latest_ad_id='999',latest_ad_at=last_message_at;
        update whatsapp_messages set ad_id='999',ad_source_type='ad',raw=raw||'{"referral":{"source_id":"999","source_type":"ad"}}'::jsonb`)
      else await pg.exec(`
        update messenger_conversations set ad_id='999',product_id='111',product='Blue lamp';
        update messenger_messages set raw=raw||'{"referral":{"ad_id":"999"}}'::jsonb`)
      await pg.query(`insert into inbox_ad_clicks(channel,page_id,phone_number_id,customer_id,ad_id,clicked_at)
        values($1,$2,$3,$4,'999',$5)`,[wa?'whatsapp':'messenger',wa?null:pageId,wa?phoneNumberId:null,person,when])
      if (!history) return ctx
      const earlier=Date.parse(when)-(followUp?600_000:3*86_400_000)
      const previous=[
        {id:'old-in',text:'Price?',fromBusiness:false,attachments:[],createdAt:new Date(earlier-60_000).toISOString()},
        {id:'old-out',text:oldQuote,fromBusiness:true,attachments:[],createdAt:new Date(earlier).toISOString()},
      ]
      ctx.args.messages.unshift(...previous)
      for (const m of previous) {
        const direction=m.fromBusiness?'out':'in'
        if (wa) await pg.query(`insert into whatsapp_messages(phone_number_id,wa_id,id,direction,type,body,raw,status,created_at)
          values($1,$2,$3,$4,'text',$5,$6,$7,$8)`,[phoneNumberId,person,m.id,direction,m.text,
            {id:m.id,from:person,type:'text',text:{body:m.text},timestamp:String(Date.parse(m.createdAt)/1000),
              _inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false}},m.fromBusiness?'sent':null,m.createdAt])
        else await pg.query(`insert into messenger_messages(page_id,psid,mid,direction,body,raw,created_at)
          values($1,$2,$3,$4,$5,$6,$7)`,[pageId,person,m.id,direction,m.text,
            {sender:{id:person},recipient:{id:pageId},message:{mid:m.id,text:m.text},timestamp:Date.parse(m.createdAt)},m.createdAt])
      }
      await pg.query(`insert into inbox_ai_agent_actions(id,thread_key,inbound_message_id,decision,channel,business,provider_message_id,audit_id,reply_text,inbound_at,customer_text)
        select 2,thread_key,'old-in','sent',channel,business,'old-out',81,$1,$2,'Price?' from inbox_ai_agent_actions where id=1`,
        [oldQuote,previous[0].createdAt])
      await pg.query(`insert into inbox_reply_audits(id,thread_key,channel,business,user_id,created_at,origin,sent_text,order_action,customer_text)
        select 81,thread_key,channel,business,$1,$2,'ai',$3,'none','Price?' from inbox_ai_agent_actions where id=1`,
        [identity,previous[1].createdAt,oldQuote])
      if (followUp) {
        const first=previous[0].createdAt
        ctx.args.c.thread.adClickedAt=first
        await pg.query('update inbox_ad_clicks set clicked_at=$1',[first])
        await pg.exec("update page_post_ads set ad_name='MBM - Blue lamp - 1'")
        if (wa) {
          await pg.query('update whatsapp_conversations set latest_ad_at=$1',[first])
          await pg.exec(`update whatsapp_messages set ad_id=null,ad_source_type=null,raw=raw-'referral' where id='original';
            update whatsapp_messages set ad_id='999',ad_source_type='ad',raw=raw||'{"referral":{"source_id":"999","source_type":"ad"}}' where id='old-in'`)
        } else await pg.exec(`update messenger_messages set raw=raw-'referral' where mid='original';
            update messenger_messages set raw=raw||'{"referral":{"ad_id":"999"}}' where mid='old-in'`)
      }
      return ctx
    }
    const quoteOne='Blue lamp is Rs 485, including free home delivery. Would you like to order one?'
    const twoQuestion='Two please! How much will it cost?'
    it.each(['verified','first WhatsApp','first Messenger','missing','changed','invalid','earlier','product mismatch','live order'])(
      'only accepts proven Quick Order defaults on a held quantity quote · %s',async mode=>{
        const first=mode.startsWith('first')
        const {run,state}=first ? await priceAfterGap(mode==='first WhatsApp',false,undefined,'I want to buy two')
          : await priceAfterGap(true,true,quoteOne,twoQuestion,true)
        if(first) await pg.exec("update page_post_ads set ad_name='MBM - Blue lamp - 1'")
        const day=mode==='invalid'?'2099-02-29':mode==='earlier'?'2001-01-01':when.slice(0,10)
        const marker=mode==='missing'?{}:{quoteDefaultDate:mode==='changed'?'2099-01-01':day}
        const order={deliveryDate:day,productName:'Blue lamp',productId:mode==='product mismatch'?null:'111',qty:2,amount:970}
        await pg.query(`update inbox_ai_agent_actions set assist=jsonb_set(assist||$1::jsonb,'{order}',(assist->'order')||$2::jsonb) where id=1`,[marker,order])
        if(mode==='live order') await pg.exec("insert into deliveries values('assigned','50000000','')")
        await Promise.all([run(),run()])
        if(first || mode==='verified') {
          expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:'Blue lamp — Rs 970 for 2 units, including free home delivery.'})
          expect(send).toHaveBeenCalledTimes(1)
          expect(send.mock.calls[0][1].body.audit).toMatchObject({orderAction:'none',sentOrder:null})
        } else {
          expect(send).not.toHaveBeenCalled()
          expect(await state()).toMatchObject({decision:'held'})
        }
      })

    it.each([true,false])('verifies the previous AI invitation and current two-unit tier only once · WA %s',async wa=>{
      const {run,state}=await priceAfterGap(wa,true,quoteOne,twoQuestion,true)
      await pg.exec(`update products set bundle_prices='{"2":850}'`)
      await pg.exec(`update inbox_ai_agent_actions set assist=jsonb_set(assist,'{order,amount}','485') where id=1`)
      await previousCheck('history',{version:2,recheckOf:{reason:'unsafe',at:when}})
      await run(0)
      await pg.exec(`update inbox_ai_agent_actions set assist=jsonb_set(assist,'{heldReview,next}','"2000-01-01T00:00:00.000Z"') where id=1`)
      await Promise.all([run(),run()])
      expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:'Blue lamp — Rs 850 for 2 units, including free home delivery.'})
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0][1].body.audit).toMatchObject({orderAction:'none',sentOrder:null})
      expect((await run()).checked).toBe(0)
    })
    it.each([
      "update whatsapp_messages set raw=raw-'referral' where id='old-in'",
      "update whatsapp_messages set ad_id='999' where id='original'",
      "update inbox_reply_audits set origin='manual'",
      "update inbox_ai_agent_actions set reply_text='Something else' where id=2",
      "update products set price=495",
      "update inbox_ai_agent_actions set assist=jsonb_set(assist,'{order,amount}','9999') where id=1",
      "update inbox_ai_agent_actions set assist=jsonb_set(assist,'{order,qty}','5') where id=1",
      "insert into deliveries values('assigned','50000000','')",
      "insert into inbox_thread_marks select thread_key from inbox_ai_agent_actions where id=1",
      "insert into recruitment.control values('{\"adIds\":[\"999\"]}')",
      "update inbox_ai_agent_actions set assist=assist||'{\"deliveryPinCheck\":{\"state\":\"review\"}}' where id=1",
    ])('cannot revive an unverified follow-up after the version change · %s',async sql=>{
      const {run,state}=await priceAfterGap(true,true,quoteOne,twoQuestion,true)
      await previousCheck('history',{version:2})
      await pg.exec(sql)
      await run()
      await pg.exec(`update inbox_ai_agent_actions set assist=jsonb_set(assist,'{heldReview,at}','"2000-01-01T00:00:00.000Z"') where id=1`)
      expect((await run()).checked).toBe(0)
      expect(await state()).toMatchObject({decision:'held'})
      expect(send).not.toHaveBeenCalled()
    })
    it.each(['set','bonus','wrong label','wrong deal','unreadable','unknown marker','wrong id','new reply','order','missing click'])(
      'requires a native ad and the exact advertised offer on an incomplete WhatsApp price lookup · %s',async mode=>{
        const {run,args,state}=await priceAfterGap(true,false)
        const bonus=mode==='bonus'
        const label=bonus?'Blue lamp - B1G1':'Blue lamp - Set of 3'
        Object.assign(args.c.thread,{product:mode==='wrong label'?'Red lamp - Set of 3':label,adName:label})
        await pg.exec(`update inbox_ai_agent_actions set reason='attachment_unread',
          assist=assist||'{"code":"CONTEXT_INCOMPLETE","order":null,"error":"Review messages"}'`)
        await previousCheck('unsafe',{version:2,...(mode==='unknown marker'?{extra:true}:{})})
        await pg.exec(bonus?"update products set is_b1g1=true":"update products set price=0,bundle_prices='{\"3\":485}'")
        await pg.query('update page_post_ads set ad_name=$1',[mode==='wrong deal'?'Blue lamp - B1G1':label])
        if(mode==='unreadable') await pg.exec("update whatsapp_messages set raw=raw||'{\"location\":{}}'")
        if(mode==='wrong id') await pg.exec("update page_post_ads set product_id='222'")
        if(mode==='new reply') await pg.exec("insert into whatsapp_messages(phone_number_id,wa_id,id,direction,type,body,created_at) select phone_number_id,wa_id,'later','out','text','Hello',now() from whatsapp_messages")
        if(mode==='order') await pg.exec("insert into deliveries values('pending','50000000','')")
        if(mode==='missing click') await pg.exec("truncate inbox_ad_clicks")
        await run()
        if(mode==='set'||bonus) {
          expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:bonus
            ?'Blue lamp (Buy 1 Get 1 Free) — Rs 485.':'Blue lamp (Set of 3) — Rs 485.'})
          expect(send).toHaveBeenCalledTimes(1)
        } else expect(send).not.toHaveBeenCalled()
      })
    it('accepts the catalogue piece count for an exact advertised set',async()=>{
      const {run,args,state}=await priceAfterGap(false,false,undefined,'Hello! Can I get more info on this?')
      args.c.thread.product='Blue lamp - Set of 3'
      await pg.exec(`update products set price=0,bundle_prices='{"3":485}'; update page_post_ads set ad_name='MBM - Blue lamp - Set of 3 - 1';
        update inbox_ai_agent_actions set assist=jsonb_set(assist,'{order,qty}','3')`)
      await run()
      expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:'Blue lamp (Set of 3) — Rs 485.'})
    })
    it.each([true,false])('quotes the verified ad and discount once on a first info request · WA %s',async wa=>{
      const {run,state}=await priceAfterGap(wa,false,undefined,wa?'Hello! Can I get more info on this?':'Hello! Can I get more info on this and price')
      await previousCheck('unsafe')
      await pg.exec("update page_post_ads set ad_name='MBM - Blue lamp - 2'; update products set bundle_prices='{\"3\":999}'")
      await Promise.all([run(),run()])
      await run()
      expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:'Blue lamp — Rs 485 for one or Rs 999 for 3.'})
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0][1].body.audit).toMatchObject({orderAction:'none',sentOrder:null})
    })
    it.each(['edit','missing referral','changed discount','new staff reply','job ad','opt out','mixed enquiry'])(
      'protects an ad greeting from an invalid quote · %s',async mode=>{
        const text='Hello! Can I get more info on this and price'+(mode==='opt out'?' STOP':mode==='mixed enquiry'?' and change my order':'')
        const {run}=await priceAfterGap(true,false,undefined,text)
        await pg.exec("update page_post_ads set ad_name='Blue lamp'; update products set bundle_prices='{\"2\":850}'")
        if(mode==='edit') await pg.exec("update whatsapp_messages set raw=raw||'{\"edit\":true}'")
        if(mode==='missing referral') await pg.exec("update whatsapp_messages set raw=raw-'referral'")
        if(mode==='job ad') await pg.exec("insert into recruitment.control values('{\"adIds\":[\"999\"]}')")
        if(mode==='changed discount') verify.mockImplementationOnce(async()=>{await pg.exec("update products set bundle_prices='{\"2\":950}'");return null})
        if(mode==='new staff reply') verify.mockImplementationOnce(async()=>{await pg.exec("insert into inbox_reply_audits(thread_key) select thread_key from inbox_ai_agent_actions");return null})
        await run()
        expect(send).not.toHaveBeenCalled()
      })
    it.each(['bundle','bonus','no referral','new colour','changed offer','changed price','changed tier'])(
      'rechecks the linked deal immediately before a held reply · %s',async mode=>{
        const {run,state}=await priceAfterGap(true,false)
        const pack=mode==='bundle'||mode==='changed tier'
        await pg.exec(pack
          ? "update products set price=0,bundle_prices='{\"3\":485}'; update page_post_ads set ad_name='MBM - Blue lamp - Set of 3 - 1'"
          : "update products set is_b1g1=true; update page_post_ads set ad_name='MBM - Blue lamp - B1G1 - 1'")
        if (mode==='no referral') await pg.exec("update whatsapp_messages set raw=raw-'referral'")
        verify.mockImplementationOnce(async()=>{
          if (mode==='new colour') await pg.exec("insert into product_variants values('111',true)")
          if (mode==='changed offer') await pg.exec("update products set is_b1g1=false")
          if (mode==='changed price') await pg.exec('update products set price=600')
          if (mode==='changed tier') await pg.exec("update products set bundle_prices='{\"3\":600}'")
          return null
        })
        await run()
        await run()
        if (mode==='bundle'||mode==='bonus') {
          expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:pack
            ? 'Blue lamp (Set of 3) — Rs 485.' : 'Blue lamp (Buy 1 Get 1 Free) — Rs 485.'})
          expect(send).toHaveBeenCalledTimes(1)
        } else expect(send).not.toHaveBeenCalled()
      })
    async function returningBuyer(wa:boolean,history=true,text='Price?',earlier='Red mug is Rs 345. Free delivery.') {
      const ctx=await priceAfterGap(wa,history,earlier,text)
      const old=history?ctx.args.messages[0].createdAt:new Date(Date.parse(when)-3*86400_000).toISOString()
      Object.assign(ctx.args.c.thread,{adHistory:[
        {adId:'999',productId:'111',product:'Blue lamp',adName:'Blue lamp',clickedAt:when},
        {adId:'888',productId:null,product:null,adName:'Red mug',clickedAt:old},
      ]})
      await pg.exec(`insert into products(id,name,price,is_active) values('222','Red mug',345,true);
        update page_post_ads set ad_name='Blue lamp'`)
      await pg.query("insert into page_post_ads(ad_id,page_id,product_id,match_confidence,ad_name) values('888',$1,'222','exact','Red mug')",[pageId])
      await pg.query(`insert into inbox_ad_clicks(channel,page_id,phone_number_id,customer_id,ad_id,clicked_at)
        values($1,$2,$3,$4,'888',$5)`,[wa?'whatsapp':'messenger',wa?null:pageId,wa?phoneNumberId:null,person,old])
      if (wa) await pg.exec(`update whatsapp_conversations set first_ad_id='888';
        update whatsapp_messages set ad_id='888',ad_source_type='ad',raw=raw||'{"referral":{"source_id":"888","source_type":"ad"}}' where id='old-in'`)
      else {
        await pg.query("insert into messenger_ad_refs values($1,$2,'888')",[pageId,person])
        await pg.exec(`update messenger_messages set raw=raw||'{"referral":{"ad_id":"888"}}' where mid='old-in'`)
      }
      return ctx
    }
    it.each([
      ['Red mug is Rs 345, including free home delivery. Would you like to order one?',1],
      ['Red mug est à Rs 345, livraison gratuite à domicile. Souhaitez-vous commander ?',1],
      ['Red mug is Rs 345, including free home delivery. Would you like to order one? Cancelled.',0],
      ['Other product is Rs 345, including free home delivery. Would you like to order one?',0],
    ] as const)('requires an exact audited invitation from the earlier ad %s',async(earlier,n)=>{
      const {run}=await returningBuyer(true,true,'Price?',earlier)
      await run()
      expect(send).toHaveBeenCalledTimes(n)
    })
    it.each([[true,true],[false,true],[true,false],[false,false]])('uses only the latest verified price after another ad (WA %s, earlier exchange %s)',async(wa,history)=>{
      const {run,state}=await returningBuyer(wa,history)
      await previousCheck('history',{version:3})
      await Promise.all([run(),run()])
      expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:'Blue lamp — Rs 485.'})
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0][1].body.audit).toMatchObject({orderAction:'none',sentOrder:null})
      expect((await run()).checked).toBe(0)
    })
    it.each([
      [true,"update whatsapp_conversations set latest_ad_id='888'"],
      [true,"update whatsapp_messages set raw=raw-'referral' where id='original'"],
      [true,"update whatsapp_messages set raw=raw-'referral' where id='old-in'"],
      [true,"update inbox_ad_clicks set clicked_at=now()-interval '1 hour' where ad_id='888'"],
      [true,"insert into deliveries values ('pending','50000000',null)"],
      [true,"update inbox_reply_audits set origin='manual'"],
      [false,"update messenger_messages set raw=raw-'referral' where mid='original'"],
      [false,"update messenger_messages set raw=raw-'referral' where mid='old-in'"],
      [false,"insert into messenger_messages select page_id,psid,'reply','out','Hello' from messenger_messages where mid='original'"],
      [false,"update messenger_ad_refs set ad_id='other'"],
      [false,"insert into recruitment.control values ('{\"adIds\":[\"888\"]}')"],
      [false,"update page_post_ads set match_confidence='weak' where ad_id='888'"],
      [false,"update inbox_ai_agent_actions set reason='send_unavailable' where id=1"],
    ] as const)('keeps cross-ad holds protected when source evidence differs (WA %s, %s)',async(wa,sql)=>{
      const {run,state}=await returningBuyer(wa)
      await previousCheck('history',{version:3})
      await pg.exec(sql)
      await run()
      await pg.exec(`update inbox_ai_agent_actions set assist=jsonb_set(assist,'{heldReview,at}','"2000-01-01T00:00:00.000Z"') where id=1`)
      expect((await run()).checked).toBe(0)
      expect(await state()).toMatchObject({decision:'held'})
      expect(send).not.toHaveBeenCalled()
    })
    it.each(['Price? Cancel mine','Need two','Please change my order','The other one?','Price of that red mug?'])('does not guess past-ad intent for %s',async text=>{
      const {run}=await returningBuyer(false,true,text)
      await run()
      expect(send).not.toHaveBeenCalled()
    })
    it.each([true,false])('answers a fresh linked price question after an audited quote exactly once (WA %s)',async wa=>{
      const {run,state}=await priceAfterGap(wa)
      await run()
      await run()
      expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:'Blue lamp — Rs 485.'})
      expect(send).toHaveBeenCalledTimes(1)
    })
    it.each([true,false])('rechecks a spurious unread hold only on an all-text native transcript (WA %s)',async wa=>{
      const {run,state}=await priceAfterGap(wa,false)
      await pg.exec(`update inbox_ai_agent_actions set reason='attachment_unread',
        assist=assist||'{"code":"ATTACHMENT_UNREAD","order":null,"error":"could not be opened"}'`)
      await run()
      expect(await state()).toMatchObject({decision:'sent',why:'price'})
      expect(send).toHaveBeenCalledTimes(1)
    })
    it.each([
      [true,`update whatsapp_messages set raw=raw||'{"video":{}}' where id='original'`],
      [true,`update whatsapp_messages set raw=raw||'{"location":{}}' where id='old-in'`],
      [false,`update messenger_messages set attachments='[{"type":"image"}]' where mid='old-out'`],
      [false,`update messenger_messages set raw=raw-'referral' where mid='original'`],
      [true,`update whatsapp_messages set raw=raw-'referral' where id='original'`],
      [true,`update inbox_ad_clicks set clicked_at=clicked_at-interval '3 days'`],
      [true,`insert into deliveries values('assigned','50000000','')`],
      [true,`delete from inbox_reply_audits`],
      [false,`update inbox_reply_audits set origin='manual'`],
      [true,`update inbox_reply_audits set customer_text='Cancel it'`],
      [false,`update inbox_ai_agent_actions set assist=assist||'{"code":"CONTEXT_INCOMPLETE"}' where id=1`],
      [false,`insert into inbox_ai_agent_presence select thread_key,now() from inbox_ai_agent_actions where id=1`],
      [false,`insert into messenger_messages select page_id,psid,'human','out','Hello' from messenger_messages where mid='original'`],
    ] as const)('does not bypass native checks for a held price request (WA %s, %s)',async(wa,sql)=>{
      const {run,state}=await priceAfterGap(wa)
      await pg.exec(`update inbox_ai_agent_actions set reason='attachment_unread',
        assist=assist||'{"code":"ATTACHMENT_UNREAD","order":null,"error":"could not be opened"}' where id=1`)
      await pg.exec(sql)
      await run()
      expect(send).not.toHaveBeenCalled()
      expect(await state()).toMatchObject({decision:'held',why:expect.any(String)})
    })
    it.each(['earlier cancellation','identical answer','short gap','open order','extra message','old ad','unavailable'])(
      'keeps the hold when the price question has %s',async mode=>{
        const {run,args,state}=await priceAfterGap(false,true,mode==='identical answer'?'Blue lamp — Rs 485.':undefined)
        if(mode==='earlier cancellation') args.messages[0].text='Cancel the order'
        if(mode==='short gap') args.messages[1].createdAt=new Date(Date.parse(when)-30*3_600_000).toISOString()
        if(mode==='open order') Object.assign(args.c.thread,{orderOnFile:true})
        if(mode==='extra message') args.messages.splice(2,0,{...args.messages[2],id:'later',text:'I have an issue'})
        if(mode==='old ad') args.c.thread.adClickedAt=args.messages[0].createdAt
        if(mode==='unavailable') Object.assign(args.messages[0],{unavailable:true})
        await run()
        expect(send).not.toHaveBeenCalled()
        expect(await state()).toMatchObject({decision:'held',status:'protected'})
      })
    it.each(['simple','variant','sold_out','job','bundle','duplicate link','price change'])('quotes only a unique current simple ad price for %s',async mode=>{
      const {run,args,state}=await review()
      Object.assign(args.c.thread,{adId:'999',product:'Blue lamp',productId:'111',adClickedAt:when})
      await pg.query("insert into products values ('111','Blue lamp',485,true,null,$1,$2,$3)",[mode==='variant',mode==='bundle',mode==='sold_out'])
      await pg.query("insert into page_post_ads values('999',$1,'111','exact')",[pageId])
      await pg.exec("update messenger_conversations set ad_id='999',product_id='111',product='Blue lamp'")
      if (mode==='job') await pg.exec(`insert into recruitment.control values('{"adIds":["999"]}')`)
      if (mode==='duplicate link') await pg.query("insert into page_post_ads values('999',$1,'222','strong')",[pageId])
      if (mode==='price change') verify.mockResolvedValueOnce('price changed')
      await run()
      if(mode==='simple') expect(await state()).toMatchObject({decision:'sent',why:'price',reply_text:'Blue lamp — Rs 485.'})
      else expect(send).not.toHaveBeenCalled()
    })
  })

  describe('live approvals for new messages and separate optional rechecks',()=>{
    const phrase='can i buy one'
    const approvedAt = new Date(Date.parse(when)-10_000).toISOString()
    beforeAll(async()=>{
      await pg.exec(`
        create schema mbm_mega_wording;
        create table mbm_mega_wording.approvals(id text, area text, phrase text, activated_at timestamptz,
          revoked_at timestamptz, rule_version integer, include_held boolean not null default false);`)
      vi.stubEnv('BUILD_AT',approvedAt)
      vi.stubEnv('VERCEL_ENV','production')
    })
    beforeEach(async()=>{
      staff.mockReset().mockResolvedValue({ready:true})
      await pg.exec('truncate mbm_mega_wording.approvals')
      await pg.query("insert into mbm_mega_wording.approvals values ('approved','sales',$1,$2,null,1)",[phrase,approvedAt])
    })
    async function fresh(wa=false, text='Can I buy one?'){
      const {args,assist}=await held(wa,text)
      await pg.exec(`update inbox_ai_agent_actions set decision='pending',decided_at=null,reason=null,
        reason_detail=null,reply_text=null,assist=null`)
      const lookup=()=>liveProductRule(args.c,args.messages,assist)
      const reserve=async()=>{
        const rule=await lookup()
        if(!rule) throw Error('Expected an initial approval')
        return ()=>reserveLiveQuestion(args.c,args.messages[0],1,rule,identity)
      }
      return {lookup,reserve,args,assist}
    }
    it.each([false,true])('locks and consumes only the exact pending action once (WA %s)',async wa=>{
      const {reserve}=await fresh(wa)
      const claim=await reserve()
      expect(await claim()).toBe(true)
      expect(staff).toHaveBeenCalledTimes(2)
      expect(staff).toHaveBeenLastCalledWith(expect.anything(),business.code,wa?'whatsapp':'messenger',phrase)
      expect(await claim()).toBe(false)
      expect((await pg.query('select decision,reason,assist from inbox_ai_agent_actions')).rows[0])
        .toEqual({decision:'held',reason:'send_unavailable',assist:{liveWordingId:'approved'}})
    })
    const activatedAfterHold = new Date(Date.parse(decision)+60_000).toISOString()
    async function optIn() {
      await pg.query("update mbm_mega_wording.approvals set activated_at=$1, include_held=true",[activatedAfterHold])
    }
    it('keeps earlier holds out of the spare queue unless separately opted in',async()=>{
      const {args,recover}=await held(false,'Can I buy one?')
      await pg.query("update mbm_mega_wording.approvals set activated_at=$1",[activatedAfterHold])
      expect(possibleClarification(args.c)).toBe(false)
      expect(possibleClarification(args.c,true)).toBe(true)
      expect(await recoveryCandidates([args.c])).toEqual([])
      expect(await recover()).toBe('skip')
      expect(staff).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })
    it.each([false,true])('recovers a matching prior hold exactly once and preserves its original reason and approval ID (WA %s)',async wa=>{
      const {args,recover}=await held(wa,'Can I buy one?')
      await optIn()
      expect(await recoveryCandidates([args.c])).toEqual([args.c])
      expect(await recover()).toBe('sent')
      expect(await recover()).toBe('skip')
      expect(staff).toHaveBeenCalledExactlyOnceWith(expect.anything(),business.code,wa?'whatsapp':'messenger',phrase)
      expect(send).toHaveBeenCalledExactlyOnceWith(http,expect.objectContaining({
        body:expect.objectContaining({[wa?'message':'text']:answer,audit:expect.objectContaining({orderAction:'none',aiOrder:null,sentOrder:null})}),
      }))
      expect((await pg.query('select decision,assist from inbox_ai_agent_actions')).rows[0]).toMatchObject({
        decision:'sent',assist:{liveWordingId:'approved',productClarification:{originalReason:'sales_offer_unverified'}},
      })
    })
    it.each(["id='replacement'","activated_at=now()","include_held=false","revoked_at=now()"])('checks the same activation again under lock after %s',async change=>{
      const {recover}=await held(false,'Can I buy one?')
      await optIn()
      beforeTransaction.mockImplementationOnce(()=>pg.exec('update mbm_mega_wording.approvals set '+change))
      expect(await recover()).toBe('skip')
      expect(beforeTransaction).toHaveBeenCalledOnce()
      expect(staff).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })
    it('skips an opted-in matching hold once the safe reply window has closed',async()=>{
      const {args,recover}=await held(true,'Can I buy one?')
      await optIn()
      const old = new Date(Math.floor(Date.now()/1000-23*3600-51*60)*1000)
      args.c.thread.updatedAt=args.messages[0].createdAt=old.toISOString()
      await pg.query('update inbox_ai_agent_actions set inbound_at=$1',[old])
      await pg.query('update whatsapp_messages set created_at=$1,raw=raw||$2::jsonb',[old,{timestamp:String(+old/1000)}])
      await pg.query('update whatsapp_conversations set last_message_at=$1,last_inbound_at=$1',[old])
      expect(await recover()).toBe('skip')
      expect(staff).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })
    it('never retries an uncertain send after an opted-in hold',async()=>{
      const {recover}=await held(true,'Can I buy one?')
      await optIn()
      send.mockRejectedValueOnce(Error('timeout'))
      expect(await recover()).toBe('uncertain')
      expect(await recover()).toBe('skip')
      expect(send).toHaveBeenCalledTimes(1)
      expect((await pg.query("select reason,assist->>'liveWordingId' as approval from inbox_ai_agent_actions")).rows[0])
        .toEqual({reason:'send_unavailable',approval:'approved'})
    })
    it('does not let a new opt-in resurrect an earlier revoked approval',async()=>{
      const {recover}=await held(false,'Can I buy one?')
      await optIn()
      await pg.exec(`insert into mbm_mega_wording.approvals select 'old',area,phrase,activated_at-interval '50 seconds',
        activated_at-interval '1 second',rule_version,true from mbm_mega_wording.approvals`)
      expect(await recover()).toBe('skip')
      expect(send).not.toHaveBeenCalled()
    })
    it('requires the prior hold strictly before activation, and current staff consensus',async()=>{
      const {recover}=await held(false,'Can I buy one?')
      await optIn()
      for (const date of [approvedAt,when,decision]) {
        await pg.query('update mbm_mega_wording.approvals set activated_at=$1',[date])
        expect(await recover()).toBe('skip')
      }
      expect(staff).not.toHaveBeenCalled()
      await optIn()
      staff.mockResolvedValueOnce({ready:false})
      expect(await recover()).toBe('skip')
      expect(send).not.toHaveBeenCalled()
    })
    it.each([
      "update mbm_mega_wording.approvals set revoked_at=clock_timestamp()",
      "update mbm_mega_wording.approvals set phrase='can i buy two'",
      "update mbm_mega_wording.approvals set area='rider'",
      "update inbox_ai_agent_actions set reason='standby_model'",
      "update inbox_ai_agent_actions set reason_detail='Unverified product'",
      "update inbox_ai_agent_actions set reply_text='Your order is confirmed.'",
      "update inbox_ai_agent_actions set retry_requested_at=now()",
      "insert into inbox_ai_agent_presence select thread_key,now() from inbox_ai_agent_actions",
      "insert into recruitment.turns select channel,inbound_message_id from inbox_ai_agent_actions",
      "insert into messenger_messages select page_id,psid,'staff','out','Answered' from messenger_messages",
      "update messenger_messages set attachments='[{}]'",
      "update messenger_conversations set ad_id='ad'",
      "update inbox_ai_agent_config set mode='off'",
      "insert into deliveries values('pending','50000000',null)",
    ])('keeps protected holds untouched even after opt-in for %s',async sql=>{
      const {recover}=await held(/deliveries/.test(sql),'Can I buy one?')
      await optIn()
      await pg.exec(sql)
      expect(await recover()).toBe('skip')
      expect(send).not.toHaveBeenCalled()
      expect((await pg.query("select decision,assist ? 'liveWordingId' as used from inbox_ai_agent_actions")).rows[0])
        .toEqual({decision:'held',used:false})
    })
    it.each(['No im asking for the work application','Can I buy one? I want to be a rider','Can I buy one bike?'])('skips job corrections and other sales text %s',async text=>{
      const {recover}=await held(true,text)
      await optIn()
      expect(await recover()).toBe('skip')
      expect(staff).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })
    it.each(['I want 2','Can I get one?','Can I buy two?','Can I buy one fan?','Can I buy one? Job','How do I become a courier?'])('rejects static, other or mixed phrase %s',async text=>{
      const {lookup}=await fresh(false,text)
      expect(await lookup()).toBeNull()
      expect(staff).not.toHaveBeenCalled()
    })
    it('requires the exact verified draft, no product or ad, and a turn strictly after activation',async()=>{
      const {lookup,args,assist}=await fresh()
      args.c.thread.adId='ad'
      expect(await lookup()).toBeNull()
      args.c.thread.adId=null
      const draft=assist.reply
      assist.reply='What item do you want? It is Rs 35.'
      expect(await lookup()).toBeNull()
      assist.reply=draft
      await pg.query('update mbm_mega_wording.approvals set activated_at=$1',[when])
      expect(await lookup()).toBeNull()
      expect(staff).not.toHaveBeenCalled()
    })
    it('requires current staff evidence both initially and at send time',async()=>{
      const {lookup,reserve}=await fresh(true)
      staff.mockResolvedValueOnce({ready:false})
      expect(await lookup()).toBeNull()
      const claim=await reserve()
      staff.mockResolvedValueOnce({ready:false})
      expect(await claim()).toBe(false)
    })
    it.each([
      "update mbm_mega_wording.approvals set revoked_at=now()",
      "update mbm_mega_wording.approvals set id='reactivated'",
      "update mbm_mega_wording.approvals set activated_at=now()",
      "update inbox_ai_agent_config set mode='off'",
      "update profiles set approved=false",
      "insert into inbox_ai_agent_presence select thread_key,now() from inbox_ai_agent_actions",
      "insert into recruitment.turns select channel,inbound_message_id from inbox_ai_agent_actions",
      `update messenger_messages set raw=raw||'{"referral":{}}'`,
      "update messenger_messages set attachments='[{}]'",
      "insert into messenger_messages select page_id,psid,'other','out','Reply' from messenger_messages",
      `update whatsapp_messages set raw=raw||'{"context":{}}'`,
      "insert into deliveries values('pending','50000000',null)",
      "update inbox_ai_agent_actions set retry_requested_at=now()",
    ])('prevents an approved reply after %s',async sql=>{
      const {reserve}=await fresh(/whatsapp|deliveries/.test(sql))
      const claim=await reserve()
      await pg.exec(sql)
      expect(await claim()).toBe(false)
      expect((await pg.query('select decision,reason from inbox_ai_agent_actions')).rows[0])
        .toEqual({decision:'held',reason:'sales_offer_unverified'})
    })
  })
})
