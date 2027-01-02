import 'server-only'
import { validDeliveryCoordinates } from '@/lib/delivery-address'
import { isAfterSalesMessage } from '@/lib/inbox/after-sales'
import { confirmationHold } from '@/lib/inbox/confirmation-gate'
import { customerLanguage } from '@/lib/inbox/customer-language'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { askForPinClarification, askForPinLocality, type DeliveryPinEvidence, type PinCheck } from '@/lib/whatsapp/delivery-pin'
import type { WhatsAppDraftContext } from '@/lib/whatsapp/draft-context'
import { locationBody, type WaLocation } from '@/lib/whatsapp/message-body'
import { businessOfThread } from './contract'
import { linkedItem } from './held-review-store'

type Input = {
  context: Pick<WhatsAppDraftContext, 'waId'|'phoneNumberId'|'turns'|'contextVersion'>
  evidence: DeliveryPinEvidence
  check: PinCheck
  business?: string | null
  pageId?: string | null
  adId?: string | null
  clickedAt: string | null
  product: {id: string; name: string} | null
}

const simpleTurn = /^(?:(?:hi|hello|bonjour|bonzur)[ ,!.]*)?(?:(?:i (?:want|need|would like)|mo (?:le|bizin)|je (?:veux|voudrais)) (?:one|it|this|[1-9]|enn|un|une)(?: please| pls| svp)?|(?:this is )?(?:my )?(?:location|pin)|(?:this is )?(?:just )?a landmark|for reference only)[.! ]*$/i

// No generated text, bookings, staff conversations or repeats. Match the
// current native location to its original webhook and the opening sales ad.
// The marker in the model transcript cannot establish either on its own.
export async function verifiedPinClarification({context,evidence,check,business,pageId,adId,clickedAt,product}: Input) {
  const {phoneNumberId,waId,contextVersion,turns} = context
  const owner = businessOfThread({channel:'whatsapp',phoneNumberId,pageId:pageId ?? null})
  const last = turns.at(-1)
  const landmark = check.state === 'review' && evidence.issue === 'landmark'
  if (!landmark && (check.state !== 'needs_locality' || !evidence.pin || evidence.issue)) return null
  if (!owner || owner.code !== business || owner.pageId !== pageId || !adId || !/^\d+$/.test(adId) || !product ||
      !/^2305\d{7}$/.test(waId) || !last?.at || last.text !== '[delivery map pin shared]' ||
      turns.length > 4 || turns[0].at !== Date.parse(clickedAt ?? '') || last.at - turns[0].at > 30 * 60_000 ||
      turns.some((t,i) => t.from !== 'customer' || !t.at || (i && t.at <= turns[i-1].at!) ||
        (i < turns.length-1 && t.text !== waId.slice(-8) && !simpleTurn.test(t.text)))) return null

  const db = await connectInboxDatabase()
  try {
    const {rows} = await db.query<{body:string,at:Date,location:WaLocation|null,valid:boolean}>(String.raw`
      select m.body,m.created_at as at,m.raw->'location' as location,
        (m.direction='in' and m.status is null and m.media_id is null and m.error is null
         and m.raw->>'from'=m.wa_id and m.raw->>'id'=m.id and m.raw->>'type'=m.type::text
         and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
         and m.raw->'_inbox' @> '{"contentSource":"webhook","receiptOnly":false,"provisionalTimestamp":false}'::jsonb
         and m.raw-array['from','from_user_id','id','timestamp','type','referral','_inbox',m.type::text]='{}'::jsonb
         and ((m.type='text' and m.raw#>>'{text,body}'=m.body) or (m.type='location' and m.created_at=$4))
         and case when m.created_at=$5 then m.ad_id=$6 and m.ad_source_type='ad'
           and m.raw#>>'{referral,source_type}'='ad' and m.raw#>>'{referral,source_id}'=$6
           else m.ad_id is null and not (m.raw ? 'referral') end) as valid
      from public.whatsapp_messages m join public.whatsapp_conversations c using(phone_number_id,wa_id)
      where m.phone_number_id=$1 and m.wa_id=$2 and c.activity_version=$3 and c.last_message_at=$4
        and c.last_inbound_at=$4 and c.latest_ad_at=$5 and c.latest_ad_id=$6
        and c.last_inbound_at between now()-interval '23 hours 50 minutes' and now()
        and not exists(select from public.inbox_reply_audits a where a.thread_key='whatsapp:'||$1||':'||$2)
        and not exists(select from public.inbox_ai_agent_actions a where a.thread_key='whatsapp:'||$1||':'||$2
          and (a.decision in ('sent','failed') or (a.decision='pending' and a.inbound_at is distinct from $4) or a.provider_message_id is not null))
      order by m.created_at desc,m.id desc limit 5`,
      [phoneNumberId,waId,contextVersion,new Date(last.at),new Date(turns[0].at),adId])
    rows.reverse()
    if (rows.length !== turns.length || rows.some((r,i) => !r.valid || r.at.getTime() !== turns[i].at ||
        (i < turns.length-1 && r.body !== turns[i].text))) return null
    const native = rows.at(-1)!
    const label = [native.location?.name,native.location?.address].filter(Boolean).join(' ')
    if (confirmationHold(label) || isAfterSalesMessage(label) ||
        /[?\n]|\b(?:recruit\w*|rider|apply|jobs?|support|complaint|refund|exchange|return|cancel\w*|annul\w*)\b/i.test(label)) return null
    if (!native.location || !validDeliveryCoordinates(native.location.latitude,native.location.longitude) ||
        (evidence.pin && (evidence.pin.lat !== native.location.latitude || evidence.pin.lng !== native.location.longitude)) ||
        locationBody(native.location) !== native.body || !await linkedItem(db,adId,pageId,product.id,product.name)) return null
    const language = customerLanguage(evidence.customerTexts)
    return { success:true, replyOnly:true, readyToOrder:false, intent:'other', missing:['locality'], afterSales:false,
      salesScope:{kind:'support'}, deliveryPinCheck:check, pinQuestion:{adId,kind:landmark?'landmark':'area'},
      reply:landmark ? askForPinClarification(language) : askForPinLocality(language) }
  } finally { await db.end().catch(()=>{}) }
}
