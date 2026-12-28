import 'server-only'
import type { Client } from 'pg'
import { AI_AGENT_BUSINESSES, AI_AGENT_EMAIL, PRESENCE_WINDOW_MS } from '../inbox-ai-agent/contract'
import { explicitRiderEnquiry } from './rider-intent'
import { maxWait, PRIVATE_REVIEW } from './pending'
import { whatsappOpeningSql } from './verified-opening'
import type { Control, RecordRow, Turn } from './store'

type Correction = {business:string,owner:string,contact:string,id:string,body:string,created_at:Date}

// This is narrower than ordinary job routing. No availability, salary, "apply
// now", product or vehicle keywords can reopen an older sales conversation.
export const isWorkCorrection=(text:string)=>explicitRiderEnquiry(text) &&
  /^no[, .]+(?:i['’]?m|i am) (?:asking|enquiring|inquiring) (?:for|about) (?:the |a )?(?:work|driver|rider|contractor) application[.?!]?$/i.test(text.trim())

// Recovery is optional and lives inside a normal Recruitment transaction.
// A missing Sales migration must not roll back ordinary applications.
export async function correctionScope<T>(db:Client,fallback:T,work:()=>Promise<T>):Promise<T> {
  if (process.env.VERCEL_ENV!=='production') return fallback
  try {
    await db.query('savepoint work_correction')
  } catch (e) {
    if ((e as {code?:string}).code==='25P01') return fallback // no worker transaction
    throw e
  }
  try {
    return await work()
  } catch {
    await db.query('rollback to savepoint work_correction')
    console.warn('Recruitment skipped a Sales correction check. No message was sent by this check.')
    return fallback
  } finally {
    await db.query('release savepoint work_correction')
  }
}

// Consult the action ledger, never widen the inbox scan or replay a whole
// thread. Skip existing applicants and all other kinds of Sales actions.
export async function salesCorrections(db:Client,c:Control):Promise<Correction[]> {
  if (process.env.VERCEL_ENV!=='production' || !c.settings.collect || !c.settings.faq || c.settings.intake!=='open' || c.settings.mode!=='automatic') return []
  return correctionScope<Correction[]>(db,[],async()=>{
    if (!(await db.query("select to_regclass('public.inbox_ai_agent_actions') is not null as installed")).rows[0]?.installed) return []
    const found=await db.query<Correction>(`select a.business,split_part(a.thread_key,':',2) as owner,
      split_part(a.thread_key,':',3) as contact,a.inbound_message_id as id,a.customer_text as body,a.inbound_at as created_at
    from public.inbox_ai_agent_actions a
    where a.channel='whatsapp' and a.decision='held' and a.reason='product_unmatched'
      and a.created_at>=now()-interval '24 hours'
      and a.inbound_at>greatest($1::timestamptz,$2::timestamptz,now()-$3::int*interval '1 millisecond')
      and a.customer_text ilike 'no% application%' and length(a.customer_text)<=100
      and not exists(select from recruitment.applicants p where p.channel=a.channel and p.business=a.business
        and p.contact=split_part(a.thread_key,':',3))
      and not exists(select from recruitment.turns t where t.channel=a.channel and t.inbound_id=a.inbound_message_id)
    order by a.created_at desc,a.id desc limit 24`,[c.mode_since,c.installed_at,maxWait])
    return found.rows.filter(m=>isWorkCorrection(m.body))
  })
}

// Compare the current channel and Sales evidence both before queueing and
// under the existing sender lock. Only a standalone text or an intact pair
// of greeting + delivered AI product clarification may precede this answer.
export async function verifiedCorrection(db:Client,m:Correction,applicant?:string,lock=false) {
  if (!isWorkCorrection(m.body) || !m.id || /^local[:-]/i.test(m.id) || !/^2305\d{7}$/.test(m.contact) ||
      !AI_AGENT_BUSINESSES.some(b=>b.code===m.business && b.phoneNumberId===m.owner)) return null
  const {rows}=await db.query(`${whatsappOpeningSql}
    and m.created_at>=$3::timestamptz-interval '7 days' order by m.created_at desc limit 4`,
    [m.owner,m.contact,m.created_at])
  const [last,prior,first]=rows
  if (!last?.original || last.ad || last.direction!=='in' || last.id!==m.id || last.body!==m.body ||
      +last.created_at!==+m.created_at || (rows.length!==1 && rows.length!==3)) return null
  if (prior && (!first?.original || first.direction!=='in' || first.created_at>=prior.created_at ||
      !/^(?:hi|hello|hello! can i get more info on this\?|can i get more info on this\?)$/i.test(first.body) ||
      prior.direction!=='out' || !prior.intact || prior.created_at>=last.created_at ||
      !/^(?:(?:which|what) product (?:are you asking about|would you like|do you mean)\?(?: You can send the name or a photo\.)?|the price is rs [1-9][\d,]{1,5}\.?)$/i.test(prior.body))) return null
  const proof=await db.query<{name:string}>(`
    select c.profile_name as name from public.inbox_ai_agent_actions a
    join public.whatsapp_messages m on m.phone_number_id=$1 and m.wa_id=$2 and m.id=$3
    join public.whatsapp_conversations c using(phone_number_id,wa_id)
    join public.whatsapp_inbox_numbers n using(phone_number_id)
    cross join recruitment.control r
    where r.singleton and r.settings->>'mode'='automatic' and r.settings->>'intake'='open'
      and r.settings->>'collect'='true' and r.settings->>'faq'='true'
      and m.created_at>greatest(r.mode_since,r.installed_at,now()-$8::int*interval '1 millisecond')
      and m.created_at=$4 and m.direction='in' and m.body=$5 and c.last_message_at=m.created_at
      and c.last_inbound_at=m.created_at and c.last_snippet=m.body and n.can_read and n.can_send
      and not exists(select from public.whatsapp_messages x where x.phone_number_id=$1 and x.wa_id=$2
        and x.created_at>=m.created_at and x.id<>m.id)
      and a.business=$6 and a.channel='whatsapp' and a.thread_key=$7 and a.inbound_message_id=m.id
      and a.inbound_at=m.created_at and a.customer_text=m.body and a.created_at>=a.inbound_at
      and a.decided_at between a.created_at and now()-interval '2 minutes'
      and a.decision='held' and a.reason='product_unmatched'
      and a.reply_text in ('Which product are you asking about?', 'Which product would you like?', 'What product are you asking about?')
      and a.audit_id is null and a.provider_message_id is null and a.delivery_id is null and a."order" is null
      and a.flagged_at is null and a.flagged_by is null and a.flag_note is null and a.followup is null
      and to_jsonb(a) @> '{"retry_requested_at":null,"retry_requested_by":null}'::jsonb
      and coalesce(a.assist->>'afterSales','false')='false' and coalesce(a.assist->>'readyToOrder','false')='false'
      and not coalesce(a.assist ? 'productClarification',false)
      and not exists(select from public.inbox_ai_agent_thread_controls x where x.thread_key=$7 and x.paused)
      and not exists(select from public.inbox_ai_agent_presence x where x.thread_key=$7 and x.seen_at>=now()-$9::int*interval '1 millisecond')
      and not exists(select from public.inbox_thread_marks x where x.thread_key=$7)
      and not exists(select from public.inbox_thread_stars x where x.thread_key=$7)
      and not exists(select from public.inbox_call_outcomes x where x.thread_key=$7)
      and not exists(select from public.inbox_autopilot_controls x where x.channel='whatsapp' and x.owner_id=$1 and x.customer_id=$2 and x.paused)
      and not exists(select from public.deliveries x where x.status in ('pending','assigned') and
        (public.normalize_mru_phone(x.contact_1)=public.normalize_mru_phone($2) or
         public.normalize_mru_phone(x.contact_2)=public.normalize_mru_phone($2)))
      and not exists(select from recruitment.applicants x where x.business=$6 and x.channel='whatsapp'
        and x.contact=$2 and x.id is distinct from $10::uuid)
      and not exists(select from recruitment.turns x where x.channel='whatsapp' and x.inbound_id=m.id
        and x.applicant_id is distinct from $10::uuid)
      and not exists(select from public.inbox_ai_agent_actions x where x.thread_key=$7 and x.id<>a.id
        and x.created_at>=m.created_at-interval '7 days' and x.inbound_message_id is distinct from $11::text)
      and not exists(select from public.inbox_reply_audits h where h.thread_key=$7 and h.created_at>=m.created_at-interval '7 days'
        and ($11::text is null or not exists(select from public.inbox_ai_agent_actions x
          where x.thread_key=$7 and x.inbound_message_id=$11 and x.audit_id=h.id)))
      and ($11::text is null or exists(
        select from public.inbox_ai_agent_actions x join public.inbox_reply_audits h on x.audit_id=h.id
        join public.profiles p on p.id=h.user_id and p.approved and p.email=$13 and p.role='marketing_agent'
        join public.whatsapp_messages f on f.phone_number_id=$1 and f.wa_id=$2 and f.id=$11
        join public.whatsapp_messages o on o.phone_number_id=$1 and o.wa_id=$2 and o.id=$12
        where x.thread_key=$7 and x.business=$6 and x.channel='whatsapp' and x.decision='sent'
          and x.inbound_message_id=f.id and x.inbound_at=f.created_at and x.customer_text=f.body
          and x.delivery_id is null and x."order" is null and x.flagged_at is null and x.followup is null
          and o.status in ('delivered','read') and x.provider_message_id=o.id and x.reply_text=o.body
          and h.channel='whatsapp' and h.business=$6 and h.thread_key=$7 and h.created_at<m.created_at
          and h.origin='ai' and h.order_action='none' and not h.has_attachment and h.sent_text=o.body
          and h.customer_text=f.body))
    ${lock?'for share of a':''}`,[m.owner,m.contact,m.id,m.created_at,m.body,m.business,'whatsapp:'+m.owner+':'+m.contact,
      maxWait,PRESENCE_WINDOW_MS,applicant??null,first?.id??null,prior?.id??null,AI_AGENT_EMAIL])
  return proof.rows.length===1 ? proof.rows[0] : null
}

export async function confirmCorrection(db:Client,a:RecordRow,t:Turn,owner:string,lock:boolean) {
  return a.stage==='new' && !a.owner_id && !a.owner_name && !a.details && !a.slot_id && a.channel==='whatsapp' &&
    !!a.contact && !t.status && !t.claimed && !t.sent_at && !t.outbound_id && !t.reply && !t.team && !t.unsafeHistory &&
    !t.hasUpload && !t.resolved && !t.restricted && t.reason===PRIVATE_REVIEW && t.storedReason===PRIVATE_REVIEW &&
    !!await verifiedCorrection(db,{owner,business:a.business,contact:a.contact,id:t.inbound_id,body:t.body,created_at:t.received},a.id,lock)
}
