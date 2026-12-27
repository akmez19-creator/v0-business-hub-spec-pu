import type { Client } from 'pg'
import type { Turn } from './store'
import { zoneForLocality } from '../ads-region-zones'
import { PRIVATE_REVIEW } from './pending'

// A Messenger Graph history record can be a notification. Never trust the
// string by itself, an app message, a handover, an attachment or an echo.
export const captureSql=`coalesce(m.direction='out' and m.body='Lead information detected and captured'
  and to_jsonb(m)->'is_echo'='false'::jsonb and to_jsonb(m)->>'app_id' is null
  and m.raw#>>'{_akmez_history,source}'='meta_graph'
  and coalesce(m.raw#>>'{_akmez_history,liveWebhookSeen}','false')='false'
  and coalesce(m.raw#>>'{_akmez_history,attachmentsTruncated}','false')='false'
  and m.raw#>>'{message,id}'=m.mid and m.raw#>>'{message,from,id}'=m.page_id
  and m.raw#>>'{message,message}'=m.body and not (m.raw ?| array['referral','reaction','postback','message_edit'])
  and not ((m.raw->'message') ?| array['is_echo','is_deleted','is_edited','reply_to','referral','quick_reply'])
  and coalesce(to_jsonb(m)->'attachments','null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)
  and coalesce(m.raw#>'{message,attachments}','null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb),false)`

// Native ad referrals are deliberately excluded from plainExchange. Accept only
// the first inbound text, scoped to this one non-booking response. The channel
// query checks the registered ad independently. Both run again at reservation.
const referral="coalesce(m.raw->'referral',m.raw#>'{message,referral}')"
const referralSql=(shape:string)=>`case when m.direction='in' and jsonb_typeof(m.raw)='object'
  and jsonb_typeof(m.raw->'message')='object' and jsonb_typeof(${referral})='object'
  then coalesce(to_jsonb(m)->'is_echo'='false'::jsonb and to_jsonb(m)->>'app_id' is null
  and m.raw->'sender'=jsonb_build_object('id',m.psid) and m.raw->'recipient'=jsonb_build_object('id',m.page_id)
  and m.raw->'timestamp'=to_jsonb(extract(epoch from m.created_at)*1000)
  and m.created_at=date_trunc('milliseconds',m.created_at)
  and (m.raw-array['sender','recipient','timestamp','message','referral'])='{}'::jsonb
  and ((m.raw->'message')-'referral'::text)=jsonb_build_object('mid',m.mid,'text',m.body)
  and (not (m.raw ? 'referral') or not ((m.raw->'message') ? 'referral')
    or m.raw->'referral'=m.raw#>'{message,referral}')
  and jsonb_typeof(${referral}->'ad_id')='string' and ${referral}->>'ad_id' ~ '^[0-9]+$'
  and (not (${referral} ? 'source') or ${referral}->>'source'='ADS')
  and (not (${referral} ? 'type') or ${referral}->>'type'='OPEN_THREAD')
  and (${shape}),false) else false end`
export const captureReferralSql=referralSql(`(${referral}-array['ad_id','source','type'])='{}'::jsonb`)

// The webhook can also save an optional campaign ref. Never use the ref as
// evidence of a job by itself. Require the same registered ad, exact original
// envelope and matching click recorded for this page and person at receipt.
const taggedReferralSql=referralSql(`${referral}->>'source'='ADS' and ${referral}->>'type'='OPEN_THREAD'
  and jsonb_typeof(${referral}->'ref')='string' and ${referral}->>'ref' ~ '^[a-zA-Z0-9_.:-]{1,255}$'
  and (${referral}-array['ad_id','source','type','ref'])='{}'::jsonb`)

type Event={id:string,app:string,channel:string,available:boolean,created_at:Date,direction:string,
  capture:boolean,captureReferral:boolean,body:string|null,intact:boolean,failed:boolean,plainExchange:boolean,
  original:boolean,registered:boolean,reviewable:boolean,quote:string|null,adId:string|null}
export type NoticeOpening={draft:string,notices:string[]}

