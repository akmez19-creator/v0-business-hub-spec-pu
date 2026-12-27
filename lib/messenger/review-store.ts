import 'server-only'
import { withRecruitmentOwnership } from '@/lib/recruitment/lead-ownership'
import { connectInboxDatabase } from './pg'
import { APPROVED_PAGES } from './recovery/history-core.mjs'
import type { MessengerReviewCandidate } from './review'

const notices = ['lead information detected and captured', 'your ai agent transferred this chat to you']

// Only Graph history records with the exact system wording qualify. A customer
// quoting a notice, an actual app send, a photo and an echo are still messages.
// Use the indexed conversation summary to narrow the scan, then check every
// candidate against the messages in the same snapshot. A real outbound wins a
// timestamp tie, even with a newer system notice on top.
const sql = `
  select c.page_id as "pageId", coalesce(c.page_name, c.page_id) as "pageName", c.psid,
    c.conversation_id as "conversationId", c.customer_name as "customerName",
    c.last_message_at as "lastAt", incoming.created_at as "incomingAt",
    incoming.mid as "snapshotMid", latest.body as "ownershipBody",
    left(reply.body, 500) as "latestOutbound", c.message_count as "messageCount",
    c.unread_count as "unreadCount", c.product, c.ad_name as "adName", messages.pending,
    case when latest.direction = 'out' then
      case when lower(rtrim(btrim(latest.body), '.')) = ($2::text[])[1] then 'capture' else 'handover' end
    end as notice, a.decision, a.reason, left(a.assist->>'intent', 80) as intent
  from public.messenger_conversations c
  left join public.inbox_thread_marks mark on mark.thread_key = 'messenger:' || c.page_id || ':' || c.psid
  join lateral (
    select m.direction, m.body, m.created_at from public.messenger_messages m
    where m.page_id = c.page_id and m.psid = c.psid
    order by m.created_at desc, m.mid desc limit 1
  ) latest on latest.created_at = c.last_message_at
  join lateral (
    select m.mid, m.created_at from public.messenger_messages m
    where m.page_id = c.page_id and m.psid = c.psid and m.direction = 'in'
      and m.created_at >= now() - $3::int * interval '24 hours'
    order by m.created_at desc, m.mid desc limit 1
  ) incoming on true
  left join lateral (
    select m.created_at, m.body from public.messenger_messages m
    where m.page_id = c.page_id and m.psid = c.psid and m.direction = 'out'
      and not coalesce((
        lower(rtrim(btrim(m.body), '.')) = any($2::text[])
        and not m.is_echo and m.app_id is null and m.raw #>> '{_akmez_history,source}' = 'meta_graph'
        and coalesce(m.raw #>> '{_akmez_history,liveWebhookSeen}', 'false') <> 'true'
        and coalesce(m.attachments, 'null'::jsonb) in ('null'::jsonb, '[]'::jsonb, '{"data":[]}'::jsonb)
      ), false)
    order by m.created_at desc, m.mid desc limit 1
  ) reply on true
  cross join lateral (
    select array_agg(b.body order by b.created_at, b.mid) as pending from (
      select m.created_at, m.mid, coalesce(nullif(left(btrim(m.body), 500), ''), '[Attachment]') as body
      from public.messenger_messages m
      where m.page_id = c.page_id and m.psid = c.psid and m.direction = 'in'
        and m.created_at >= incoming.created_at - interval '24 hours'
        and m.created_at > greatest(reply.created_at, mark.marked_at, c.done_at, '-infinity'::timestamptz)
      order by m.created_at desc, m.mid desc limit 12
    ) b
  ) messages
  left join public.inbox_ai_agent_actions a on a.channel = 'messenger'
    and a.thread_key = 'messenger:' || c.page_id || ':' || c.psid and a.inbound_message_id = incoming.mid
  where c.page_id = any($1::text[]) and c.last_message_at between now() - $3::int * interval '24 hours' and now()
    and (c.last_from_customer or lower(rtrim(btrim(c.last_snippet), '.')) = any($2::text[]))
    and (reply.created_at is null or reply.created_at < incoming.created_at)
    and (c.done_at is null or date_trunc('second', c.done_at) < date_trunc('second', incoming.created_at))
    and (mark.marked_at is null or date_trunc('second', mark.marked_at) < date_trunc('second', incoming.created_at))
    and messages.pending is not null
  order by incoming.created_at desc, c.page_id, c.psid
`

type Row = Omit<MessengerReviewCandidate, 'lastAt' | 'incomingAt'> & {
  lastAt: Date; incomingAt: Date; snapshotMid: string; ownershipBody: string | null
}

/** Review only. Never mark read, force a sync, send, or enqueue a retry here. */
export async function loadMessengerReview(days: 1 | 30 = 30): Promise<MessengerReviewCandidate[]> {
  const client = await connectInboxDatabase()
  try {
    const { rows } = await client.query<Row>(sql, [APPROVED_PAGES, notices, days === 1 ? 1 : 30])
    // Use the same current-message check as the conversation list. A topic
    // suggestion or a job ad alone cannot remove a row from customer review.
    const ownership = await withRecruitmentOwnership('messenger', rows.map(row => ({
      // Preview text is capped at 500 characters. Match the original in
      // memory and never expose its body or provider ID in the review feed.
      pageId: row.pageId, customer: row.notice ? null : { id: row.psid }, updatedTime: row.lastAt.toISOString(),
      snapshotMid: row.snapshotMid, snippet: row.ownershipBody?.trim() ?? '', lastFromCustomer: true,
    })), client)
    // An applicant can be the last sender after acknowledging a verified
    // reply. Keep every unverified or still-unanswered exchange in review.
    return rows.flatMap(({ ownershipBody: _body, snapshotMid: _mid, ...row }, index) => {
      const current = ownership[index]
      if (current?.recruitment && current.recruitmentAnswered) return []
      return [{
        ...row,
        ...(current?.recruitment ? { recruitment: true } : {}),
        ...(current?.recruitmentCustomerReview ? { recruitmentCustomerReview: true } : {}),
        lastAt: row.lastAt.toISOString(),
        incomingAt: row.incomingAt.toISOString(),
      }]
    })
  } finally {
    await client.end().catch(() => {})
  }
}
