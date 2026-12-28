import 'server-only'
import type { Client } from 'pg'
import { activeFor, activeForHold, bindTurn, boundRule, candidatePhrase, hasRecovery } from '@/lib/mega-ai/live-wording'
import { AI_AGENT_BUSINESSES, PRESENCE_WINDOW_MS } from '@/lib/inbox-ai-agent/contract'
import { jobInterestClue, newRoutingTurn } from './rider-intent'
import { classifyRecruitment } from './routing'
import { topicCandidate } from './topic-candidate'
import { verifiedOpening } from './verified-opening'
import { LIVE_OPENING, maxWait, CHECKED, CHANNEL_HELD, FOLLOWUP_HELD, PRIVATE_HELD } from './pending'
import type { RecordRow, Turn } from './store'

type Opening = {channel:string,owner:string,contact:string,id:string,body:string,created_at:Date}
type Phase = 'sales'|'ingest'|'preview'|'reserve'|'recovery'

// A new phrase only supplies the missing opening clue. Never replace a
// built-in correction, ad, purchase, mixed enquiry or topic-reader decision.
export function liveCandidate(text:string) {
  if (!text || !candidatePhrase('rider',text) || jobInterestClue(text) || topicCandidate(text)) return false
  return classifyRecruitment({text,recentJob:false})==='other' && classifyRecruitment({text,recentJob:true})==='job'
}

const messenger = `
  select 1 from public.messenger_messages m
  join public.messenger_conversations c using(page_id,psid)
  where m.page_id=$1 and m.psid=$2 and m.mid=$3 and m.created_at=$4 and m.body=$5
    and m.raw#>>'{recipient,id}'=$1 and m.raw->>'timestamp'=floor(extract(epoch from m.created_at)*1000)::bigint::text
    and c.last_message_at=m.created_at and c.last_from_customer and c.done_at is null
    and c.ad_id is null and c.product_id is null and c.product is null
    and not exists(select from public.messenger_messages where page_id=$1 and psid=$2 and mid<>$3)
    and not exists(select from public.messenger_ad_refs where page_id=$1 and sender_id=$2)
    and not exists(select from public.inbox_ad_clicks where channel='messenger' and page_id=$1 and customer_id=$2)`

const whatsapp = `
  select 1 from public.whatsapp_messages m
  join public.whatsapp_conversations c using(phone_number_id,wa_id)
  join public.whatsapp_inbox_numbers n using(phone_number_id)
  where m.phone_number_id=$1 and m.wa_id=$2 and m.id=$3 and m.created_at=$4 and m.body=$5
    and n.can_read and n.can_send and c.last_inbound_at=m.created_at and c.last_message_at=m.created_at
    and c.first_ad_id is null and c.latest_ad_id is null
    and not exists(select from public.whatsapp_messages where phone_number_id=$1 and wa_id=$2 and id<>$3)
    and not exists(select from public.inbox_ad_clicks where channel='whatsapp' and phone_number_id=$1 and customer_id=$2)
    and not exists(select from public.deliveries where status in ('pending','assigned') and
      (public.normalize_mru_phone(contact_1)=public.normalize_mru_phone($2)
      or public.normalize_mru_phone(contact_2)=public.normalize_mru_phone($2)))`