async function savedReferral(db:Pick<Client,'query'>,e:Event,page:string) {
  const {rows}=await db.query(`select 1 from public.messenger_messages m
    join recruitment.applicants a on a.id=$1 and a.channel='messenger' and a.contact=m.psid
    join recruitment.control c on c.singleton and c.settings->'adIds' ? $2::text
    join public.inbox_ad_clicks k on k.channel='messenger' and k.page_id=m.page_id and k.customer_id=m.psid
      and k.ad_id=$2 and k.source='ADS' and k.ref=${referral}->>'ref'
      and k.clicked_at between m.created_at and m.created_at+interval '1 minute'
    where m.page_id=$3 and m.mid=$4 and m.created_at=$5 and m.body=$6
      and ${referral}->>'ad_id'=$2 and (${taggedReferralSql}) limit 1`,
    [e.app,e.adId,page,e.id,e.created_at,e.body])
  return rows.length===1
}

// Verify the entire private chat. A town alone never establishes a job enquiry.
// Require an attributable registered job ad and exclude conflicting clicks.
export async function verifyNoticeOpening(db:Pick<Client,'query'>,turns:Turn[],events:Event[],page:string):Promise<NoticeOpening|undefined> {
  const n=turns.length
  if (n<1 || n>2 || events.length<=n || events.length>n+2 || !events[n].capture ||
      !turns[0].team || turns[0].team.id!==events.at(-1)?.id ||
      new Set(events.map(e=>e.id)).size!==events.length) return
  const first=events[0]
  if (events.some((e,i)=>!e.id || e.id.startsWith('local-') || e.channel!=='messenger' || !e.available ||
      e.app!==first.app || e.failed || +e.created_at>Date.now() ||
      (i && e.created_at<=events[i-1].created_at) || +e.created_at-+first.created_at>120000 ||
      (i>=n && !e.capture))) return
  for (const [i,t] of turns.entries()) {
    const e=events[n-1-i]
    const native=e===first && e.registered && !!e.adId && (e.captureReferral || await savedReferral(db,e,page))
    const plain=e.plainExchange && e.original && !e.adId
    if (e.direction!=='in' || !e.intact || !e.reviewable || (!native && !plain) || e.quote ||
        e.id!==t.inbound_id || e.body!==t.body ||
        +e.created_at!==+t.received || t.status || t.reply || t.sent_at || t.outbound_id || t.claimed ||
        t.restricted || t.resolved || t.unsafeHistory || t.acknowledged ||
        (i>0 && t.team) || (t.reason && (i!==0 || t.reason!==PRIVATE_REVIEW)) ||
        (t.storedReason && t.storedReason!==t.reason)) return
  }
  const company=n===2 && /^do you have (?:a )?company vehicle[?]$/i.test(turns[1].body.trim())
  if (n===2 && !company) return
  const town=turns[0].body.trim().replace(/^i live (?:in|at) /i,'').replace(/[.!]$/,'')
  if (!/^[a-z '-]{2,45}$/i.test(town) || /^(fuel|modern)$/i.test(town) || !zoneForLocality(town)) return
  const {rows}=await db.query<{ad:string,job:boolean}>(`select distinct k.ad_id as ad,
    coalesce(c.settings->'adIds' ? k.ad_id,false) as job
    from recruitment.applicants a cross join recruitment.control c join public.inbox_ad_clicks k on k.channel='messenger'
    where a.id=$1 and c.singleton and a.channel='messenger' and k.page_id=$2 and k.customer_id=a.contact
      and k.clicked_at between $3::timestamptz-interval '10 minutes' and $4::timestamptz+interval '1 minute' limit 2`,
    [first.app,page,first.created_at,events[events.length-1].created_at])
  const ads=new Set([...events.slice(0,n).map(e=>e.adId).filter(Boolean),...rows.map(r=>r.ad)])
  if (ads.size!==1 || rows.some(r=>!r.job) || (!first.registered && !rows.length)) return
  return {notices:events.slice(n).map(e=>e.id),draft:company
    ? 'I can’t confirm whether a company vehicle is available. Do you have your own vehicle?'
    : 'Thanks for your interest in rider recruitment. Do you have your own vehicle?'}
}
