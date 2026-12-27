import 'server-only'
import type { Client } from 'pg'
import { isAfterSalesMessage } from '@/lib/inbox/after-sales'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { hasCancellationClaim, isCancellationRequest } from '@/lib/inbox/cancellation-review'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { classifyRecruitment } from './routing'
import { verifiedAdTextSql } from './ad-text'
import { isStaffForm } from './staff-form'

type Channel = 'messenger' | 'whatsapp'
type Summary = { lastFromCustomer?: boolean } & (
  { pageId: string; customer: { id: string } | null; updatedTime: string; snippet: string } |
  { phoneNumberId: string; waId: string; lastMessageAt: string | null; lastSnippet: string | null }
)
type Event = {
  idx: number; id: string; direction: 'in' | 'out'; body: string | null; created_at: Date
  plain: boolean; other_ad: boolean; claimed: boolean | null; outbound_id: string | null; sent_reply: string | null
}

const businesses = Object.values(AUTOPILOT_BUSINESSES)
const depth = 20

// Only examine applicants already in the authorized list. One bounded, indexed
// history read per matching applicant in a single query, never one call per lead.
// The message sources follow the same rules as the channel summary writers.
function ownershipQuery(channel: Channel) {
  const messages = channel === 'whatsapp' ? `
    select id, direction, body, created_at, ad_id,
      (m.type = 'text' or (${verifiedAdTextSql})) as plain
    from public.whatsapp_messages m where phone_number_id = p.owner_id and wa_id = p.contact
      and type <> 'external' and not (direction = 'out' and coalesce(status,'') = 'failed')
    order by created_at desc, (direction = 'in') desc, id desc` : `
    select mid as id, direction, body, created_at,
      coalesce(raw#>>'{referral,ad_id}',raw#>>'{message,referral,ad_id}') as ad_id,
      (attachments is null or attachments in ('null'::jsonb, '[]'::jsonb)) as plain
    from public.messenger_messages where page_id = p.owner_id and psid = p.contact
    order by created_at desc, mid desc`
  return `
    select p.idx, m.id, m.direction, m.body, m.created_at, m.plain,
      (m.ad_id is not null and not coalesce(c.settings->'adIds' ? m.ad_id, false)) as other_ad,
      (not t.restricted and t.body = m.body and t.received = date_trunc('milliseconds',m.created_at)) as claimed,
      t.outbound_id, case when t.status = 'sent' then t.reply end as sent_reply
    from jsonb_to_recordset($1::jsonb) p(idx int, business text, owner_id text, contact text)
    join recruitment.applicants a on a.channel = $2 and a.business = p.business and a.contact = p.contact
    left join recruitment.control c on c.singleton
    cross join lateral (${messages} limit $3) m
    left join recruitment.turns t on t.channel = a.channel and t.applicant_id = a.id
      and m.direction = 'in' and t.inbound_id = m.id
    order by p.idx, m.created_at desc, (m.direction = 'in') desc, m.id desc`
}

function clearStaffReply(text: string) {
  return classifyRecruitment({ text, recentJob: false }) === 'job' &&
    /\b(?:interviews?|recruit\w*|recrut\w*|hiring|entretien|candidature)\b/i.test(text) &&
    !/\b(?:order|product|parcel|price|refund|commande|rs\.?\s*\d+)/i.test(text) &&
    !hasCancellationClaim(text) && !isAfterSalesMessage(text)
}

function owned(row: Summary, events: Event[]) {
  const [last] = events
  const whatsapp = 'waId' in row
  const at = whatsapp ? row.lastMessageAt : row.updatedTime
  const snippet = whatsapp ? row.lastSnippet : row.snippet
  if (!last?.plain || !last.body || !at || new Date(at).getTime() !== last.created_at.getTime() ||
      row.lastFromCustomer !== (last.direction === 'in') ||
      // WhatsApp cuts previews in UTF-16. A final half-emoji round-trips
      // through Postgres as a replacement character, including the staff form.
      snippet !== (whatsapp ? last.body.slice(0, 200).replace(/[\ud800-\udbff]$/, '\ufffd') : last.body.trim())) return false

  let firstInbound = 0
  if (last.direction === 'out') {
    // A member of staff sometimes sends the exact application form after the
    // bot's question. Never step over a generic reply or a product offer.
    const form = isStaffForm(last.body)
    const paired = form && events[1]?.direction === 'out'
    const reply = paired ? events[1] : last
    firstInbound = paired ? 2 : 1
    const incoming = events[firstInbound]
    if (!reply.plain || !reply.body || incoming?.direction !== 'in' ||
        (paired && last.created_at.getTime() <= reply.created_at.getTime()) ||
        reply.created_at.getTime() <= incoming.created_at.getTime()) return false
    if (incoming.outbound_id) {
      if (incoming.outbound_id !== reply.id || incoming.sent_reply !== reply.body) return false
    } else if (paired || (!form && !clearStaffReply(reply.body))) return false
  }

  // Don't let a job application conceal an earlier customer request, even
  // when the applicant sends multiple bubbles before anyone answers.
  for (let i = firstInbound; i < events.length; i++) {
    const m = events[i]
    if (m.direction === 'out') return m.created_at.getTime() < events[i - 1].created_at.getTime()
    if (!m.plain || !m.claimed || !m.body || isCancellationRequest(m.body) || isAfterSalesMessage(m.body) ||
        classifyRecruitment({ text: m.body, recentJob: !m.other_ad }) !== 'job') return false
  }
  return events.length < depth
}

/** A display hint for this snapshot only. Do not expose applications, remove
 * conversations, or assume a previous application owns the next message. */
export async function withRecruitmentOwnership<T extends Summary>(
  channel: Channel, rows: T[], reader?: Pick<Client, 'query'>,
): Promise<(T & { recruitment?: boolean })[]> {
  const targets = rows.flatMap((row, idx) => {
    const whatsapp = 'waId' in row
    if (whatsapp !== (channel === 'whatsapp')) return []
    const owner_id = whatsapp ? row.phoneNumberId : row.pageId
    const contact = whatsapp ? row.waId : row.customer?.id
    const business = businesses.find(b => (whatsapp ? b.phoneNumberId : b.pageId) === owner_id)
    return business && contact ? [{ idx, business: business.code, owner_id, contact }] : []
  })
  if (!targets.length) return rows
  const connection = reader ? null : await connectInboxDatabase().catch(() => null)
  const db = reader ?? connection
  if (!db) return rows
  try {
    const result = await db.query<Event>(ownershipQuery(channel), [JSON.stringify(targets), channel, depth])
    const byRow = new Map<number, Event[]>()
    for (const event of result.rows) {
      const history = byRow.get(event.idx) ?? []
      history.push(event)
      byRow.set(event.idx, history)
    }
    return rows.map((row, idx) => owned(row, byRow.get(idx) ?? []) ? { ...row, recruitment: true } : row)
  } catch {
    // The optional recruitment schema, query or summary can be unavailable.
    // A missing hint must never hide messages or prevent loading the inbox.
    return rows
  } finally {
    await connection?.end().catch(() => {})
  }
}
