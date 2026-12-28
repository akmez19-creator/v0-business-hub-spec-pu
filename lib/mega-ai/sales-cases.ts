import 'server-only'
import { randomBytes } from 'node:crypto'
import type { Client } from 'pg'
import { declinesPurchase, isCancellationRequest } from '@/lib/inbox/cancellation-review'
import { fold } from '@/lib/inbox/confirmation-gate'
import { isAfterSalesMessage, reportsFault } from '@/lib/inbox/after-sales'
import { explicitRiderEnquiry } from '@/lib/recruitment/rider-intent'
import { classifyRecruitment, isDirectRiderApplication } from '@/lib/recruitment/routing'
import { AI_AGENT_BUSINESSES, HOLD_REASONS, PRESENCE_WINDOW_MS } from '@/lib/inbox-ai-agent/contract'

export type SalesCase = {
  id: string
  thread: string
  reason: string
  issue?: string
  signal?: 'job' | 'declined' | 'stop' | 'mixed' | 'support'
  channel: 'messenger' | 'whatsapp'
  business: string
  at: string
  state: 'later_reply' | 'newer' | 'closed' | 'protected' | 'uncertain' | 'unverified' | 'waiting'
  detail: string
}

// For distinct counts within this process only. Never put the opaque key
// in links or send it to a model. Only the action ID is a drill-down key.
const salt = randomBytes(32).toString('hex')
const scopes = AI_AGENT_BUSINESSES.flatMap(({ code, pageId, phoneNumberId }) => [
  { business: code, channel: 'messenger', owner: pageId },
  { business: code, channel: 'whatsapp', owner: phoneNumberId },
])

// Exact fixed reasons from sales-policy, sales-offers and ai-assist only.
// Reasons that interpolate a customer's product or message stay unclassified.
const issues = {
  'No exact active-ad product could be identified for this enquiry.': 'missing_product',
  'No exact active-ad product was established for this enquiry.': 'missing_product',
  'Meta ad status or the product link could not be verified. Check Ads Manager.': 'ad_link',
  'The clicked ad is not verified as on for this product today.': 'ad_link',
  'No ad for this post is verified as on today for this product.': 'ad_link',
  'No ad is verified as on today for this exact product on this page.': 'ad_link',
  'The exact product is no longer verifiable in the catalogue.': 'catalogue',
  'The named product did not match the catalogue; do not fall back to the clicked ad.': 'catalogue',
  'The draft refers to a different product from the customer’s enquiry.': 'product_conflict',
  'The customer mentioned another product more recently. Confirm which item they want.': 'product_conflict',
  'The customer mentioned several products. Confirm which one they want before replying.': 'product_conflict',
  'A new item or quantity increase needs a verified sales offer.': 'order_conflict',
  'The proposed booking does not match the product, quantity and price verified for the enquiry.': 'order_conflict',
  'The requested quantity needs review.': 'quantity',
  'No current selling price is set.': 'price',
  'The catalogue price changed or does not match the draft.': 'price',
}

const findings = {
  original: ['unverified', 'The original private message, sender, text or time could not be verified.'],
  changed: ['unverified', 'The original message was edited or removed.'],
  context: ['unverified', 'The latest activity is incomplete, ambiguous or out of sync.'],
  send: ['uncertain', 'A send is pending, failed or could not be verified against the channel.'],
  audit: ['uncertain', 'Reply activity has no matching later message in the channel.'],
  outbound: ['later_reply', 'A later outgoing message is recorded. This does not establish delivery or resolution.'],
  incoming: ['newer', 'The customer wrote again. Review the latest message in this conversation.'],
  expired: ['closed', 'The original inbound message is outside the 24-hour reply window.'],
  staff: ['protected', 'A staff mark, active agent, flag or takeover protects this conversation.'],
  channel: ['protected', 'The channel is unavailable for replies.'],
  job: ['protected', 'Recruitment activity needs to stay separate from customer replies.'],
  hold: ['protected', 'Existing order, review or routing safeguards apply.'],
  waiting: ['waiting', 'Latest verified inbound with no later reply recorded. Review before taking action.'],
} as const satisfies Record<string, readonly [SalesCase['state'], string]>

