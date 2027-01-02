import 'server-only'
import type { Client } from 'pg'
import { AI_AGENT_EMAIL, PRESENCE_WINDOW_MS, type BusinessCode, type AgentChannel } from './contract'
import type { LeadMessage } from '@/lib/inbox/lead-actions'

export type HeldTurn = {
  id: string, business: BusinessCode, channel: AgentChannel, thread_key: string, inbound_message_id: string,
  customer_text: string | null, reason: string, reason_detail: string | null, inbound_at: Date | null,
  version: string, newer: string | null, guarded: boolean,
  assist: Record<string, unknown> | null
}

// Allow one new price-only check for a known history/unsafe result with
// a real ad click. Reject unknown fields, reservations and manual decisions.
// The claim still needs the channel's actual referral, never just a click.
const previousAdReview = `(
  (a.assist#>'{heldReview,version}'='2'::jsonb or (
    a.assist#>'{heldReview,version}'='3'::jsonb
    and a.assist#>'{heldReview,recheckOf}' is null
    and exists(select from public.inbox_ad_clicks latest join public.inbox_ad_clicks old
      on old.channel=latest.channel and old.customer_id=latest.customer_id and old.ad_id<>latest.ad_id
        and (case when a.channel='whatsapp' then old.phone_number_id=latest.phone_number_id else old.page_id=latest.page_id end)
      where latest.channel=a.channel and latest.customer_id=split_part(a.thread_key,':',3)
        and (case when a.channel='whatsapp' then latest.phone_number_id else latest.page_id end)=split_part(a.thread_key,':',2)
        and latest.clicked_at between a.inbound_at-interval '10 minutes' and a.inbound_at+interval '1 minute'
        and old.clicked_at<=a.inbound_at-interval '48 hours')))
  and a.reason in ('sales_offer_unverified','reply_rejected','no_draft','attachment_unread')
  and (a.assist->'heldReview')-array['status','reason','at','version','recheckOf']='{}'::jsonb
  and (a.assist#>'{heldReview,recheckOf}' is null or (
    a.assist#>>'{heldReview,recheckOf,reason}' in ('history','unsafe')
    and a.assist#>>'{heldReview,recheckOf,at}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
    and (a.assist#>'{heldReview,recheckOf}')-array['reason','at']='{}'::jsonb))
  and exists(select from public.inbox_ad_clicks k where k.channel=a.channel
    and (case when a.channel='whatsapp' then k.phone_number_id else k.page_id end)=split_part(a.thread_key,':',2)
    and k.customer_id=split_part(a.thread_key,':',3) and k.ad_id is not null
    and k.clicked_at between a.inbound_at-interval '24 hours 10 minutes' and a.inbound_at+interval '1 minute')
)`
const oldFinding=`(
  a.channel in ('messenger','whatsapp') and a.inbound_at>now()-interval '23 hours 50 minutes'
  and a.reason in ('sales_offer_unverified','product_unmatched','reply_rejected','no_draft','attachment_unread','locality_unmatched')
  and a.assist#>>'{heldReview,status}'='protected'
  and a.assist#>>'{heldReview,reason}' in ('history','unsafe')
  and a.assist#>>'{heldReview,at}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  and a.assist#>>'{heldReview,at}'<=to_char((now()-interval '2 minutes') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  and ((a.assist->'heldReview')-array['status','reason','at']='{}'::jsonb or ${previousAdReview})
)`

