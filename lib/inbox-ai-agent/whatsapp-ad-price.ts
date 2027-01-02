import 'server-only'
import { ENQUIRY_GAP, type DatedTurn } from '@/lib/inbox/thread-subject'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { MAX_QUICK_ORDER_QTY, priceFor, setSize } from '@/lib/orders/quick-order'
import type { WhatsAppDraftContext } from '@/lib/whatsapp/draft-context'
import { businessOfThread } from './contract'
import { checkedPrice } from './checked-price'
import { linkedItem, type LinkedItem } from './held-review-store'
import type { SalesScope } from './sales-policy'

type Input = {
  context: Pick<WhatsAppDraftContext, 'phoneNumberId' | 'waId' | 'contextVersion'>
  turn: DatedTurn
  business?: string | null
  pageId?: string | null
  adId?: string | null
  clickedAt: string | null
  product: { id: string, name: string } | null
}

export const isWhatsAppAdPriceQuestion = (text: string) => /^can you check the price of a product[?]?$/i.test(text)

// A named set can itself be one catalogue unit. A set-only bundle instead
// needs its actual piece count on the offer. Never infer a tier from an ad.
function priceOnly(item: LinkedItem, adName: string | null, adId: string) {
  if (item.is_b1g1) {
    const offer = checkedPrice(item, adName)
    if (!offer) return null
    const {qty, amount, reply} = offer
    const salesScope: SalesScope = {kind:'offer',productId:item.id,productName:item.name,qty,amount,
      requiredAdId:adId,labels:[],verifiedPriceReply:reply}
    return {success:true,replyOnly:true,readyToOrder:false,intent:'price_enquiry',salesScope,reply}
  }
  if (item.sold_out || item.has_variants || Number(item.promo_price ?? 0) !== 0 ||
      [adName,item.ad_name].some(label=>/\b(?:b\d+g\d+|free|buy|bundle|pack of|rs|mur|pcs)\b/i.test(label??'')) ||
      !/^[a-z0-9][a-z0-9 '/().&+-]{1,90}$/i.test(item.name) ||
      /\b(?:free|rs|mur|offer|b1g1|pack|bundle|pair|pcs)\b/i.test(item.name)) return null
  const named = /\bset of ([1-9]\d?)\)?$/i.exec(item.name)
  if (/\bsets?\b/i.test(item.name) && (!named || /\bsets?\b/i.test(item.name.slice(0,named.index)))) return null
  const tiers = Object.keys(item.bundle_prices ?? {})
  const pack = setSize(item)
  if (tiers.length && (tiers.length !== 1 || tiers[0] !== String(pack) || pack < 2 || pack > MAX_QUICK_ORDER_QTY ||
      Number(item.price) !== 0 || (named && Number(named[1]) !== pack))) return null
  for (const label of [adName, item.ad_name]) {
    const advertised = label?.match(/\bset of (\d+)\b/i)
    if (advertised && Number(advertised[1]) !== (pack || Number(named?.[1]))) return null
  }
  const qty = pack || 1
  const amount = priceFor(item, qty)
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount !== Number(pack ? item.bundle_prices?.[pack] : item.price)) return null
  const label = pack && !named ? item.name + ' (Set of ' + pack + ')' : item.name
  const salesScope: SalesScope = {kind:'offer',productId:item.id,productName:item.name,qty,amount,requiredAdId:adId,labels:[]}
  return {success:true,replyOnly:true,readyToOrder:false,intent:'price_enquiry',salesScope,
    reply:label + ' — Rs ' + amount.toLocaleString('en-GB') + '.'}
}

// The old ad and old phone receipts remain in the full history. Require an
// isolated new inbound with its own webhook referral, scoped click and exact
// product link. A conversation summary or a guessed product never suffices.
export async function verifiedWhatsAppAdPrice(input: Input) {
  const { context: { phoneNumberId, waId, contextVersion }, turn, adId, product, pageId } = input
  const owner = businessOfThread({channel:'whatsapp',phoneNumberId,pageId:pageId ?? null})
  if (!owner || owner.pageId !== pageId || owner.code !== input.business || !adId || !/^\d+$/.test(adId) ||
      !product || turn.from !== 'customer' || !isWhatsAppAdPriceQuestion(turn.text) || !turn.at ||
      turn.at !== Date.parse(input.clickedAt ?? '')) return null
  const db = await connectInboxDatabase()
  try {
    const { rows } = await db.query<{ad_name:string|null}>(`
      select c.latest_ad_name as ad_name from public.whatsapp_messages m
      join public.whatsapp_conversations c using(phone_number_id,wa_id)
      where m.phone_number_id=$1 and m.wa_id=$2 and m.created_at=$3
        and m.created_at between clock_timestamp()-interval '23 hours 50 minutes' and clock_timestamp()
        and m.direction='in' and m.type='text' and m.body=$4 and m.media_id is null
        and m.status is null and m.error is null and m.ad_id=$5 and m.ad_source_type='ad'
        and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id and m.raw->>'type'='text'
        and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
        and m.raw->'text' in (jsonb_build_object('body',m.body), jsonb_build_object('body',m.body,'preview_url',false))
        and (not (m.raw ? 'from_user_id') or
          (jsonb_typeof(m.raw->'from_user_id')='string' and length(trim(m.raw->>'from_user_id'))>0))
        and m.raw#>>'{referral,source_id}'=$5 and m.raw#>>'{referral,source_type}'='ad'
        and m.raw->'_inbox' @> '{"contentSource":"webhook","receiptOnly":false,"provisionalTimestamp":false}'::jsonb
        and m.raw-array['from','from_user_id','id','timestamp','type','text','referral','_inbox']='{}'::jsonb
        and c.last_inbound_at=m.created_at and c.last_message_at=m.created_at and c.activity_version=$6
        and c.latest_ad_id=$5 and c.latest_ad_at=m.created_at
        and exists(select from public.inbox_ad_clicks k where k.channel='whatsapp'
          and k.phone_number_id=$1 and k.customer_id=$2 and k.clicked_at=m.created_at and k.ad_id=$5)
        and not exists(select from public.inbox_ad_clicks k where k.channel='whatsapp'
          and k.phone_number_id=$1 and k.customer_id=$2 and k.ad_id is distinct from $5 and k.clicked_at>$7)
        and not exists(select from public.whatsapp_messages other where other.phone_number_id=$1
          and other.wa_id=$2 and other.id<>m.id and other.created_at>$7)`,
      [phoneNumberId,waId,new Date(turn.at),turn.text,adId,contextVersion,new Date(turn.at-ENQUIRY_GAP)])
    if (rows.length !== 1) return null
    const item = await linkedItem(db,adId,pageId,product.id,product.name)
    return item ? priceOnly(item,rows[0].ad_name,adId) : null
  } finally { await db.end().catch(()=>{}) }
}
