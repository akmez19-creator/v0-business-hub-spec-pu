import 'server-only'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'
import { actorFor,transaction } from '@/lib/recruitment/store'
import { AI_AGENT_BUSINESSES,AI_AGENT_EMAIL,HOLD_LABELS,HOLD_REASONS,type Decision,type HoldReason } from '@/lib/inbox-ai-agent/contract'
import type { ReplyOrigin } from '@/lib/inbox/reply-audit'

type Entry={
  business:'MBM'|'DBM',channel:'messenger'|'whatsapp',decision:Exclude<Decision,'pending'>,reason:HoldReason|null,
  at:Date,customer:string,draft:string|null,staff:string|null,origin:ReplyOrigin|null,answered:Date|null
}
const scopes=AI_AGENT_BUSINESSES.flatMap(({code,pageId,phoneNumberId})=>[
  {business:code,channel:'messenger',owner:pageId},{business:code,channel:'whatsapp',owner:phoneNumberId},
])

// A thread alone is insufficient. Bind the selected action to its native
// inbound, then require the nearest previous action for the same text.
// Audit records have no inbound ID, so even a unique match is tentative.
const lookup=`
  with chosen as (
    select a.*,coalesce(a.decided_at,a.created_at) as at
    from public.inbox_ai_agent_actions a join jsonb_to_recordset($2::jsonb)
      as s(business text,channel text,owner text) using(business,channel)
    where a.id=$1 and a.decision in ('held','failed','sent','watched')
      and coalesce(a.decided_at,a.created_at) between a.created_at and now()
      and nullif(btrim(a.customer_text),'') is not null and length(a.customer_text)<=2000
      and ((a.channel='messenger' and exists (select from public.messenger_messages m
        where m.page_id=s.owner and a.thread_key='messenger:'||m.page_id||':'||m.psid
          and m.mid=a.inbound_message_id and m.direction='in' and m.body=a.customer_text
          and m.raw#>'{message,is_deleted}' is null))
        or (a.channel='whatsapp' and exists (select from public.whatsapp_messages m
        where m.phone_number_id=s.owner and a.thread_key='whatsapp:'||m.phone_number_id||':'||m.wa_id
          and m.id=a.inbound_message_id and m.direction='in' and m.type='text' and m.body=a.customer_text)))
  ), replies as (
    select r.created_at,r.sent_text,r.origin,lead(r.created_at) over (order by r.created_at,r.id) as next_at
    from chosen a join public.inbox_reply_audits r on r.channel=a.channel and r.thread_key=a.thread_key
      and r.customer_text=a.customer_text and (r.business is null or r.business=a.business)
      and r.created_at>a.at and r.created_at<=least(now(),a.at+interval '30 minutes')
    join public.profiles p on p.id=r.user_id and p.approved is true
      and p.role in ('admin','manager','marketing_agent') and lower(btrim(p.email)) not in ('',$3)
    where r.origin in ('ai','ai_edited','ai_replaced','manual') and nullif(btrim(r.sent_text),'') is not null
      and not exists(select from public.inbox_ai_agent_actions b where b.id<>a.id and b.thread_key=a.thread_key
        and b.channel=a.channel and b.customer_text=a.customer_text
        and coalesce(b.decided_at,b.created_at) between a.at and r.created_at)
    order by r.created_at,r.id limit 1
  )
  select business,channel,decision,reason,at,customer_text as customer,reply_text as draft,
    r.sent_text as staff,r.origin,r.created_at as answered
  from chosen left join replies r on r.next_at is distinct from r.created_at`

// This comparison is server-rendered for an admin only. Keep identifiers,
// contact fields, action metadata and profile details out of the page.
const display=(text:string)=>text.replace(/https?:\/\/\S+|\S+@\S+|\+?\d(?:[ .()-]*\d){7,}/gi,'[hidden]')

export async function loadCase(action:string) {
  if (typeof action!=='string' || !/^[1-9]\d{0,15}$/.test(action) || !Number.isSafeInteger(Number(action))) return null
  try {
    if (await phoneContext()) return null
    const auth=await createClient()
    const {data:{user},error}=await auth.auth.getUser()
    if (error || !user?.id || user.app_metadata?.support_view) return null
    return await transaction(async db=>{
      const actor=await actorFor(db,user.id)
      if (actor.role!=='admin') return null
      const {rows}=await db.query<Entry>(lookup,[action,JSON.stringify(scopes),AI_AGENT_EMAIL])
      const row=rows[0]
      if (!row || rows.length!==1) return null
      return {business:row.business,channel:row.channel,decision:row.decision,
        reason:row.reason && HOLD_REASONS.includes(row.reason)?HOLD_LABELS[row.reason]:null,
        at:row.at.toISOString(),customer:display(row.customer),draft:row.draft?display(row.draft):null,
        match:row.staff && row.origin && row.answered ? {
          text:display(row.staff),origin:row.origin,at:row.answered.toISOString(),
        } : null}
    },true)
  } catch {return null}
}

// Resolve a dashboard action only on the authorised server. Phone numbers
// and provider IDs are never embedded in the case list or browser URL.
export async function caseThread(adminId:string,action:string) {
  if (!/^[1-9]\d{0,15}$/.test(action) || !Number.isSafeInteger(Number(action))) return null
  return transaction(async db=>{
    if ((await actorFor(db,adminId)).role!=='admin') return null
    const {rows}=await db.query<{thread_key:string}>(`
      select a.thread_key from public.inbox_ai_agent_actions a
      join jsonb_to_recordset($2::jsonb) as s(business text,channel text,owner text) using(business,channel)
      where a.id=$1 and a.decision in ('held','failed','sent','watched')
        and a.thread_key=a.channel||':'||s.owner||':'||split_part(a.thread_key,':',3)
        and split_part(a.thread_key,':',3) ~ '^[0-9]{5,30}$'`,[action,JSON.stringify(scopes)])
    return rows.length===1?rows[0].thread_key:null
  },true)
}