type Signal = NonNullable<SalesCase['signal']>
const protection = {
  job: 'The latest message asks about recruitment. Check the application before any follow-up.',
  declined: 'The customer appears to decline or request cancellation. Check any existing order. Cancellation is not confirmed.',
  stop: 'The customer asks to stop contact. Keep further outreach on hold.',
  mixed: 'The latest message combines recruitment and customer concerns. Review both before any follow-up.',
  support: 'The message concerns a possible delivery or product issue. Check the existing order first.',
} as const satisfies Record<Signal, string>

// Read-only evidence for an otherwise waiting turn. No booking, ownership,
// opt-out, cancellation or other business state is changed by this report.
function wordingSignal(text: string): Signal | undefined {
  const s = fold(text).replace(/'/g, '').replace(/[.,!:;]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:hi |hello |bonjour |sorry )?(?:please |kindly |svp )?/, '')
  const request = s.replace(/ (?:please|svp|merci|thanks?|thank you)(?: anyways?)?$/, '')
  if (/^(?:stop|unsubscribe(?: me)?|opt out|stop (?:contacting|messaging|texting|calling) me)$/.test(request) ||
      /^(?:do not|dont) (?:contact|message|text|call) me(?: again| anymore)?$/.test(request) ||
      /^(?:remove me from (?:your|the) (?:mailing )?list|ne me contactez plus|pa kontakte mwa ankor)$/.test(request)) return 'stop'

  const route = classifyRecruitment({ text, recentJob: false })
  const job = explicitRiderEnquiry(text) || isDirectRiderApplication(text)
  const support = reportsFault(text) || (isAfterSalesMessage(text) &&
    /\b(?:refund|complaint|remboursement|wrong (?:item|product)|my (?:order|product)|received|delivered)\b/.test(s)) ||
    /\b(?:where is my (?:order|delivery|parcel|rider)|no delivery yet|(?:driver|rider) (?:did not|didnt) deliver|not (?:yet )?received my order|kot mo (?:komann|colis))\b/.test(s)
  const cancel = declinesPurchase(text) || isCancellationRequest(text)
  const work = job || route === 'job' || /\b(?:work|job|rider|driver|contractor) application\b/.test(s)
  const shopping = /\b(?:orders?|products?|parcel|buy|price|purchase|i (?:want|need) (?:one|two|\d+))\b/.test(s)
  if (route === 'mixed' || (work && (cancel || support || shopping))) return 'mixed'
  if (job) return 'job'
  if (support) return 'support'
  if (cancel || /^(?:no (?:thanks?|thank you)|non merci)$/.test(s) ||
      /^(?:(?:i am |im )?(?:not|no longer) interested|pas interesse[es]?|mo pa interese)$/.test(request)) return 'declined'
}

type Result = Omit<SalesCase, 'state' | 'detail' | 'at' | 'issue' | 'signal'> & {
  code: keyof typeof findings; at: Date; issue: string | null; wording: string | null
}

// Freeze the cohort by creation time, exactly as in salesSummary. Evidence
// still includes replies and controls after the chosen end. Scan the native
// history once per distinct scoped conversation, not once per action.
const sql = String.raw`
  with bounds as (
    select least(now(), coalesce($1::timestamptz, now())) as until
  ), scope as (
    select * from jsonb_to_recordset($2::jsonb) as s(business text,channel text,owner text)
  ), held as materialized (
    select a.id,a.created_at,a.channel,a.thread_key,a.inbound_message_id as mid,a.inbound_at,a.customer_text,
      s.business,s.owner,split_part(a.thread_key,':',3) as contact,
      case when a.reason=any($3::text[]) then a.reason else 'other' end as reason,
      case when a.reason='sales_offer_unverified' then $4::jsonb->>a.reason_detail end as issue,
      -- The base ledger predates retry columns. SQL NULL from a missing
      -- column is distinct from a present, explicitly empty JSON null.
      a.provider_message_id is not null or a.audit_id is not null
        or to_jsonb(a)->'retry_requested_at' is distinct from 'null'::jsonb
        or to_jsonb(a)->>'retry_requested_by' is not null
        or (a.reason='send_unavailable' and a.reason_detail='Recovery started. Verify the conversation and orders before retrying if this does not finish.')
        as pending,
      a.delivery_id is not null or a."order" is not null or a.assist->>'afterSales'='true' as order_guard
    from public.inbox_ai_agent_actions a cross join bounds
    left join scope s on s.business=a.business and s.channel=a.channel
    where a.created_at between until-interval '24 hours' and until
      and a.channel in ('messenger','whatsapp') and a.decision='held'
      and (a.reason='agent_has_it' and starts_with(a.reason_detail,'Recruitment enquiry.')) is not true
  ), targets as materialized (
    select thread_key,channel,owner,contact,business,date_trunc('second',min(inbound_at)) as since
    from held
    where contact ~ '^[0-9]{5,30}$' and thread_key=channel||':'||owner||':'||contact
      and inbound_at<=created_at
    group by thread_key,channel,owner,contact,business
  ), native as (
    select t.thread_key,m.mid,m.direction,m.created_at,m.body,
      not m.is_echo and m.raw#>>'{sender,id}'=m.psid and m.raw#>>'{recipient,id}'=m.page_id
        and m.raw#>>'{message,mid}'=m.mid and m.raw#>>'{message,text}'=m.body
        and not (m.raw ?| array['imported','postback','reaction','message_edit','message_reaction'])
        and not ((m.raw->'message') ?| array['attachments','reply_to','is_deleted','is_edited','edit','is_echo','quick_reply','reaction','is_forwarded'])
        and coalesce(m.attachments,'null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb) as original,
      (m.raw is null or m.raw in ('null'::jsonb,'{}'::jsonb) or
        (m.raw#>>'{message,is_echo}'='true' and m.raw#>>'{message,mid}'=m.mid
         and m.raw#>>'{message,text}'=m.body and m.raw#>>'{sender,id}'=m.page_id
         and m.raw#>>'{recipient,id}'=m.psid and m.raw#>'{message,is_deleted}' is null
         and m.raw#>'{message,is_edited}' is null and not (m.raw ? 'message_edit'))) as sent,
      case when m.raw#>'{message,is_deleted}' is not null or m.raw#>'{message,is_edited}' is not null
        or m.raw#>'{message,edit}' is not null then m.mid else m.raw#>>'{message_edit,mid}' end as changed
    from targets t join public.messenger_messages m on t.channel='messenger' and m.page_id=t.owner
      and m.psid=t.contact and m.created_at>=t.since
    where (m.direction='out' and not m.is_echo and m.app_id is null
      and m.raw#>>'{_akmez_history,source}'='meta_graph'
      and coalesce(m.raw#>>'{_akmez_history,liveWebhookSeen}','false')<>'true'
      and coalesce(m.attachments,'null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)
      and lower(rtrim(btrim(m.body),'.')) in ('lead information detected and captured','your ai agent transferred this chat to you')) is not true
    union all
    select t.thread_key,m.id,m.direction,m.created_at,m.body,
      m.type='text' and m.status is null and to_jsonb(m) @> '{"media_id":null,"error":null}'::jsonb
        and m.raw->>'type'='text' and m.raw->>'from'=m.wa_id
        and m.raw->>'id'=m.id and m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook'
        and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
        and coalesce(m.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
        and not (m.raw ?| array['imported','context','audio','image','video','document','contacts','location','sticker',
          'revoke','reaction','edit','is_edited','interactive','button','errors','unsupported','forwarded']),
      m.type='text' and m.status in ('sent','delivered','read') and to_jsonb(m) @> '{"media_id":null,"error":null}'::jsonb
        and m.raw#>'{_inbox,receipts,failed}' is null and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
        and not (m.raw ?| array['errors','edit','revoke','imported','reaction','is_edited'])
        and (not (m.raw ? 'id') or m.raw->>'id'=m.id)
        and (not (m.raw ? 'to') or m.raw->>'to'=m.wa_id)
        and (not (m.raw ? 'text') or m.raw#>>'{text,body}'=m.body)
        and ((m.raw#>>'{_inbox,contentSource}'='send' and m.raw->>'localSend'='true')
          or (m.raw#>>'{_inbox,contentSource}'='webhook' and m.raw->>'id'=m.id and m.raw->>'to'=m.wa_id
            and m.raw->>'type'='text' and m.raw#>>'{text,body}'=m.body)),
      coalesce(m.raw#>>'{edit,original_message_id}',m.raw#>>'{revoke,original_message_id}',m.raw#>>'{revoke,message_id}')
    from targets t join public.whatsapp_messages m on t.channel='whatsapp' and m.phone_number_id=t.owner
      and m.wa_id=t.contact and m.created_at>=t.since
  ), events as materialized (
    -- Transcript and action times are ISO dates with millisecond precision.
    -- Keep sub-millisecond collisions ambiguous instead of inventing an order.
    select thread_key,mid,direction,body,original,sent,changed,date_trunc('milliseconds',created_at) as created_at,
      count(*) over(partition by thread_key,date_trunc('milliseconds',created_at))>1 as tied,
      mid !~ '^local[:-]' and nullif(btrim(mid),'') is not null and nullif(btrim(body),'') is not null
      and created_at<=now() as usable
    from native
  ), signals as (
    select thread_key,max(created_at) as latest,
      max(created_at) filter(where direction='in' and usable and original) as incoming,
      max(created_at) filter(where direction='out' and usable and sent) as outgoing,
      max(created_at) filter(where direction='out' and (usable and sent) is not true) as doubtful,
      max(created_at) filter(where direction='in' and (usable and original) is not true) as incomplete,
      array_agg(changed) filter(where changed is not null) as changes
    from events group by thread_key
  ), proof as (
    select h.id,bool_or(e.tied) as tied,count(*)=1 and bool_and(e.usable and e.original and e.direction='in'
      and h.thread_key=h.channel||':'||h.owner||':'||h.contact
      and e.created_at=h.inbound_at
      and btrim(e.body,E' \t\r\n')=h.customer_text) as matched
    from held h join events e on e.thread_key=h.thread_key and e.mid=h.mid
    group by h.id
  ), heads as materialized (
    select t.thread_key,date_trunc('milliseconds',m.last_message_at) as last_message_at,
      m.last_from_customer as incoming,m.done_at,true as available
    from targets t join public.messenger_conversations m on t.channel='messenger' and m.page_id=t.owner and m.psid=t.contact
    union all
    select t.thread_key,date_trunc('milliseconds',c.last_message_at),
      date_trunc('milliseconds',c.last_inbound_at)=date_trunc('milliseconds',c.last_message_at),
      null::timestamptz,n.can_read and n.can_send
    from targets t join public.whatsapp_conversations c on t.channel='whatsapp'
      and c.phone_number_id=t.owner and c.wa_id=t.contact
    left join public.whatsapp_inbox_numbers n on n.phone_number_id=c.phone_number_id
  ), actions as materialized (
    select t.thread_key,max(a.inbound_at) as newest,bool_or(a.flagged_at is not null) as flagged,
      max(a.created_at) filter(where a.decision in ('sent','failed','pending')) as send_at
    from targets t join public.inbox_ai_agent_actions a using(thread_key)
    group by t.thread_key
  ), audits as materialized (
    select t.thread_key,max(a.created_at) as last_at from targets t join public.inbox_reply_audits a
      on a.thread_key=t.thread_key and a.channel=t.channel and a.created_at>=t.since group by t.thread_key
  ), assessed as materialized (
    select h.id,h.customer_text,encode(sha256(convert_to($5 || h.thread_key,'UTF8')),'hex') as thread,
      h.reason,h.issue,h.channel,coalesce(h.business,'other') as business,h.created_at as at,
      case
        when h.mid=any(s.changes) then 'changed'
        when h.owner is null or h.inbound_at>h.created_at or p.matched is not true then 'original'
        when s.outgoing=h.inbound_at or s.doubtful>=greatest(h.inbound_at,s.outgoing) then 'send'
        when s.outgoing>h.inbound_at and s.latest=s.outgoing and s.incoming<s.outgoing
          and s.incomplete is distinct from s.outgoing then 'outbound'
        when s.incoming>h.inbound_at and s.latest=s.incoming and s.outgoing is distinct from s.incoming
          and s.incomplete is distinct from s.incoming then 'incoming'
        when s.outgoing>h.inbound_at or s.doubtful>=h.inbound_at or h.pending or a.send_at>=h.inbound_at then 'send'
        when r.last_at>=h.inbound_at then 'audit'
        when s.latest<>h.inbound_at or s.incomplete>=h.inbound_at or a.newest>h.inbound_at
          or c.last_message_at is distinct from h.inbound_at or c.incoming is not true
          or p.tied then 'context'
        when h.inbound_at<=now()-interval '24 hours' then 'expired'
        when c.available is not true then 'channel'
        when c.done_at>=date_trunc('second',h.inbound_at) or a.flagged
          or exists(select from public.inbox_ai_agent_thread_controls x where x.thread_key=h.thread_key and x.paused)
          or exists(select from public.inbox_ai_agent_presence x where x.thread_key=h.thread_key and x.seen_at>=now()-$6*interval '1 millisecond')
          or exists(select from public.inbox_thread_marks x where x.thread_key=h.thread_key and x.marked_at>=date_trunc('second',h.inbound_at))
          or exists(select from public.inbox_thread_stars x where x.thread_key=h.thread_key) then 'staff'
        when exists(select from recruitment.turns x where x.channel=h.channel and x.inbound_id=h.mid)
          or exists(select from recruitment.applicants x where x.business=h.business and x.channel=h.channel and x.contact=h.contact)
          then 'job'
        when h.order_guard or h.reason in ('other','agent_has_it','complaint_or_after_sales','open_order_change','attachment_unread',
          'orders_off','order_create_failed','order_amend_failed','paused_by_agent','window_closed','send_unavailable')
          then 'hold'
        else 'waiting'
      end as code
    from held h left join proof p using(id) left join signals s using(thread_key)
      left join heads c using(thread_key) left join actions a using(thread_key) left join audits r using(thread_key)
  )
  -- Only a verified current turn with matching original text and no stronger
  -- protection needs wording analysis in this server-only function.
  select id::text,thread,reason,issue,channel,business,at,code,
    case when code='waiting' then customer_text end as wording
  from assessed order by at desc,assessed.id desc`

// Degraded mode retains every ledger row if a channel read fails. Never
// infer that the absence of channel evidence permits a reply.
export async function ledgerOnly(db: Client, windowEnd?: Date): Promise<SalesCase[]> {
  const {rows} = await db.query<Pick<Result,'id'|'thread'|'reason'|'channel'|'business'|'at'>>(`
    with bounds as (select least(now(), coalesce($1::timestamptz, now())) as until)
    select a.id::text,encode(sha256(convert_to($2 || a.thread_key,'UTF8')),'hex') as thread,
      case when a.reason=any($3::text[]) then a.reason else 'other' end as reason,
      a.channel,case when a.business=any($4::text[]) then a.business else 'other' end as business,a.created_at as at
    from public.inbox_ai_agent_actions a cross join bounds
    where a.created_at between until-interval '24 hours' and until
      and a.channel in ('messenger','whatsapp') and a.decision='held'
      and (a.reason='agent_has_it' and starts_with(a.reason_detail,'Recruitment enquiry.')) is not true
    order by a.created_at desc,a.id desc`, [windowEnd ?? null, salt, HOLD_REASONS, scopes.map(s=>s.business)])
  return rows.map(row=>({...row,at:row.at.toISOString(),state:'unverified',
    detail:'Channel check unavailable. Check the original conversation before acting.'}))
}

export async function salesCases(db: Client, windowEnd?: Date): Promise<SalesCase[]> {
  const { rows } = await db.query<Result>(sql, [windowEnd ?? null, JSON.stringify(scopes), HOLD_REASONS,
    JSON.stringify(issues), salt, PRESENCE_WINDOW_MS])
  return rows.map(({ code, issue, at, id, thread, reason, channel, business, wording }) => {
    const entry = { id, thread, reason, channel, business, ...(issue ? { issue } : {}), at: at.toISOString() }
    const signal = code === 'waiting' && wording ? wordingSignal(wording) : undefined
    if (signal) return { ...entry, state: 'protected', signal, detail: protection[signal] }
    const [state, detail] = findings[code]
    return { ...entry, state, detail }
  })
}
