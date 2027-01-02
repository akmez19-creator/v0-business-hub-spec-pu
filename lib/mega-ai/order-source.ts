import 'server-only'
import type { Client } from 'pg'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import { roundCall } from '@/lib/confirmation-calls'
import { hasRoundIssue } from '@/lib/stock/live-opening-rows'
import type { ScanOrder, ScanMessage } from './order-contract'

const scopes = AI_AGENT_BUSINESSES.flatMap(({ code, pageId, phoneNumberId }) => [
  { business: code, channel: 'messenger', owner: pageId },
  { business: code, channel: 'whatsapp', owner: phoneNumberId },
])
const orderLimit = 2500
const eventLimit = 100

// One database snapshot. Never look up a person by their name or phone.
// Paid additions remain separate rows. A gift on the original sale is
// neither a second application of its offer nor a separate customer order.
// Read one extra line/event to report truncated coverage rather than
// interpreting missing evidence as an all-clear.
const sql = String.raw`
  with scope as (
    select * from jsonb_to_recordset($2::jsonb) as s(business text,channel text,owner text)
  ), batch as materialized (
    select d.id,d.order_code,d.active_date,d.created_at,d.medium,d.created_by,d.reply_token,d.sales_type,
      d.status,d.qty,d.products,d.list_product,d.parent_delivery_id,d.delivery_date,d.rescheduled_to,
      d.reschedule_at,d.reschedule_stock_mode,d.stock_out,d.stock_out_at,d.replacement_from_van,
      case when d.active_date=($1::timestamptz at time zone 'Indian/Mauritius')::date then 0
        when d.active_date>($1::timestamptz at time zone 'Indian/Mauritius')::date then 1 else 2 end as priority
    from public.deliveries d
    where d.status in ('pending','assigned','picked_up') and d.cancelled_at is null
      and coalesce(d.sales_type,'sale') not in ('refund','free_item') and d.created_at<=$1
    order by priority,d.active_date,d.created_at desc,d.id
    limit $3+1
  ), selected as materialized (
    select *,count(*) over ()>$3 as overflow,
      parent_delivery_id is not null or count(*) over (partition by coalesce(parent_delivery_id,id))>1 as family
    from batch order by priority,active_date,created_at desc,id limit $3
  ), evidence as (
    -- An amendment points to a delivery too, but lacks the original plan.
    select d.id,d.medium,a.thread_key,a.channel,a.business
    from selected d join public.inbox_ai_agent_actions a on a.delivery_id=d.id::text
    where nullif(btrim(a."order"->>'region'),'') is not null and a.created_at<=$1
    union all
    -- Match the unique proforma token inside the database. The author,
    -- ten-minute booking window and exact site must agree.
    select d.id,d.medium,a.thread_key,a.channel,coalesce(a.business,d.medium)
    from selected d join public.inbox_reply_audits a
      on a.user_id=d.created_by and a.created_at between d.created_at and d.created_at+interval '10 minutes'
    where a.created_at<=$1 and d.reply_token is not null and a.sent_text like '%/reply/%'
      and a.sent_text not like '%/reply/%/reply/%' and a.sent_text not like '%Total for both products is Rs %'
      and substring(a.sent_text from '(?:^|\s)https://(?:(?:www\.)?(?:madebymoris\.co|akmez\.tech)|madebymoris\.vercel\.app)/reply/([a-zA-Z0-9_-]{8,100})(?=$|\s|[.,!?](?:\s|$))')=d.reply_token
    union all
    -- The two-product Quick Order receipt names the original sale first.
    -- Both exact links must belong to one insert. Keep both lines marked
    -- multi and subject to the same scope and conflicting-thread checks.
    select item.id,p.medium,a.thread_key,a.channel,a.business
    from selected p join selected c on c.parent_delivery_id=p.id and p.parent_delivery_id is null
      and c.created_by=p.created_by and c.created_at=p.created_at and c.medium=p.medium
      and c.delivery_date=p.delivery_date and c.active_date=p.active_date
      and p.sales_type='sale' and c.sales_type='sale' and c.products<>p.products and c.reply_token<>p.reply_token
    join public.inbox_reply_audits a on a.user_id=p.created_by and a.business=p.medium
      and a.created_at between p.created_at and p.created_at+interval '10 minutes'
    cross join lateral (values (p.id),(c.id)) item(id)
    where a.created_at<=$1 and a.sent_text like '%Total for both products is Rs %'
      and a.sent_text not like '%/reply/%/reply/%/reply/%'
      and a.sent_text !~* 'https?://.*https?://.*https?://'
      and array(select part[1] from regexp_matches(a.sent_text,
        '(?:^|\s)https://www\.madebymoris\.co/reply/([a-zA-Z0-9_-]{8,100})(?=$|\s)','g') part)
        =array[p.reply_token,c.reply_token]
  ), links as (
    select e.id,case when count(distinct e.thread_key)=1 and bool_and((
      s.owner is not null and e.medium=s.business and e.thread_key=e.channel||':'||s.owner||':'||split_part(e.thread_key,':',3)
      and split_part(e.thread_key,':',3) ~ '^[0-9]{5,30}$'
      and (e.channel<>'whatsapp' or length(split_part(e.thread_key,':',3))<=20)
    ) is true) then min(e.thread_key) end as thread
    from evidence e left join scope s using (channel,business) group by e.id
  ), targets as materialized (
    select d.*,case when l.id is null then 'unlinked' when l.thread is null then 'ambiguous' else 'linked' end as link,
      d.family or (l.thread is not null and count(*) over (partition by l.thread)>1) as multi,
      split_part(l.thread,':',1) as channel,split_part(l.thread,':',2) as owner,split_part(l.thread,':',3) as contact
    from selected d left join links l using (id)
  )
  select d.id,d.order_code,d.active_date::text as day,d.created_at,d.qty,d.products,d.list_product,
    d.status,d.delivery_date::text,d.rescheduled_to::text,d.reschedule_at,d.reschedule_stock_mode,
    d.stock_out,d.stock_out_at,d.replacement_from_van,d.overflow,d.link,d.multi,
    c.outcome,c.called_at,c.result_reason,
    array_to_json(array(
      select row_to_json(log) from (
        select field,created_at as at from public.delivery_change_log
        where delivery_id=d.id and created_at>d.created_at and created_at<=$1
        order by created_at desc,id desc limit $4+1
      ) log
    )) as edits,
    array_to_json(array(
      select json_build_object('id',mid,'at',stamp,'direction',direction,'target',target,
        'text',case when valid and octet_length(body)<=2048 and mid !~ '^local[:-]' then
          regexp_replace(body,'/reply/[a-zA-Z0-9_-]+','/reply/[private]','g') end)
      from (
        (select m.mid,m.created_at as stamp,m.direction,m.body,m.raw#>>'{message_edit,mid}' as target,
          coalesce(m.attachments,'null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)
          and (m.raw ?| array['imported','reaction','postback','message_edit','message_reaction']) is not true
          and (m.raw->'message' ?| array['is_deleted','is_edited','edit','attachments','is_forwarded']) is not true
          and (m.raw#>>'{message,mid}' is null or m.raw#>>'{message,mid}'=m.mid)
          and (m.raw#>>'{sender,id}' is null or m.raw#>>'{sender,id}'=case when m.direction='in' then d.contact else d.owner end)
          and (m.raw#>>'{recipient,id}' is null or m.raw#>>'{recipient,id}'=case when m.direction='in' then d.owner else d.contact end)
          and (m.raw#>>'{message,text}' is null or m.raw#>>'{message,text}'=m.body) as valid
        from public.messenger_messages m where d.channel='messenger' and m.page_id=d.owner and m.psid=d.contact
          and m.created_at>d.created_at and m.created_at<=$1
        order by m.created_at desc,m.mid desc limit $4+1)
        union all
        (select w.id,w.created_at,w.direction,
          case when w.type='location' then 'Location shared' else w.body end,
          coalesce(w.raw#>>'{edit,original_message_id}',w.raw#>>'{revoke,original_message_id}',w.raw#>>'{revoke,message_id}'),
          (w.type='text' or (w.type='location' and w.direction='in' and w.body like 'Location shared:%'
            and w.raw->>'type'='location' and w.raw->>'from'=w.wa_id and w.raw->>'id'=w.id))
          and w.media_id is null and w.error is null and
          (w.direction='in' or w.status in ('sent','delivered','read'))
          and (w.raw ?| array['imported','edit','revoke','is_edited','errors','forwarded','reaction']) is not true
          and coalesce(w.raw#>>'{_inbox,receiptOnly}','false')='false'
          and coalesce(w.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
          and w.raw#>'{_inbox,receipts,failed}' is null
          and (w.raw->>'id' is null or w.raw->>'id'=w.id)
          and (w.direction<>'in' or w.raw->>'from' is null or w.raw->>'from'=d.contact)
          and (w.direction<>'out' or w.raw->>'to' is null or w.raw->>'to'=d.contact)
          and (w.raw#>>'{text,body}' is null or w.raw#>>'{text,body}'=w.body)
        from public.whatsapp_messages w where d.channel='whatsapp' and w.phone_number_id=d.owner and w.wa_id=d.contact
          and w.created_at>d.created_at and w.created_at<=$1
        order by w.created_at desc,w.id desc limit $4+1)
      ) history order by stamp desc,mid desc limit $4+1
    )) as messages
  from targets d left join public.order_confirmation_calls c on c.delivery_id=d.id and c.called_at<=$1
  order by d.priority,d.active_date,d.created_at desc,d.id
`

