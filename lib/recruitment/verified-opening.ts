import 'server-only'
import type { Client } from 'pg'
import type { LiveRule } from '@/lib/mega-ai/live-wording'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { explicitRiderEnquiry, jobInterestClue, newRoutingTurn } from './rider-intent'

type Opening = {channel:string,owner:string,contact:string,id:string,body:string,created_at:Date}

// Project booleans only. An ad label, the cached snippet and the text
// copied into Recruitment cannot independently authenticate a message.
const messenger = `
  select m.mid as id, m.direction, m.created_at, m.body,
    (m.raw#>>'{sender,id}'=m.psid and
      (not (m.raw ? 'recipient') or m.raw#>>'{recipient,id}'=m.page_id) and
      (not (m.raw ? 'timestamp') or m.raw->>'timestamp'=floor(extract(epoch from m.created_at)*1000)::bigint::text) and
      coalesce(to_jsonb(m)->>'is_echo','false')='false' and to_jsonb(m)->>'app_id' is null and
      coalesce(to_jsonb(m)->'attachments','null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb) and
      m.raw-array['sender','recipient','timestamp','message','referral']='{}'::jsonb and
      (m.raw->'message')-'referral'=jsonb_build_object('mid',m.mid,'text',m.body) and
      (not (m.raw ? 'referral') or nullif(m.raw#>>'{referral,ad_id}','') is not null) and
      (not (m.raw->'message' ? 'referral') or nullif(m.raw#>>'{message,referral,ad_id}','') is not null) and
      (m.raw->'referral' is null or m.raw#>'{message,referral}' is null or
        m.raw#>>'{referral,ad_id}'=m.raw#>>'{message,referral,ad_id}')) as original,
    (m.raw ? 'referral' or m.raw->'message' ? 'referral' or exists (
      select from public.inbox_ad_clicks k where k.channel='messenger' and k.page_id=m.page_id and k.customer_id=m.psid
        and k.clicked_at between m.created_at-interval '10 minutes' and m.created_at+interval '1 minute')) as ad,
    (coalesce(m.raw->>'imported','false')='false' and m.raw#>'{message,is_deleted}' is null) as intact
  from public.messenger_messages m where m.page_id=$1 and m.psid=$2`

export const whatsappOpeningSql = `
  select m.id, m.direction, m.created_at, m.body,
    (m.type='text' and m.status is null and to_jsonb(m)->>'media_id' is null and
      to_jsonb(m)->>'error' is null and m.raw->>'type'='text' and m.raw->>'id'=m.id and
      m.raw->>'from'=m.wa_id and m.raw->'text'=jsonb_build_object('body',m.body) and
      m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text and
      m.raw->'_inbox'='{"contentSource":"webhook","receiptOnly":false,"provisionalTimestamp":false}'::jsonb and
      m.raw-array['id','type','timestamp','from','from_user_id','text','_inbox','referral']='{}'::jsonb and
      ((m.ad_id is null and m.raw->'referral' is null and m.ad_headline is null and
        to_jsonb(m)->>'ad_source_type' is null and to_jsonb(m)->>'ad_source_url' is null and to_jsonb(m)->>'ctwa_clid' is null)
        or (m.ad_id<>'' and m.ad_id=m.raw#>>'{referral,source_id}' and m.raw#>>'{referral,source_type}' in ('ad','post')
          and (to_jsonb(m)->>'ad_source_type' is null or to_jsonb(m)->>'ad_source_type'=m.raw#>>'{referral,source_type}')
          and (m.ad_headline is null or m.ad_headline=m.raw#>>'{referral,headline}')))) as original,
    m.ad_id is not null as ad,
    (m.type='text' and coalesce(m.raw->>'imported','false')='false' and m.raw#>'{_inbox,receipts,failed}' is null
      and (m.direction='in' or m.status in ('sent','delivered','read'))) as intact
  from public.whatsapp_messages m where m.phone_number_id=$1 and m.wa_id=$2`

// The live scanner and the sender must see the identical original opening.
// A short licence/vehicle clue needs an empty context. An explicit correction
// may follow a mistaken product reply, never a complaint or order update.
export async function verifiedOpening(db:Pick<Client,'query'>,m:Opening,rule?:LiveRule):Promise<boolean> {
  const wa=m.channel==='whatsapp'
  // Only the separate, server-verified held-turn grant may predate this
  // build. A normal approval never changes the opening time boundary.
  const held=rule?.area==='rider' && rule.includeHeld===true && +m.created_at<Date.parse(rule.activatedAt)
  const rules=rule?.area==='rider'?{sales:[],rider:[rule.phrase]}:undefined
  if ((!wa && m.channel!=='messenger') || !m.id || m.id.startsWith('local-') || !/^\d{5,30}$/.test(m.contact) ||
      !Object.values(AUTOPILOT_BUSINESSES).some(b=>(wa?b.phoneNumberId:b.pageId)===m.owner) ||
      (!held && !newRoutingTurn(m.created_at)) || !jobInterestClue(m.body,rules)) return false
  const {rows}=await db.query(`${wa?whatsappOpeningSql:messenger}
    and m.created_at>=$3::timestamptz-interval '7 days'
    order by m.created_at desc limit 3`,[m.owner,m.contact,m.created_at])
  const [latest,prior,earlier]=rows
  if (!latest?.original || latest.id!==m.id || latest.direction!=='in' || latest.body!==m.body ||
      +latest.created_at!==+m.created_at) return false
  if (rule || !explicitRiderEnquiry(m.body)) return !prior && latest.ad===false
  if (!prior) return true
  if (prior.direction!=='out' || !prior.intact || !prior.body || prior.created_at>=latest.created_at ||
      (earlier && (earlier.created_at>=prior.created_at || !earlier.intact || !earlier.body))) return false
  return ![prior,earlier].some(e=>e && /\b(?:cancel\w*|refund\w*|orders?|commande\w*|complain\w*|delivery (?:date|time|address)|confirm\w*|ak[ -]?\d{5,}|return\w*|stop|unsubscribe|opt out|do not contact|not interested)\b/i.test(e.body))
}