async function eligible(db:Client, m:Opening, phase:Phase, applicant?:string) {
  const wa=m.channel==='whatsapp'
  const business=AI_AGENT_BUSINESSES.find(b=>(wa?b.phoneNumberId:b.pageId)===m.owner)
  if (!business || (!wa && m.channel!=='messenger') || !liveCandidate(m.body) || /^local[:-]/i.test(m.id)) return null
  const lock=phase!=='sales' && phase!=='preview'
  const opening=phase!=='recovery' && newRoutingTurn(m.created_at)
    ? await activeFor(db,'rider',m.body,m.created_at,lock) : null
  const rule=opening ?? (applicant ? await activeForHold(db,'rider',m.body,m.created_at,lock) : null)
  if (!rule || rule.area!=='rider' || !rule.id || rule.revokedAt || rule.phrase!==candidatePhrase('rider',m.body) ||
      !(opening ? +m.created_at>Date.parse(rule.activatedAt)
        : rule.includeHeld===true && +m.created_at<Date.parse(rule.activatedAt))) return null
  if (applicant && await boundRule(db,m.channel,m.id,applicant)!==(phase==='recovery'?null:rule.id)) return null
  if (!await verifiedOpening(db,m,rule)) return null

  // Sales only needs to suppress its own draft before the next scan. The
  // scanner and sender also check staff and customer state under their lock.
  if (phase==='sales') {
    const proof=await db.query(wa?whatsapp:messenger,[m.owner,m.contact,m.id,m.created_at,m.body])
    return proof.rows.length===1 ? rule : null
  }
  const key=[m.channel,m.owner,m.contact].join(':')
  const {rows}=await db.query(`
    select 1 from recruitment.control r where r.singleton
      and r.settings @> '{"mode":"automatic","intake":"open","collect":true,"faq":true}'::jsonb
      and $4::timestamptz>greatest(r.installed_at,r.mode_since,clock_timestamp()-$11*interval '1 millisecond')
      and $4::timestamptz<=clock_timestamp()
      and exists(${wa?whatsapp:messenger})
      and not exists(select from recruitment.applicants where business=$6 and channel=$7 and contact=$2 and id is distinct from $9::uuid)
      and not exists(select from public.inbox_thread_marks where thread_key=$8)
      and not exists(select from public.inbox_thread_stars where thread_key=$8)
      and not exists(select from public.inbox_call_outcomes where thread_key=$8)
      and not exists(select from public.inbox_ai_agent_thread_controls where thread_key=$8 and paused)
      and not exists(select from public.inbox_ai_agent_presence where thread_key=$8 and seen_at>=now()-$10*interval '1 millisecond')
      and not exists(select from public.inbox_autopilot_controls where channel=$7 and owner_id=$1 and customer_id=$2 and paused)
      and not exists(select from public.inbox_reply_audits where thread_key=$8)
      and not exists(select from public.inbox_ai_agent_actions x where x.thread_key=$8 and
        (x.business=$6 and x.channel=$7 and x.inbound_message_id=$3 and x.inbound_at=$4 and x.customer_text=btrim($5)
          and x.decision='held' and x.reason='agent_has_it' and starts_with(x.reason_detail,'Recruitment enquiry.')
          and x.audit_id is null and x.provider_message_id is null and x.delivery_id is null and x."order" is null
          and x.flagged_at is null and x.flagged_by is null and x.followup is null
          and to_jsonb(x)->>'retry_requested_at' is null and to_jsonb(x)->>'retry_requested_by' is null) is not true)`,
    [m.owner,m.contact,m.id,m.created_at,m.body,business.code,m.channel,key,applicant??null,
      PRESENCE_WINDOW_MS,applicant?maxWait:600000])
  return rows.length===1 ? rule : null
}

export async function salesOpening(db:Client,m:Opening) {
  return !!await eligible(db,m,'sales')
}