type Native = { id: string; at: string; direction: string; text: string | null; target: string | null }
type Row = {
  id: string; order_code: string | null; day: string | null; created_at: Date; qty: number | null
  products: string | null; list_product: string | null; status: string; delivery_date: string | null
  rescheduled_to: string | null; reschedule_at: Date | null; reschedule_stock_mode: string | null
  stock_out: boolean | null; stock_out_at: Date | null; replacement_from_van: boolean | null
  outcome: string | null; called_at: Date | null; result_reason: string | null
  link: ScanOrder['link']; multi: boolean; overflow: boolean; messages: Native[]; edits: ScanOrder['edits']
}

function scanOrder(row: Row): ScanOrder {
  const round = {
    ...row, reschedule_at: row.reschedule_at?.toISOString() ?? null, stock_out_at: row.stock_out_at?.toISOString() ?? null,
    order_confirmation_calls: row.outcome && row.called_at ? {
      outcome: row.outcome, called_at: row.called_at.toISOString(), result_reason: row.result_reason,
    } : null,
  }
  const call = roundCall(round)
  const changed = new Set(row.messages.map(m => m.target).filter(Boolean))
  const messages: ScanMessage[] = []
  let incomplete = row.messages.length > eventLimit || row.edits.length > eventLimit
  for (const m of row.messages.slice(0, eventLimit).reverse()) {
    if (!m.text?.trim() || m.target || changed.has(m.id) || (m.direction !== 'in' && m.direction !== 'out')) {
      incomplete = true
      continue
    }
    const at = new Date(m.at).toISOString()
    if (at === messages.at(-1)?.at) incomplete = true
    messages.push({ at, direction: m.direction, text: m.text })
  }
  return {
    id: row.id, code: row.order_code, day: row.day, createdAt: row.created_at.toISOString(),
    qty: row.qty, label: row.list_product, product: row.products, multi: row.multi,
    confirmedAt: call?.outcome === 'confirmed' ? call.called_at : null,
    cancelledCall: call?.outcome === 'cancelled',
    issued: row.status === 'picked_up' || row.replacement_from_van === true || row.reschedule_stock_mode === 'from_van' ||
      (row.day ? hasRoundIssue(round, row.day) : row.stock_out === true),
    link: row.link, incomplete, messages,
    edits: row.edits.slice(0, eventLimit).reverse().map(e => ({ field: e.field, at: new Date(e.at).toISOString() })),
  }
}

export async function readOpenOrders(db: Client, now: Date): Promise<{ orders: ScanOrder[]; overflow: boolean }> {
  const { rows } = await db.query<Row>(sql, [now.toISOString(), JSON.stringify(scopes), orderLimit, eventLimit])
  return { orders: rows.map(scanOrder), overflow: rows[0]?.overflow ?? false }
}
