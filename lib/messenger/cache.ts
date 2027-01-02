import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { MESSAGING_WINDOW_MS, type InboxConversation, type InboxMessage } from '@/lib/facebook/messages'
import { connectInboxDatabase } from './pg'
import { getAdClickHistory } from './ad-refs'
import { productFromAdName } from '@/lib/facebook/ad-product-name'
import type { ThreadAdClick } from '@/lib/inbox/unified'

/**
 * Cache-backed reads for the Messenger inbox.
 *
 * Returns exactly the same shapes the Graph-backed reader does, so the UI is
 * unchanged and the two can be swapped freely. The point is that a normal page
 * load - list AND transcript - costs zero Graph calls, which is what stops
 * routine browsing from exhausting Meta's app-wide hourly cap.
 */

/**
 * Threads have two possible identities. A thread seeded by the backfill knows
 * its Graph `t_<id>`; a thread that arrived by webhook only knows the psid,
 * because Meta never sends a conversation id. Synthesising `psid:<id>` for the
 * latter keeps one id space, and `resolveThread` maps either back to a row.
 */
export function threadId(conversationId: string | null, psid: string): string {
  return conversationId ?? `psid:${psid}`
}

type ConversationRow = {
  psid: string
  conversation_id: string | null
  page_id: string
  page_name: string | null
  customer_name: string | null
  last_message_at: string | null
  last_snippet: string | null
  last_from_customer: boolean
  last_outbound_text?: string | null
  message_count: number
  unread_count: number
  ad_id: string | null
  ad_name: string | null
  product: string | null
  product_id: string | null
  campaign_id: string | null
  campaign_name: string | null
  done_at?: string | null
}

function toConversation(row: ConversationRow): InboxConversation {
  const updatedTime = row.last_message_at ?? new Date(0).toISOString()
  return {
    id: threadId(row.conversation_id, row.psid),
    snippet: row.last_snippet ?? '',
    updatedTime,
    unreadCount: row.unread_count,
    messageCount: row.message_count,
    customer: { id: row.psid, name: row.customer_name ?? undefined },
    outsideWindow: Date.now() - new Date(updatedTime).getTime() > MESSAGING_WINDOW_MS,
    pageId: row.page_id,
    pageName: row.page_name ?? '',
    adId: row.ad_id,
    adName: row.ad_name,
    product: row.product,
    // Only an ad click proves the product; anything else would overstate it.
    productSource: row.ad_id ? 'ad-click' : null,
    productId: row.product_id,
    campaignId: row.campaign_id,
    campaignName: row.campaign_name,
    lastFromCustomer: row.last_from_customer,
    lastOutboundText: row.last_outbound_text ?? null,
    doneAt: row.done_at ?? null,
  }
}

const COLUMNS =
  'psid,conversation_id,page_id,page_name,customer_name,last_message_at,last_snippet,last_from_customer,last_outbound_text,message_count,unread_count,ad_id,ad_name,product,product_id,campaign_id,campaign_name,done_at'

/** How far back a customer-waiting thread stays in the list regardless of the recency cap. */
export const WAITING_WINDOW_DAYS = 7
const WAITING_LIMIT = 600

/**
 * Conversation rows for every starred Messenger thread.
 *
 * Returns [] on any failure: a star that cannot be resolved must not stop the
 * inbox from rendering. Keys are written as `messenger:<pageId>:<psid>`; the
 * psid itself never contains ':', so splitting on the first two separators is
 * safe. WhatsApp stars are ignored here - that channel loads its own threads.
 */
async function starredMessengerRows(
  db: ReturnType<typeof createAdminClient>,
  scoped: <T extends { eq: (column: string, value: string) => T }>(q: T) => T,
): Promise<ConversationRow[]> {
  try {
    const { data: stars } = await db.from('inbox_thread_stars').select('thread_key')
    const pairs = (stars ?? [])
      .map((s) => String(s.thread_key ?? '').split(':'))
      .filter((p) => p[0] === 'messenger' && p[1] && p[2])
      .map((p) => ({ pageId: p[1], psid: p[2] }))
    if (!pairs.length) return []

    // One request for all of them. PostgREST needs the commas inside and(...)
    // escaped by quoting each value, or a psid would be read as a new filter.
    const filter = pairs.map((p) => `and(page_id.eq."${p.pageId}",psid.eq."${p.psid}")`).join(',')
    const { data, error } = await scoped(db.from('messenger_conversations').select(COLUMNS).or(filter))
    if (error || !data) return []
    return data as unknown as ConversationRow[]
  } catch {
    return []
  }
}