// A cursor on the action itself survives overlapping passes, cold starts and
// changes to the paginated Lead Desk. A later staff answer must outrank an
// older question, even when the staff response was outside the AI console.
export async function nextHolds(db:Client, businesses: BusinessCode[], current:{key:string,at:string}[] = []) {
  return (await db.query<HeldTurn>(`
    with waiting as (
      select distinct key, at from jsonb_to_recordset($3::jsonb) as w(key text,at timestamptz)
    ), due as (
      select a.id,w.key is not null as current_turn,
        a.assist->'heldReview' is not null and
          (a.assist#>>'{heldReview,reason}'<>'capacity' or a.assist#>'{heldReview,recheckOf}' is not null) as retry,
        coalesce(a.assist#>>'{heldReview,priorityAt}',a.assist#>>'{heldReview,next}',
          to_char(a.decided_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) as due_at
      from public.inbox_ai_agent_actions a
      left join waiting w on a.thread_key=w.key and a.channel in ('messenger','whatsapp')
        and date_trunc('milliseconds',a.inbound_at)=w.at
      join public.inbox_ai_agent_config cfg on cfg.business=a.business and cfg.mode='live' and cfg.killed_at is null
        and (cfg.channels->a.channel::text)='true'::jsonb
      where a.business=any($1::text[]) and a.decision='held'
        and a.created_at>=now()-interval '24 hours' and a.decided_at<=now()-interval '2 minutes'
        and a.retry_requested_at is null and a.retry_requested_by is null
        and (a.assist is null or jsonb_typeof(a.assist)='object')
        and (a.assist->'heldReview' is null or ${oldFinding} or
          (a.assist#>>'{heldReview,status}'='waiting' and a.assist#>>'{heldReview,next}'<=$2))
    ), lanes as (
      -- A busy minute can run out of read or reply slots long before the
      -- end of the metadata batch. Interleave first checks and due retries.
      select *,row_number() over(partition by current_turn,retry order by due_at,id) as lane_position from due
    ), ranked as (
      select *,row_number() over(partition by current_turn order by lane_position,retry,id) as position_in_group from lanes
    ), batch as materialized (
      -- Prefer current Lead Desk turns, keep at least 16 places for older
      -- records when both groups are busy. A hint cannot grant permission.
      select a.*,a.xmin::text as row_version,r.current_turn,r.position_in_group,
        (r.position_in_group-1)/(case when r.current_turn then 3 else 1 end) as round_no
      from ranked r join public.inbox_ai_agent_actions a on a.id=r.id
      order by round_no,r.current_turn desc,r.position_in_group
      limit 64
    )
    select a.id::text,a.business,a.channel,a.thread_key,a.inbound_message_id,a.inbound_at,a.customer_text,
      a.reason,a.reason_detail,a.assist,
      a.row_version as version,
      a.flagged_at is not null or a.flagged_by is not null or a.flag_note is not null or a.followup is not null
        or a.provider_message_id is not null or a.audit_id is not null or a.delivery_id is not null
        or a."order" is not null or coalesce(a.assist ? 'productClarification',false) as guarded,
      case when h.id=a.inbound_message_id and h.direction='in' then null
           when h.direction='out' then 'prior_reply' when h.direction='in' then 'other_turn' else 'history' end as newer
    from batch a left join lateral (
      (select mid as id,direction from public.messenger_messages
        where a.channel='messenger' and page_id=split_part(a.thread_key,':',2) and psid=split_part(a.thread_key,':',3)
        order by created_at desc,mid desc limit 1)
      union all
      (select id,direction from public.whatsapp_messages
        where a.channel='whatsapp' and phone_number_id=split_part(a.thread_key,':',2) and wa_id=split_part(a.thread_key,':',3)
        order by created_at desc,id desc limit 1)
    ) h on true
    order by a.round_no,a.current_turn desc,a.position_in_group`,[businesses,new Date().toISOString(),JSON.stringify(current)])).rows
}

export type Finding = {
  status:'protected', reason:'other_turn'|'manual'|'order'|'recruitment'|'unsafe'|'history'|'public'|'closed'|'prior_reply'|'uncertain'
} | {status:'waiting',reason:'capacity'|'busy'|'verification',readFailures?:number}

type PreviousReview = {
  version?:number, status?:string, reason?:string, priorityAt?:string, at?:string, next?:string,
  recheckOf?:unknown, priceOnly?:boolean, requiresOlderAd?:boolean, readFailures?:number
}

export function previousReview(turn:HeldTurn) {
  return turn.assist?.heldReview as PreviousReview|undefined
}

