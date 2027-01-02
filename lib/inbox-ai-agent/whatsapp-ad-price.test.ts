import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { currentEnquiry, ENQUIRY_GAP } from '@/lib/inbox/thread-subject'
import { freshReadableWhatsAppText, isUnreadableRow } from '@/lib/whatsapp/draft-policy'
import { AI_AGENT_BUSINESSES } from './contract'
import { verifiedWhatsAppAdPrice } from './whatsapp-ad-price'

const connect=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/messenger/pg',()=>({connectInboxDatabase:connect}))
const pg=new PGlite()
const {phoneNumberId,pageId,code}=AI_AGENT_BUSINESSES[0]
const context={phoneNumberId,waId:'23050000000',contextVersion:8}
const text='Can you check the price of a product?'
const name='Soap Dispenser Scrubber - Set of 3'
const adId='200001'
const at=Math.floor(Date.now()/1000)*1000-180000
const turn={text,from:'customer' as const,at}
const product={id:'test',name}
const input={context,turn,adId,pageId,business:code,clickedAt:new Date(at).toISOString(),product}
const run=()=>verifiedWhatsAppAdPrice(input)

beforeAll(async()=>{
  await pg.exec(`
    create schema recruitment;
    create table recruitment.control(settings jsonb);
    insert into recruitment.control values ('{"adIds":[]}');
    create table products(id text,name text,price numeric,bundle_prices jsonb,sold_out boolean default false,
      has_variants boolean default false,is_b1g1 boolean default false,is_active boolean default true);
    alter table products add column promo_price numeric;
    create table product_variants(product_id text,is_active boolean);
    create table page_post_ads(page_id text,ad_id text,post_id text,product_id text,match_confidence text,ad_name text);
    create table whatsapp_messages(phone_number_id text,wa_id text,id text,created_at timestamptz,direction text,
      type text,body text,ad_id text,ad_source_type text,raw jsonb,media_id text,status text,error text);
    create table whatsapp_conversations(phone_number_id text,wa_id text,latest_ad_id text,latest_ad_name text,
      latest_ad_at timestamptz,last_inbound_at timestamptz,last_message_at timestamptz,activity_version int);
    create table inbox_ad_clicks(channel text,phone_number_id text,customer_id text,ad_id text,clicked_at timestamptz);
  `)
  connect.mockResolvedValue({query:(sql:string,values:unknown[])=>pg.query(sql,values),end:async()=>{}})
})
beforeEach(async()=>{
  await pg.exec(`truncate products,product_variants,page_post_ads,whatsapp_messages,whatsapp_conversations,inbox_ad_clicks;
    update recruitment.control set settings='{"adIds":[]}'`)
  await pg.query("insert into products(id,name,price) values('test',$1,475)",[name])
  await pg.query("insert into page_post_ads values($1,$2,'page_555555','test','strong')",[pageId,adId])
  await pg.query("insert into whatsapp_conversations values($1,$2,$3,$4,$5,$5,$5,8)",
    [phoneNumberId,context.waId,adId,name,new Date(at)])
  const raw={id:'current',from:context.waId,timestamp:String(at/1000),type:'text',text:{body:text},
    referral:{source_id:adId,source_type:'ad'},_inbox:{contentSource:'webhook',receiptOnly:false,provisionalTimestamp:false}}
  await pg.query("insert into whatsapp_messages values($1,$2,'current',$3,'in','text',$4,$5,'ad',$6)",
    [phoneNumberId,context.waId,new Date(at),text,adId,raw])
  await pg.exec(`
    insert into inbox_ad_clicks select 'whatsapp',phone_number_id,wa_id,ad_id,created_at from whatsapp_messages;
    insert into inbox_ad_clicks select 'whatsapp',phone_number_id,wa_id,'999999',created_at-interval '90 days' from whatsapp_messages;
    insert into whatsapp_messages select phone_number_id,wa_id,'receipt'||n,created_at-interval '89 days'+n*interval '1 second',
      'out','external',null,null,null,'{"_inbox":{"receiptOnly":true}}' from whatsapp_messages cross join generate_series(1,4) n;
  `)
})
afterAll(()=>pg.close())

it('prices the current named set once despite a different old ad and four old phone receipts',async()=>{
  const rows=(await pg.query<{direction:string,type:string,body:string|null,at:number}>(`
    select direction,type,body,(extract(epoch from created_at)*1000)::float8 as at from whatsapp_messages order by created_at`)).rows
  expect(rows.filter(isUnreadableRow)).toHaveLength(4)
  const latest=freshReadableWhatsAppText(rows)
  expect(latest?.body).toBe(text)
  expect(currentEnquiry([turn],input.clickedAt).freshAd).toBe(true)
  expect(await run()).toEqual({success:true,replyOnly:true,readyToOrder:false,intent:'price_enquiry',
    reply:name+' — Rs 475.',salesScope:{kind:'offer',productId:'test',productName:name,qty:1,amount:475,requiredAdId:adId,labels:[]}})
})

it('uses the exact number of pieces and current tier total for a set-only catalogue item',async()=>{
  await pg.exec(`update products set name='Soap Dispenser Scrubber',price=0,bundle_prices='{"3":525}'`)
  const quote=await verifiedWhatsAppAdPrice({...input,product:{...product,name:'Soap Dispenser Scrubber'}})
  expect(quote?.reply).toBe('Soap Dispenser Scrubber (Set of 3) — Rs 525.')
  expect(quote?.salesScope).toMatchObject({qty:3,amount:525})
})

