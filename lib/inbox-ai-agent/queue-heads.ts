import 'server-only'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import type { Candidate } from './candidates'

export type QueueHead = { id: string; incoming: boolean; decided: boolean }

// Read only routing metadata. Match the two transcript readers' native
// timestamp and ID ordering, including messages that arrived in one second.
// Never filter to inbound in SQL: a newer staff reply must win.
const HEADS = `
  with targets as (
    select * from jsonb_to_recordset($1::jsonb)
      as t(thread_key text, channel text, owner_id text, contact text)
  ), latest as (
    select t.thread_key, m.mid as id, m.direction
      from targets t cross join lateral (
        select mid, direction from public.messenger_messages
        where page_id=t.owner_id and psid=t.contact
        order by created_at desc, mid desc limit 1
      ) m where t.channel='messenger'
    union all
    select t.thread_key, m.id, m.direction
      from targets t cross join lateral (
        select id, direction from public.whatsapp_messages
        where phone_number_id=t.owner_id and wa_id=t.contact
        order by created_at desc, id desc limit 1
      ) m where t.channel='whatsapp'
  )
  select latest.*, exists (
    select 1 from public.inbox_ai_agent_actions a
    where a.thread_key=latest.thread_key and a.inbound_message_id=latest.id
  ) as decided from latest`

export async function readQueueHeads(candidates: Candidate[]): Promise<Map<string, QueueHead>> {
  const targets = candidates.flatMap(({ key, thread, business }) => {
    const { channel, recipientId: contact } = thread
    if (channel === 'comment' || !contact) return []
    const owner = channel === 'messenger' ? thread.pageId : thread.phoneNumberId
    const expected = channel === 'messenger' ? business.pageId : business.phoneNumberId
    if (!owner || owner !== expected || key !== [channel, owner, contact].join(':')) return []
    return [{ thread_key: key, channel, owner_id: owner, contact }]
  })
  const heads = new Map<string, QueueHead>()
  if (!targets.length) return heads
  const db = await connectInboxDatabase()
  try {
    const { rows } = await db.query<{ thread_key: string; id: string; direction: string; decided: boolean }>(
      HEADS, [JSON.stringify(targets)])
    for (const row of rows) {
      if (row.id && (row.direction === 'in' || row.direction === 'out')) {
        heads.set(row.thread_key, { id: row.id, incoming: row.direction === 'in', decided: row.decided })
      }
    }
    return heads
  } finally {
    await db.end().catch(() => {})
  }
}