export async function listCachedConversations(options: {
  pageId?: string
  limit?: number
}): Promise<InboxConversation[]> {
  const db = createAdminClient()
  const scoped = <T extends { eq: (column: string, value: string) => T }>(q: T) =>
    options.pageId && options.pageId !== 'all' ? q.eq('page_id', options.pageId) : q

  // Two reads instead of one. The recency cap alone hid every thread that fell
  // below the newest N: with both Pages selected that was anything older than
  // the same morning, and 184 threads where the customer had spoken last in the
  // past week were not in the list at all, so no queue filter could show them.
  const newest = scoped(
    db
      .from('messenger_conversations')
      .select(COLUMNS)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .limit(options.limit ?? 200),
  )
  const waitingSince = new Date(Date.now() - WAITING_WINDOW_DAYS * 86_400_000).toISOString()
  const waiting = scoped(
    db
      .from('messenger_conversations')
      .select(COLUMNS)
      .eq('last_from_customer', true)
      .is('done_at', null)
      .gt('last_message_at', waitingSince)
      .order('last_message_at', { ascending: false })
      .limit(WAITING_LIMIT),
  )

  // Third read: starred threads, at any age and outside every cap. A star is a
  // person escalating a problem, so the thread has to stay reachable until the
  // star is cleared - and because we reply to escalations, the thread usually
  // has US speaking last, which excludes it from the waiting read above. All
  // three stars on 23 Sep sat at rank 733/1122/1345, so the Starred filter
  // counted 5 and could only show the 2 WhatsApp ones.
  const starred = starredMessengerRows(db, scoped)

  const [newestResult, waitingResult, starredRows] = await Promise.all([newest, waiting, starred])
  if (newestResult.error) {
    throw new Error('Could not read cached Messenger conversations')
  }
  // The waiting and starred reads are wideners, never gates: if either fails the
  // newest list still renders.
  const rows = [
    ...(newestResult.data as unknown as ConversationRow[]),
    ...((waitingResult.error ? [] : waitingResult.data) as unknown as ConversationRow[]),
    ...starredRows,
  ]
  const byThread = new Map<string, ConversationRow>()
  for (const row of rows) byThread.set(`${row.page_id}:${row.psid}`, row)
  const ordered = [...byThread.values()]
    .sort((a, b) => (Date.parse(b.last_message_at ?? '') || 0) - (Date.parse(a.last_message_at ?? '') || 0))
  const history = await adClickHistory(ordered)
  return ordered.map((row) => {
    const clicks = history.get(row.psid) ?? []
    const latest = clicks[0]
    return {
      ...toConversation(row),
      adClickedAt: latest?.adId === row.ad_id ? latest.clickedAt : null,
      adHistory: clicks,
    }
  })
}

/**
 * Every ad each of these customers clicked, newest first, with the product it
 * sold - from the same ad->product cache the conversation rows use. Fails
 * soft: the thread list renders without history rather than not at all.
 */
async function adClickHistory(rows: ConversationRow[]): Promise<Map<string, ThreadAdClick[]>> {
  const psids = rows.filter((r) => r.ad_id).map((r) => r.psid)
  if (!psids.length) return new Map()
  try {
    const clicks = await getAdClickHistory('messenger', psids)
    const adIds = [...new Set([...clicks.values()].flat().map((c) => c.adId))]
    const products = new Map<string, { product: string | null; productId: string | null }>()
    for (const r of rows) if (r.ad_id && !products.has(r.ad_id)) products.set(r.ad_id, { product: r.product, productId: r.product_id })
    const missing = adIds.filter((id) => !products.has(id))
    if (missing.length) {
      const { data } = await createAdminClient().from('page_post_ads').select('ad_id,product,product_id').in('ad_id', missing)
      for (const row of data ?? []) if (!products.has(row.ad_id as string)) products.set(row.ad_id as string, { product: (row.product as string | null) ?? null, productId: (row.product_id as string | null) ?? null })
    }
    const out = new Map<string, ThreadAdClick[]>()
    for (const [psid, list] of clicks) {
      out.set(psid, list.map((c) => ({
        ...c,
        product: products.get(c.adId)?.product ?? productFromAdName(c.adName),
        productId: products.get(c.adId)?.productId ?? null,
      })))
    }
    return out
  } catch {
    return new Map()
  }
}

/** Per-page counts for the channel rail, computed from the cache. */
export async function cachedPageStats(): Promise<
  { id: string; name: string; unread: number; conversations: number }[]