it.each(['How much?',text+' Also cancel my order',text+' 2',text+'🚫','Can you check the price of my delivery?',
  'Please call first. '+text])('never extracts a partial or mixed request · %#',async body=>{
  expect(await verifiedWhatsAppAdPrice({...input,turn:{...turn,text:body}})).toBeNull()
})

it.each([
  "update products set price=0", "update products set is_active=false", "update products set sold_out=true",
  "update products set has_variants=true","update products set is_b1g1=true",
  `update products set bundle_prices='{"3":475}'`,`update products set price=0,bundle_prices='{"2":475}'`,
  `update products set price=0,bundle_prices='{"3":475,"6":800}'`,
  "update page_post_ads set match_confidence='weak'",
  "insert into page_post_ads select page_id,ad_id,post_id,'other','exact' from page_post_ads",
  "update whatsapp_conversations set latest_ad_name='Soap Dispenser Scrubber - Set of 4'",
  "update whatsapp_conversations set latest_ad_id='999999'", "update whatsapp_conversations set activity_version=9",
  "update whatsapp_messages set ad_id='999999'", "update whatsapp_messages set media_id='img'",
  "update whatsapp_messages set raw=raw-'referral'", "update whatsapp_messages set raw=raw-'_inbox'",
  `update whatsapp_messages set raw=raw||'{"context":{"forwarded":true}}'`,
  `update recruitment.control set settings='{"adIds":["200001"]}'`,
  "update inbox_ad_clicks set phone_number_id='other'", "update inbox_ad_clicks set clicked_at=now()",
  "update inbox_ad_clicks set clicked_at=now() where ad_id='999999'",
  "update whatsapp_messages set created_at=now()-interval '47 hours' where id='receipt1'",
  "update whatsapp_messages set created_at=now() where id='receipt1'",
])('refuses missing, conflicting or changed proof · %#',async sql=>{
  await pg.exec(sql)
  expect(await run()).toBeNull()
})

it('requires matching fresh click and verified product on the same owner',async()=>{
  for (const delta of [{product:null},{pageId:'other'},{clickedAt:null},{clickedAt:new Date(at-ENQUIRY_GAP).toISOString()},
    {context:{...context,phoneNumberId:'other'}},{adId:null}]) {
    expect(await verifiedWhatsAppAdPrice({...input,...delta})).toBeNull()
  }
})

it('accepts provider sender metadata and disabled previews but never a different text envelope',async()=>{
  await pg.exec(`update whatsapp_messages set raw=jsonb_set(raw||'{"from_user_id":"provider"}','{text,preview_url}','false') where id='current'`)
  expect((await run())?.replyOnly).toBe(true)
  await pg.exec(`update whatsapp_messages set raw=jsonb_set(raw,'{text,preview_url}','true') where id='current'`)
  expect(await run()).toBeNull()
})

it('quotes a verified free unit without booking, then rechecks the same ad before sending', async () => {
  const { verifySalesOffer } = await import('./sales-offers')
  const { checkSalesAction } = await import('./sales-policy')
  const { decide } = await import('./gate')
  const current = {...input,product:{...product,name:'Funnel'}}
  await pg.exec("update products set name='Funnel',is_b1g1=true; update whatsapp_conversations set latest_ad_name='Funnel - B1G1'")
  expect(await verifiedWhatsAppAdPrice(current)).toBeNull()
  await pg.exec("update page_post_ads set ad_name='MBM - Funnel - B1G1 - 3'")
  const quote=await verifiedWhatsAppAdPrice(current)
  const reply='Funnel (Buy 1 Get 1 Free) — Rs 475.'
  expect(quote).toMatchObject({reply,replyOnly:true,readyToOrder:false,salesScope:{qty:1,amount:475,verifiedPriceReply:reply}})
  if (!quote || quote.salesScope.kind!=='offer') throw Error('No offer')
  const scope=quote.salesScope
  const gate={channel:'whatsapp' as const,business:code,assist:quote,openOrders:0,ordersEnabled:true,
    thread:{adId,canSend:true,outsideWindow:false},today:'2027-01-02',previousOutbound:null}
  expect(decide(gate)).toEqual({kind:'send',reply,order:null})
  expect(decide({...gate,assist:{...quote,reply:'Funnel — Rs 475.'}})).toMatchObject({kind:'hold'})
  expect(decide({...gate,previousOutbound:reply})).toMatchObject({kind:'hold'})
  expect(await checkSalesAction(scope,null,true,async()=>null)).toBeTruthy()
  expect(await verifySalesOffer(pageId,scope)).toBeNull()
  await pg.exec("update page_post_ads set ad_name='MBM - Funnel - 2'")
  expect(await verifySalesOffer(pageId,scope)).toBeTruthy()
  expect(await verifiedWhatsAppAdPrice(current)).toBeNull()
  await pg.exec("update page_post_ads set ad_name='MBM - Funnel - B1G1 - 3'; update products set is_b1g1=false")
  expect(await verifySalesOffer(pageId,scope)).toBeTruthy()
  expect(await verifiedWhatsAppAdPrice(current)).toBeNull()
})

it.each(["update products set promo_price=375","insert into product_variants values('test',true)",
    "update page_post_ads set ad_name='MBM - Soap Dispenser Scrubber - Set of 4'"])(
  'holds a stale catalogue or ad · %s',async sql=>{
    await pg.exec(sql)
    expect(await run()).toBeNull()
  })