export async function recordReviews(db:Client, checks:{turn:HeldTurn, finding:Finding}[]) {
  if (!checks.length) return
  const changes = checks.map(({turn, finding})=>{
    const old=previousReview(turn)
    const recheckOf=old?.status==='protected'?{reason:old.reason,at:old.at}:old?.recheckOf
    // A deferred read has not used its turn. Preserve its FIFO position
    // even when a full batch gives many conversations the same next time.
    const capacity=finding.reason==='capacity'
    const priorityAt=capacity?(old?.priorityAt??old?.next??old?.at??turn.inbound_at?.toISOString()):undefined
    const priceOnly=(old?.status==='protected' && (old.version===2 || old.version===3)) || old?.priceOnly || undefined
    // A delay for capacity or agent activity must not reset the retry
    // budget or remove the original older-ad proof requirement.
    const requiresOlderAd=(old?.status==='protected' && old.version===3) || old?.requiresOlderAd || undefined
    const readFailures=finding.status==='waiting' ? (finding.readFailures??old?.readFailures) : undefined
    return {id:turn.id,version:turn.version,review:{...finding,readFailures,requiresOlderAd,version:turn.channel==='comment'?2:4,priceOnly,recheckOf,priorityAt,at:new Date().toISOString(),
      ...(finding.status==='waiting'?{next:new Date(Date.now()+(finding.reason==='verification'?600_000:120_000)).toISOString()}:{})}}
  })
  await db.query(`update public.inbox_ai_agent_actions a
    set assist=coalesce(a.assist,'{}'::jsonb)||jsonb_build_object('heldReview',r.review)
    from jsonb_to_recordset($1::jsonb) as r(id bigint,version text,review jsonb)
    where a.id=r.id and a.decision='held' and a.xmin::text=r.version`,[JSON.stringify(changes)])
}

// Bind every message to its channel row. The transcript here is deliberately
// short and complete. An older missing row, tied timestamp, forwarded message,
// file, edit, delivery location or new message invalidates the reservation.
function nativeHistory(wa:boolean, separateAd:boolean) {
  const rows=wa?'whatsapp_messages':'messenger_messages'
  const owner=wa?'phone_number_id':'page_id'
  const customer=wa?'wa_id':'psid'
  const id=wa?'id':'mid'
  const source=separateAd?'(case when v.id=a.inbound_message_id then $12::text else $20::text end)':'$12'
  const permittedOld=separateAd?'and (k.ad_id=$20 and k.clicked_at<=a.inbound_at-interval \'48 hours\') is not true':''
  const original=wa?`
    m.status is null and to_jsonb(m)->>'error' is null and m.raw->>'id'=m.id
    and m.raw->>'from'=$2 and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
    and m.raw#>>'{_inbox,contentSource}'='webhook'
    and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
    and coalesce(m.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
    and not (m.raw ?| array['context','imported','edit','revoke','reaction','is_edited','forwarded','errors','location','document','contacts','sticker','unsupported','button','interactive'])
    and (m.ad_id is null or m.ad_id=${source})
    and (not (m.raw?'referral') or m.raw#>>'{referral,source_id}'=${source})
    and m.raw->>'type'=m.type and (
      (not v.media and m.type='text' and m.raw#>>'{text,body}'=m.body and m.media_id is null)
      or (v.media and m.type in ('image','audio') and (m.raw->m.type)->>'id'=m.media_id
        and coalesce((m.raw->m.type)->>'caption','')=v.body))`:`
    not m.is_echo and m.raw#>>'{sender,id}'=$2 and m.raw#>>'{recipient,id}'=$1
    and m.raw->>'timestamp'=floor(extract(epoch from m.created_at)*1000)::bigint::text
    and m.raw#>>'{message,mid}'=m.mid and coalesce(m.raw#>>'{message,text}','')=v.body
    and not (m.raw ?| array['imported','postback','reaction','message_edit','message_reaction'])
    and not ((m.raw->'message') ?| array['reply_to','is_deleted','is_edited','edit','is_echo','quick_reply','reaction','is_forwarded'])
    and (not (m.raw?'referral') or m.raw#>>'{referral,ad_id}'=${source})
    and (not ((m.raw->'message')?'referral') or m.raw#>>'{message,referral,ad_id}'=${source})
    and ((not v.media and not ((m.raw->'message')?'attachments') and
      coalesce(m.attachments,'null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb))
      or (v.media and jsonb_array_length(m.raw#>'{message,attachments}')=1
        and m.raw#>>'{message,attachments,0,type}' in ('image','audio')))`
  return `
    and (select count(*) from public.${rows} where ${owner}=$1 and ${customer}=$2)=jsonb_array_length($7::jsonb)
    and not exists (
      select from jsonb_to_recordset($7::jsonb) as v(id text,at timestamptz,body text,own boolean,media boolean)
      left join public.${rows} m on m.${owner}=$1 and m.${customer}=$2 and m.${id}=v.id
      where (date_trunc('milliseconds',m.created_at)=v.at and coalesce(m.body,'')=v.body
        and ((not v.own and m.direction='in' and ${original})
          or (v.own and m.direction='out' and ${wa?"m.status in ('sent','delivered','read') and m.type='text' and m.raw#>'{_inbox,receipts,failed}' is null":"m.raw#>'{message,is_deleted}' is null and m.raw#>'{message,is_edited}' is null"}
            and exists(select from public.inbox_ai_agent_actions prev where prev.thread_key=$3
              and prev.decision='sent' and prev.provider_message_id=v.id and prev.reply_text=v.body
              and prev.audit_id is not null and prev.delivery_id is null and prev."order" is null)))) is not true)
    and exists (select from public.${wa?'whatsapp_conversations':'messenger_conversations'} c
      where c.${owner}=$1 and c.${customer}=$2 and date_trunc('milliseconds',c.last_message_at)=a.inbound_at
        and ${wa?`c.last_inbound_at=c.last_message_at and ${separateAd?
          'c.first_ad_id in ($12,$20) and c.latest_ad_id=$12 and c.latest_ad_at=c.last_message_at':
          'c.first_ad_id is not distinct from $12::text and (c.latest_ad_id is null or c.latest_ad_id=$12)'}
          and ($12::text is not null or (c.first_ad_name is null and c.first_ad_headline is null and c.latest_ad_name is null))`:
          `c.last_from_customer and c.done_at is null and c.ad_id is not distinct from $12::text
          and ($12::text is not null or (c.product_id is null and c.ad_name is null and c.campaign_id is null))`})
    and not exists (select from public.inbox_ad_clicks k where k.channel=a.channel
      and k.${owner}=$1 and k.customer_id=$2 and ($12::text is null or k.ad_id is distinct from $12) ${permittedOld})
    ${wa?`
    and exists(select from public.whatsapp_inbox_numbers where phone_number_id=$1 and can_send and can_read)
    and not exists(select from public.whatsapp_green_messages where phone_number_id=$1 and wa_id=$2)
    and not exists(select from public.inbox_autopilot_green_jobs where phone_number_id=$1 and wa_id=$2)
    and not exists(select from public.inbox_autopilot_green_sends where phone_number_id=$1 and wa_id=$2)
    and not exists(select from public.deliveries where status in ('pending','assigned') and
      (public.normalize_mru_phone(contact_1)=public.normalize_mru_phone($2)
       or public.normalize_mru_phone(contact_2)=public.normalize_mru_phone($2)))`:
      `and not exists(select from public.messenger_ad_refs where page_id=$1 and sender_id=$2 and ($12::text is null or ad_id is distinct from $12)
        ${separateAd?'and ad_id is distinct from $20':''})`}`
}