> {
  // Aggregate in the database: returning six Page totals is cheaper and more
  // accurate than downloading a capped set of thousands of conversation rows.
  try {
    const client = await connectInboxDatabase()
    try {
      const { rows } = await client.query<{
        page_id: string; name: string; unread: string; conversations: string
      }>(`SELECT page_id, COALESCE(MAX(NULLIF(page_name, '')), page_id) AS name,
          COALESCE(SUM(unread_count), 0)::text AS unread, COUNT(*)::text AS conversations
          FROM messenger_conversations GROUP BY page_id ORDER BY page_id`)
      return rows.map((row) => ({
        id: row.page_id, name: row.name, unread: Number(row.unread), conversations: Number(row.conversations),
      }))
    } finally {
      await client.end().catch(() => {})
    }
  } catch {
    // Cached browsing can still work through Supabase if its direct Postgres
    // connection is temporarily unavailable. Page every row in a stable order.
  }
  const db = createAdminClient()
  const byPage = new Map<string, { id: string; name: string; unread: number; conversations: number }>()
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from('messenger_conversations')
      .select('page_id,page_name,unread_count').order('id').range(offset, offset + 999)
    if (error) throw new Error('Could not read Messenger page counts')
    for (const row of (data ?? []) as { page_id: string; page_name: string | null; unread_count: number }[]) {
      const entry = byPage.get(row.page_id) ?? {
        id: row.page_id, name: row.page_name || row.page_id, unread: 0, conversations: 0,
      }
      // Match the deterministic nonempty-name choice of the grouped query.
      if (row.page_name && (entry.name === row.page_id || row.page_name > entry.name)) entry.name = row.page_name
      entry.unread += row.unread_count ?? 0
      entry.conversations += 1
      byPage.set(row.page_id, entry)
    }
    if ((data?.length ?? 0) < 1000) break
  }
  return [...byPage.values()].sort((a,b) => a.id.localeCompare(b.id))
}

export async function findCachedCustomerConversations(
  target: { pageId: string; psid: string } | { name: string },
): Promise<InboxConversation[]> {
  if ('psid' in target) {
    const { data, error } = await createAdminClient().from('messenger_conversations').select(COLUMNS)
      .eq('page_id', target.pageId).eq('psid', target.psid).maybeSingle()
    if (error) throw new Error('Could not look up the linked Messenger conversation')
    return data ? [toConversation(data as ConversationRow)] : []
  }

  const db = await connectInboxDatabase()
  try {
    const { rows } = await db.query<ConversationRow>(
      `SELECT ${COLUMNS} FROM public.messenger_conversations
       WHERE lower(btrim(customer_name)) = lower($1)
       ORDER BY last_message_at DESC NULLS LAST, page_id, psid LIMIT 20`,
      [target.name],
    )
    return rows.map((row) => toConversation({
      ...row,
      last_message_at: row.last_message_at ? new Date(row.last_message_at).toISOString() : null,
      done_at: row.done_at ? new Date(row.done_at).toISOString() : null,
    }))
  } finally {
    await db.end().catch(() => {})
  }
}

/** Held Sales turns outside the list need the same click evidence as a
 * visible conversation. Keep every click scoped to this exact Page and PSID.
 * A different ad, an absent click or a truncated history cannot prove a quote. */
export async function findHeldMessengerConversation(pageId: string, psid: string) {
  const db = await connectInboxDatabase()
  try {
    type Click = { ad_id: string; ad_name: string | null; clicked_at: string }
    const { rows } = await db.query<ConversationRow & { clicks: Click[] }>(`
      select ${COLUMNS}, coalesce((
        select jsonb_agg(h order by h.clicked_at desc) from (
          select k.ad_id, k.ad_name, k.clicked_at from public.inbox_ad_clicks k
          where k.channel='messenger' and k.page_id=c.page_id and k.customer_id=c.psid
          order by k.clicked_at desc limit 65
        ) h
      ), '[]'::jsonb) as clicks
      from public.messenger_conversations c where c.page_id=$1 and c.psid=$2`, [pageId, psid])
    if (rows.length !== 1 || rows[0].clicks.length > 64) return null
    const row = rows[0]
    const adHistory: ThreadAdClick[] = row.clicks.map(click => ({
      adId: click.ad_id, adName: click.ad_name, clickedAt: click.clicked_at,
      product: click.ad_id === row.ad_id ? row.product : null,
      productId: click.ad_id === row.ad_id ? row.product_id : null,
    }))
    return {
      ...toConversation({
        ...row,
        last_message_at: row.last_message_at ? new Date(row.last_message_at).toISOString() : null,
        done_at: row.done_at ? new Date(row.done_at).toISOString() : null,
      }),
      adClickedAt: row.ad_id && adHistory[0]?.adId === row.ad_id ? adHistory[0].clickedAt : null,
      adHistory,
    }
  } finally { await db.end().catch(() => {}) }
}

