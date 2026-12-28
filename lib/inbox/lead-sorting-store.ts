import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import { z } from 'zod'
import { connectInboxDatabase } from '@/lib/messenger/pg'

// A display preference for one message. No inbox outcome, applicant,
// activity or sender table is written here.
const prefix = 'lead-sort:v1:'
const storageKey = (key: string) => prefix + createHash('sha256').update(key).digest('hex')
const channel = z.enum(['messenger', 'whatsapp', 'comment'])
const target = z.enum(['customer', 'recruitment'])
const latestId = z.string().max(512).regex(/^(?!local[:-])[^\s\u0000-\u001f\u007f]+$/i)
const version = z.string().uuid()
const thread = z.string().max(200).regex(/^(?:messenger:\d{5,30}:\d{5,30}|whatsapp:\d{5,30}:\d{5,20}|comment:[\w-]+)$/)
export const sortChange = z.object({
  key: thread, at: z.string().max(40).datetime({ offset: true }), latestId,
  target: target.nullable(), version: version.nullable(),
}).strict().refine(change =>
  (!change.key.startsWith('comment:') || change.key === 'comment:' + change.latestId) &&
  (change.target !== null || change.version !== null))

const saved = z.object({
  channel, latestId, target, version, source: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()
type Choice = z.infer<typeof saved>
type Native = { key: string, at: Date, source: string }
type Sort = { target: Choice['target'], at: string, version: string }
export class SortConflict extends Error {}

function decode(raw: string | null): Choice | null {
  if (!raw || raw.length > 2048) return null
  try { return saved.parse(JSON.parse(raw)) } catch { return null }
}

// One indexed lookup per native ID. Rebuild the customer and business
// identity on the server. A stale summary, timestamp tie or later message
// (even one not yet reflected in the summary) invalidates the assignment.
// Keep message text, author and addresses out of the saved cursor.
const currentTurns = `
  with requested as (
    select * from jsonb_to_recordset($1::jsonb) as r(channel text, mid text)
  ), turns as (
    select r.channel,r.mid,'messenger:'||m.page_id||':'||m.psid as key,m.created_at as at,
      jsonb_build_array(m.body,m.attachments,m.raw#>'{message,edit}') as content
    from requested r join public.messenger_messages m on r.channel='messenger' and m.mid=r.mid
    join public.messenger_conversations c using(page_id,psid)
    where m.direction='in' and not m.is_echo and c.last_from_customer and c.last_message_at=m.created_at
      and (c.done_at is null or c.done_at < date_trunc('second',m.created_at))
      and m.raw#>'{message,is_deleted}' is null
      and not exists(select from public.messenger_messages newer
        where newer.page_id=m.page_id and newer.psid=m.psid and newer.mid<>m.mid
          and newer.created_at>=date_trunc('milliseconds',m.created_at))
    union all
    select r.channel,r.mid,'whatsapp:'||m.phone_number_id||':'||m.wa_id,m.created_at,
      jsonb_build_array(m.body,m.type,m.media_id,m.raw->'edit',m.raw->'reaction')
    from requested r join public.whatsapp_messages m on r.channel='whatsapp' and m.id=r.mid
    join public.whatsapp_conversations c using(phone_number_id,wa_id)
    join public.whatsapp_inbox_numbers n using(phone_number_id)
    where n.can_read and m.direction='in' and m.type not in ('external','revoke')
      and c.last_message_at=m.created_at and c.last_inbound_at=m.created_at
      and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
      and coalesce(m.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
      and not exists(select from public.whatsapp_messages newer
        where newer.phone_number_id=m.phone_number_id and newer.wa_id=m.wa_id and newer.id<>m.id
          and newer.created_at>=date_trunc('milliseconds',m.created_at))
    union all
    select r.channel,r.mid,'comment:'||c.comment_id,c.created_time,
      jsonb_build_array(c.page_id,c.post_id,c.author_id,c.message)
    from requested r join public.page_comments c on r.channel='comment' and c.comment_id=r.mid
    where c.parent_id is null and not c.from_page and not c.is_hidden and not c.is_deleted
      and c.replied_at is null and c.author_id is distinct from c.page_id
      and not exists(select from public.page_comments reply
        where reply.parent_id=c.comment_id and reply.from_page and not reply.is_deleted)
  )
  select t.key,t.at,encode(sha256(convert_to(jsonb_build_array(t.key,t.mid,extract(epoch from t.at),t.content)::text,'UTF8')),'hex') as source
  from turns t
  where t.at>now()-interval '24 hours' and t.at<=now()
    and not exists(select from public.inbox_thread_marks m where m.thread_key=t.key and m.marked_at>=date_trunc('second',t.at))
    and not exists(select from public.inbox_reply_audits a where a.thread_key=t.key and a.created_at>=t.at)
    and not exists(select from public.inbox_ai_agent_actions a where a.thread_key=t.key and a.inbound_message_id=t.mid
      and a.decision='sent')
    and not exists(select from recruitment.turns x where x.channel=t.channel and x.inbound_id=t.mid
      and (x.resolved or x.status in ('sent','sending','unknown') or x.sent_at is not null or x.outbound_id is not null))`

async function current(db: Client, items: Pick<Choice,'channel'|'latestId'>[]) {
  if (!items.length) return []
  const ids = items.map(({ channel, latestId }) => ({ channel, mid: latestId }))
  return (await db.query<Native>(currentTurns, [JSON.stringify(ids)])).rows
}

async function transaction<T>(write: boolean, run: (db: Client) => Promise<T>) {
  const db = await connectInboxDatabase()
  try {
    await db.query(write ? 'begin' : 'begin isolation level repeatable read read only')
    await db.query("set local statement_timeout='6s'")
    await db.query("set local lock_timeout='2s'")
    const result = await run(db)
    await db.query('commit')
    return result
  } catch (error) {
    await db.query('rollback').catch(() => {})
    throw error
  } finally { await db.end().catch(() => {}) }
}

export function loadTeamSorts() {
  return transaction(false, async db => {
    const rows = await db.query<{key: string, cursor: string}>(`
      select key,cursor from public.inbox_sync_state where key like $1
        and updated_at>now()-interval '24 hours' and octet_length(cursor)<=2048`, [prefix + '%'])
    const choices = new Map<string, Choice>()
    for (const row of rows.rows) {
      const choice = decode(row.cursor)
      if (choice) choices.set(row.key, choice)
    }
    const sorts: Record<string, Sort> = {}
    for (const row of await current(db, [...choices.values()])) {
      const choice = choices.get(storageKey(row.key))
      if (choice?.source === row.source && thread.safeParse(row.key).success) {
        sorts[row.key] = { target: choice.target, at: row.at.toISOString(), version: choice.version }
      }
    }
    return sorts
  })
}

export function saveTeamSort(change: z.infer<typeof sortChange>) {
  return transaction(true, async db => {
    const key = storageKey(change.key)
    // Serialize even the first two saves, when there is no row to lock.
    // Only this preference uses the lock. Neither sender consumes it.
    await db.query('select pg_advisory_xact_lock(824103,hashtext($1))', [key])
    const prior = await db.query<{cursor: string}>('select cursor from public.inbox_sync_state where key=$1', [key])
    const old = decode(prior.rows[0]?.cursor)
    const input = { channel: channel.parse(change.key.split(':')[0]), latestId: change.latestId }
    if (change.version && old?.version !== change.version) throw new SortConflict()
    const at = new Date(change.at).toISOString()
    // Check the native turn in the same statement as the write. An existing
    // version must match that source. A new assignment must not overwrite
    // a current version, but may replace the previous message's preference.
    const verified = `
      select source from (${currentTurns}) t
      where t.key=$2 and date_trunc('milliseconds',t.at)=$3::timestamptz
        and (t.source is not distinct from $4::text)=$5::boolean`
    const params = [JSON.stringify([{channel: input.channel, mid: input.latestId}]), change.key,
      at, old?.source ?? null, change.version !== null, key]
    let sort: Sort | null = null
    if (change.target) {
      sort = { at, target: change.target, version: randomUUID() }
      const cursor = { ...input, target: sort.target, version: sort.version }
      const result = await db.query(`
        insert into public.inbox_sync_state(key,cursor,updated_at)
        select $6, ($7::jsonb || jsonb_build_object('source',source))::text,clock_timestamp()
        from (${verified}) candidate
        on conflict(key) do update set cursor=excluded.cursor,updated_at=excluded.updated_at returning key`,
        [...params, JSON.stringify(cursor)])
      if (result.rows.length !== 1) throw new SortConflict()
    } else {
      const result = await db.query(`delete from public.inbox_sync_state where key=$6
        and exists(${verified}) returning key`, params)
      if (result.rows.length !== 1) throw new SortConflict()
    }
    // The turn is always older than its sort. No still-current preference
    // can expire here. Leave every other inbox checkpoint untouched.
    await db.query(`delete from public.inbox_sync_state where key in (
      select key from public.inbox_sync_state where key like $1 and updated_at<=now()-interval '24 hours'
      limit 64 for update skip locked)`, [prefix + '%'])
    return sort
  })
}