// A fresh price question needs its own original ad referral. The only
// permitted earlier answer must match both the sender and the audited quote.
function currentPriceProof(wa:boolean,followUp:boolean) {
  const rows=wa?'whatsapp_messages':'messenger_messages'
  const owner=wa?'phone_number_id':'page_id'
  const customer=wa?'wa_id':'psid'
  return `
    and $8::text='price' and $12::text is not null
    and exists(select from public.${rows} m join public.inbox_ad_clicks k
      on k.${owner}=m.${owner} and k.customer_id=m.${customer} and k.channel=a.channel
      where m.${owner}=$1 and m.${customer}=$2 and m.${wa?'id':'mid'}=${followUp?"($7::jsonb#>>'{0,id}')":"a.inbound_message_id"} and k.ad_id=$12
        and ${wa?`m.ad_id=$12 and m.ad_source_type='ad' and k.clicked_at=m.created_at
          and m.raw#>>'{referral,source_type}'='ad' and m.raw#>>'{referral,source_id}'=$12`:
          `coalesce(m.raw#>>'{referral,ad_id}',m.raw#>>'{message,referral,ad_id}')=$12
          and k.clicked_at between m.created_at-interval '10 minutes' and m.created_at+interval '1 minute'`})
    ${followUp?`and jsonb_array_length($7::jsonb)=3 and exists(
      select from public.${rows} m where m.${owner}=$1 and m.${customer}=$2
        and m.${wa?'id':'mid'}=a.inbound_message_id and not (m.raw?'referral')
        and ${wa?"m.ad_id is null and m.ad_source_type is null":"not ((m.raw->'message')?'referral')"})`:''}
    and not exists(select from public.${rows} m where m.${owner}=$1 and m.${customer}=$2 and
      (${wa?`m.type='text' and m.media_id is null and not (m.raw ?| array['image','video','audio','sticker','location','document','contacts','unsupported','errors','edit','revoke','reaction'])
        and (m.direction='out' or (m.raw->'_inbox' @> '{"contentSource":"webhook","receiptOnly":false,"provisionalTimestamp":false}'::jsonb
          and m.raw-array['from','from_user_id','id','timestamp','type','text','referral','_inbox']='{}'::jsonb
          and m.raw->'text' in (jsonb_build_object('body',m.body),jsonb_build_object('body',m.body,'preview_url',false))))`:
        `coalesce(m.attachments,'null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)
        and not (m.raw ?| array['attachments','message_edit','message_reaction','reaction','postback'])
        and not (coalesce(m.raw->'message','{}'::jsonb) ?| array['attachments','is_unsupported','is_deleted','edit','is_edited','reaction'])`}) is not true)
    and (jsonb_array_length($7::jsonb)=1 or exists(
      select from public.inbox_ai_agent_actions x join public.inbox_reply_audits r on r.id=x.audit_id
      where x.thread_key=$3 and x.inbound_message_id=($7::jsonb#>>'{0,id}') and x.provider_message_id=($7::jsonb#>>'{1,id}')
        and x.decision='sent' and x.channel=a.channel and x.business=a.business
        and x.customer_text=trim($7::jsonb#>>'{0,body}') and r.customer_text=x.customer_text
        and x.inbound_at=($7::jsonb#>>'{0,at}')::timestamptz
        and r.user_id=$6 and r.origin='ai' and r.order_action='none' and r.thread_key=$3
        and r.channel=a.channel and r.business=a.business and r.sent_text=($7::jsonb#>>'{1,body}')
        and r.created_at>=x.inbound_at and r.created_at<a.inbound_at))`
}

function salesLink(ad:string,page:string) {
  return `
  from public.products p join public.page_post_ads l on l.product_id=p.id
  where l.ad_id=${ad} and l.page_id=${page} and l.match_confidence in ('exact','strong')
    and p.is_active
    and not exists(select from recruitment.control r where r.settings->'adIds' ? split_part(l.post_id,'_',2)
      or r.settings->'adIds' ? l.ad_id or r.settings->'adIds' ? l.post_id)
    and not exists (select from public.page_post_ads other where other.ad_id=l.ad_id
      and other.page_id=l.page_id and other.product_id is distinct from l.product_id)`
}
function singleLink(offset=0,byIdOnly=false) {
  const [ad,page,id,name]=[1,2,3,4].map(n=>'$'+(n+offset))
  return salesLink(ad,page)+` and p.id::text=${id} ${byIdOnly?'':'and p.name='+name}`
}
type EarlierItem={id:string,name:string,ad_name:string|null}
export async function earlierAdProduct(db:Client,ad:string,page:string) {
  const {rows}=await db.query<EarlierItem>(`select p.id::text,p.name,l.ad_name ${salesLink('$1','$2')} limit 2`,[ad,page])
  return rows.length===1?rows[0]:null
}
// A historic click is never a fallback for current native ad proof.
// With an old exchange, verify its specific inbound referral too.
function earlierClickProof(wa:boolean) {
  const [rows,owner,customer,id]=wa?['whatsapp_messages','phone_number_id','wa_id','id']:
    ['messenger_messages','page_id','psid','mid']
  return `
    and $20::text<>$12 and $8='price' and jsonb_array_length($7::jsonb) in (1,3)
    and exists(select 1 ${salesLink('$20','$13')} and p.id::text=$21 and p.name=$22 and l.ad_name is not distinct from $23::text)
    and exists(select from public.inbox_ad_clicks k where k.channel=a.channel and k.${owner}=$1 and k.customer_id=$2
      and k.ad_id=$20 and k.clicked_at<=a.inbound_at-interval '48 hours'
      and (jsonb_array_length($7::jsonb)=1 or exists(
        select from public.${rows} m where m.${owner}=$1 and m.${customer}=$2 and m.${id}=($7::jsonb#>>'{0,id}')
          and m.direction='in' and ${wa?`m.ad_id=$20 and m.ad_source_type='ad' and k.clicked_at=m.created_at
            and m.raw#>>'{referral,source_type}'='ad' and m.raw#>>'{referral,source_id}'=$20`:
            `coalesce(m.raw#>>'{referral,ad_id}',m.raw#>>'{message,referral,ad_id}')=$20
            and k.clicked_at between m.created_at-interval '10 minutes' and m.created_at+interval '1 minute'`})))`
}
export type LinkedItem = {id:string,name:string,price:number|string|null,bundle_prices:Record<string,number>|null,
  has_variants:boolean|null,is_b1g1:boolean|null,sold_out:boolean|null,
  ad_name?:string|null,promo_price?:string|null}
export async function linkedItem(db:Client,ad:string,page:string,id:string,name:string) {
  return readLink(db,ad,page,id,name)
}
// Lead Desk sometimes carries the display text ("… - Set of 3") instead
// of the catalogue name. Only the private price reviewer can use this
// lookup and must verify the complete display label before quoting.
export async function linkedAdItem(db:Client,ad:string,page:string,id:string) {
  return readLink(db,ad,page,id)
}
async function readLink(db:Client,ad:string,page:string,id:string,name?:string) {
  const {rows}=await db.query<LinkedItem>(`select p.id::text,p.name,p.price,p.bundle_prices,
    (p.has_variants or exists(select from public.product_variants v where v.product_id=p.id and v.is_active)) as has_variants,
    p.is_b1g1,(to_jsonb(p)->>'sold_out')::boolean as sold_out,
    to_jsonb(p)->>'promo_price' as promo_price,to_jsonb(l)->>'ad_name' as ad_name ${singleLink(0,name===undefined)} limit 2`,
    name===undefined?[ad,page,id]:[ad,page,id,name])
  return rows.length===1?rows[0]:null
}

const noAutomation=['controls','jobs','handoff_events','staff_tasks','followups'].map(table=>
  `and not exists(select from public.inbox_autopilot_${table} where business_code=a.business
    and channel=a.channel and owner_id=$1 and customer_id=$2)`).join('\n')

// Commit before the HTTP call. A timeout, process loss, missing audit or
// competing sender leaves a visible reservation, never a retryable turn.
export async function reserveReview(db:Client,turn:HeldTurn,messages:LeadMessage[],identity:string,
  claim:string,kind:string,item:LinkedItem|null,ad:string|null,page:string,strictPrice=false,followUp=false,
  earlier:(EarlierItem & {ad:string})|null=null) {
  if (earlier && (!strictPrice || followUp || kind!=='price')) return false
  const [,owner,customer]=turn.thread_key.split(':')
  const events=messages.map(m=>({id:m.id,body:m.text,own:m.fromBusiness,media:!!m.attachments.length,at:m.createdAt}))
  const {rows}=await db.query(`
    update public.inbox_ai_agent_actions a set
      reason='send_unavailable',reason_detail='Mega AI reserved a private reply. Verify delivery before any retry.',
      assist=a.assist||jsonb_build_object('heldReview',jsonb_build_object('status','reserved','reason',$8::text,
        'at',clock_timestamp(),'claimId',$9::text,'originalReason',a.reason,'originalReasonDetail',a.reason_detail,
        'originalDecidedAt',a.decided_at))
    where a.id=$4 and a.xmin::text=$5 and a.thread_key=$3 and a.decision='held'
      and a.provider_message_id is null and a.audit_id is null and a."order" is null and a.delivery_id is null
      and a.retry_requested_at is null and a.retry_requested_by is null and a.flagged_at is null
      and a.flagged_by is null and a.flag_note is null and a.followup is null and a.assist is not null
      and (a.assist->'heldReview' is null or a.assist#>>'{heldReview,status}'='waiting' or ${oldFinding})
      and a.inbound_at>clock_timestamp()-interval '23 hours 50 minutes'
      and a.inbound_at<=a.created_at and a.decided_at between a.created_at and clock_timestamp()-interval '2 minutes'
      and exists(select from public.profiles where id=$6 and approved and role='marketing_agent' and email=$10)
      and exists(select from public.inbox_ai_agent_config where business=a.business and mode='live' and killed_at is null
        and updated_at<=a.created_at and channels->a.channel::text='true'::jsonb)
      and not exists(select from public.inbox_ai_agent_presence where thread_key=$3 and seen_at>=now()-$11::int*interval '1 millisecond')
      and not exists(select from public.inbox_ai_agent_thread_controls where thread_key=$3 and paused)
      and not exists(select from public.inbox_thread_stars where thread_key=$3)
      and not exists(select from public.inbox_thread_marks where thread_key=$3)
      and not exists(select from public.inbox_call_outcomes where thread_key=$3)
      and not exists(select from public.inbox_autopilot_config where business_code=a.business and enabled)
      ${noAutomation}
      and not exists(select from recruitment.applicants where channel=a.channel and contact=$2 and business=a.business)
      and not exists(select from recruitment.turns where channel=a.channel and inbound_id in (select value->>'id' from jsonb_array_elements($7::jsonb)))
      and not exists(select from recruitment.control where settings->'adIds' ? $12::text)
      and not exists(select from public.inbox_ai_agent_actions x where x.thread_key=$3 and x.id<>a.id
        and (x.decision is distinct from 'sent' or x.delivery_id is not null or x."order" is not null
          or x.flagged_at is not null or x.assist ? 'heldReview' or x.assist ? 'productClarification'
          or not exists (select from jsonb_array_elements($7::jsonb) where value->>'id'=x.provider_message_id and value->>'own'='true')))
      and not exists(select from public.inbox_reply_audits r where r.thread_key=$3 and (
        r.created_at>=a.inbound_at or r.order_action is distinct from 'none' or r.user_id is distinct from $6
        or not exists(select from public.inbox_ai_agent_actions prev where prev.thread_key=$3 and prev.audit_id=r.id)))
      and ($12::text is null or exists(select 1 ${singleLink(11)}
        and ($8::text<>'price' or (p.price is not distinct from $16::numeric and coalesce(p.is_b1g1,false)=$17::boolean
          and not exists(select from public.product_variants v where v.product_id=p.id and v.is_active)
          and not coalesce(p.has_variants,false) and coalesce(p.bundle_prices,'{}'::jsonb)=$18::jsonb
          and (to_jsonb(l)->>'ad_name') is not distinct from $19::text
          and coalesce((to_jsonb(p)->>'promo_price')::numeric,0)=0
          and coalesce((to_jsonb(p)->>'sold_out')::boolean,false)=false))))
      ${nativeHistory(turn.channel==='whatsapp',!!earlier)}
      ${earlier?earlierClickProof(turn.channel==='whatsapp'):''}
      ${strictPrice?currentPriceProof(turn.channel==='whatsapp',followUp):''}
    returning a.id`,[owner,customer,turn.thread_key,turn.id,turn.version,identity,JSON.stringify(events),
      kind,claim,AI_AGENT_EMAIL,PRESENCE_WINDOW_MS,ad,page,item?.id??null,item?.name??null,item?.price??null,
      !!item?.is_b1g1,JSON.stringify(item?.bundle_prices??{}),item?.ad_name??null,
      ...(earlier?[earlier.ad,earlier.id,earlier.name,earlier.ad_name]:[])])
  return rows.length===1
}

export async function confirmReview(db:Client,turn:HeldTurn,claim:string,text:string,messageId:string|null,identity:string) {
  const {rows}=await db.query(`
    update public.inbox_ai_agent_actions a set decision='sent',reason=null,reason_detail=null,
      reply_text=$3,provider_message_id=$4,audit_id=r.id,decided_at=clock_timestamp(),
      assist=jsonb_set(a.assist,'{heldReview,status}','"sent"')
    from public.inbox_reply_audits r where a.id=$1 and a.decision='held' and a.reason='send_unavailable'
      and a.assist#>>'{heldReview,claimId}'=$2 and a.assist#>>'{heldReview,status}'='reserved'
      and r.user_id=$5 and r.thread_key=a.thread_key and r.channel=a.channel and r.business=a.business
      and r.origin='ai' and r.order_action='none' and r.sent_text=$3 and r.customer_text=a.customer_text
      and r.created_at>=(a.assist#>>'{heldReview,at}')::timestamptz returning a.id`,[turn.id,claim,text,messageId,identity])
  return rows.length===1
}