/** Resolve either id form back to the (page_id, psid) the messages table uses. */
export async function resolveThread(
  id: string,
  pageId?: string,
): Promise<{ pageId: string; psid: string; conversationId: string | null } | null> {
  if (!id || id.length > 512 || /[,()]/.test(id)) return null
  const db = createAdminClient()
  let query = db
    .from('messenger_conversations')
    .select('page_id,psid,conversation_id')
  query = id.startsWith('psid:')
    ? query.eq('psid', id.slice('psid:'.length))
    : query.eq('conversation_id', id)
  if (pageId) query = query.eq('page_id', pageId)
  const { data, error } = await query.limit(2)
  if (error) throw new Error('Could not resolve Messenger conversation')
  // Ambiguous customer ids must never select the first business arbitrarily.
  if (!data || data.length !== 1) return null
  const row = data[0]
  return { pageId: row.page_id as string, psid: row.psid as string,
    conversationId: (row.conversation_id as string | null) ?? null }
}

/** Transcript for one thread, oldest first, straight from Postgres. */
export async function listCachedMessages(pageId: string, psid: string): Promise<InboxMessage[]> {
  const db = createAdminClient()
  const { data, error } = await db
    .from('messenger_messages')
    .select('mid,direction,body,attachments,created_at')
    .eq('page_id', pageId)
    .eq('psid', psid)
    .order('created_at', { ascending: false })
    .order('mid', { ascending: false })
    .limit(500)

  if (error) {
    throw new Error('Could not read cached Messenger messages')
  }

  return (data ?? []).reverse().map(cachedMessage)
}

type CachedMessage = {
  mid: string
  direction: string
  body: string | null
  attachments: unknown
  created_at: string
}

function cachedMessage(row: CachedMessage): InboxMessage {
  return {
    id: row.mid,
    text: row.body ?? '',
    createdTime: row.created_at,
    fromPage: row.direction === 'out',
    fromName: row.direction === 'out' ? 'Page' : '',
    attachments: normaliseAttachments(row.attachments),
  }
}

const SALES_MESSAGE_LIMIT = 5_000

/** A single snapshot for Sales, independent of the inbox page size and REST
 * row cap. Keep microseconds for the read marker and use the same tie-breaker
 * as the queue head. An older row signals truncation without a second query. */
export async function listSalesCachedMessages(pageId: string, psid: string): Promise<{ messages: InboxMessage[]; hasMore: boolean }> {
  const db = await connectInboxDatabase()
  try {
    const { rows } = await db.query<CachedMessage>(
      `SELECT mid, direction, body, attachments,
              to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
         FROM public.messenger_messages m
        WHERE page_id = $1 AND psid = $2
        ORDER BY m.created_at DESC, mid DESC LIMIT $3`,
      [pageId, psid, SALES_MESSAGE_LIMIT + 1],
    )
    const hasMore = rows.length > SALES_MESSAGE_LIMIT
    if (hasMore) rows.length = SALES_MESSAGE_LIMIT
    return { messages: rows.reverse().map(cachedMessage), hasMore }
  } catch {
    throw new Error('Could not read cached Messenger messages')
  } finally {
    await db.end().catch(() => {})
  }
}

export function normaliseAttachments(value: unknown): { type: string; url: string | null; title: string | null }[] {
  // Webhook shape is { data: [...] }; the Graph shape is a bare array.
  const list = Array.isArray(value)
    ? value
    : Array.isArray((value as { data?: unknown[] })?.data)
      ? (value as { data: unknown[] }).data
      : []
  return list.filter((a) => a && typeof a === 'object').map((a) => {
    const att = a as { type?: string; mime_type?: string; url?: string; file_url?: string; title?: string; name?: string;
      payload?: { url?: string; title?: string }; image_data?: { url?: string } }
    // A shared reel/post carries its caption as `payload.title`: that text names
    // the product the customer is pointing at, so the AI must see it.
    const title = att.payload?.title ?? att.title ?? att.name ?? null
    return {
      type: att.type ?? att.mime_type ?? 'file',
      url: att.url ?? att.payload?.url ?? att.image_data?.url ?? att.file_url ?? null,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 1000) : null,
    }
  })
}

/** True when the cache has never been populated, so a backfill is still owed. */
export async function cacheIsEmpty(): Promise<boolean> {
  const db = createAdminClient()
  const { count, error } = await db.from('messenger_conversations').select('*', { count: 'exact', head: true })
  if (error) throw new Error('Could not check Messenger cache')
  return (count ?? 0) === 0
}