// The turn and immutable activation binding are inserted together. A
// separate marker survives a missing rule table or undo, even under load.
export async function stageOpening(db:Client,m:Opening,business:string,name:string) {
  const rule=await eligible(db,m,'ingest')
  if (!rule) return null
  const {rows}=await db.query(`insert into recruitment.applicants(channel,business,contact,name)
    values($1,$2,$3,$4) on conflict do nothing returning id`,[m.channel,business,m.contact,name])
  const id=rows[0]?.id as string|undefined
  if (!id) return null
  await db.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
    values($1,$2,$3,$4,$5,$6)`,[m.channel,m.id,id,m.created_at,m.body,LIVE_OPENING])
  await bindTurn(db,rule,m.channel,m.id,id)
  return id
}

export async function confirmOpening(db:Client,a:RecordRow,t:Turn,owner:string,preview:boolean) {
  if (!a.contact || a.channel==='manual' || a.owner_id || a.owner_name || a.details || a.slot_id || a.stage!=='new' ||
      t.reason!==LIVE_OPENING || t.storedReason!==LIVE_OPENING || t.resolved || t.status || t.team || t.restricted ||
      t.acknowledged || t.unsafeHistory || t.hasUpload || t.claimed || t.sent_at || t.outbound_id || t.reply) return false
  return !!await eligible(db,{channel:a.channel,owner,contact:a.contact,id:t.inbound_id,body:t.body,created_at:t.received},
    preview?'preview':'reserve',a.id)
}

// Review a bounded set of genuine no-send holds only. The SQL prefilter
// narrows to active, opted-in phrases before reading any channel history.
// Each candidate must pass the exact TypeScript normalizer and both original
// channel checks again. Nothing here invokes a model or transmits a message.
export async function queueHeldOpenings(db:Client) {
  if (!await hasRecovery(db,'rider')) return 0
  const reasons=[CHECKED,CHANNEL_HELD,FOLLOWUP_HELD,PRIVATE_HELD]
  const {rows}=await db.query<Omit<Opening,'owner'> & {applicant:string,business:string,reason:string}>(`
    select a.id as applicant,a.contact,a.business,a.channel,t.inbound_id as id,t.received as created_at,t.body,t.reason
    from recruitment.turns t join recruitment.applicants a on a.id=t.applicant_id and a.channel=t.channel
    join mbm_mega_wording.approvals p on p.area='rider' and p.include_held is true and p.revoked_at is null
      and p.rule_version=1 and t.received<p.activated_at and p.activated_at<=now()
      and p.phrase=regexp_replace(trim(regexp_replace(lower(translate(normalize(t.body,NFC),'’'||chr(160)||chr(8239),chr(39)||'  ')),
        ' +',' ','g')), ' *[.!?]{1,3}$','')
    cross join recruitment.control c
    where c.singleton and a.stage='new' and a.slot_id is null and a.owner_id is null and a.owner_name is null
      and a.details='' and a.contact is not null and a.business in ('MBM','DBM')
      and t.channel in ('messenger','whatsapp') and t.received>now()-interval '23 hours 50 minutes'
      and t.received>greatest(c.installed_at,c.mode_since) and t.reason=any($1::text[])
      and not t.restricted and not t.resolved and t.status is null and t.reply is null
      and t.claimed is null and t.sent_at is null and t.outbound_id is null and length(t.body) between 1 and 160
      and not exists(select from recruitment.turns n where n.applicant_id=a.id
        and (n.inbound_id<>t.inbound_id or n.channel<>t.channel))
      and not exists(select from mbm_mega_wording.turn_rules b where b.channel=t.channel and b.inbound_id=t.inbound_id)
      and not exists(select from mbm_mega_wording.approvals old where old.phrase=p.phrase and old.revoked_at>=t.received)
    -- Rotate matching holds so stale native evidence on one set of rows
    -- cannot indefinitely block subsequent standalone openings.
    order by hashtextextended(t.inbound_id,floor(extract(epoch from now())/60)::bigint),t.received
    limit 20 for update of t,a skip locked`,[reasons])
  let queued=0
  for (const row of rows) {
    const b=AI_AGENT_BUSINESSES.find(b=>b.code===row.business)
    if (!b) continue
    const owner=row.channel==='whatsapp'?b.phoneNumberId:b.pageId
    const rule=await eligible(db,{...row,owner},'recovery',row.applicant)
    if (!rule) continue
    const changed=await db.query(`update recruitment.turns set reason=$1 where channel=$2 and inbound_id=$3
      and applicant_id=$4 and reason=$5 and received=$6 and body=$7 and not restricted and not resolved
      and status is null and claimed is null and reply is null and sent_at is null and outbound_id is null
      returning inbound_id`,[LIVE_OPENING,row.channel,row.id,row.applicant,row.reason,row.created_at,row.body])
    if (changed.rows.length!==1) continue
    await bindTurn(db,rule,row.channel,row.id,row.applicant)
    queued++
  }
  return queued
}
