import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { productFromAdName } from '@/lib/facebook/ad-product-name'
import { getProductMatcher } from '@/lib/products/catalogue'
import { after } from 'next/server'
import { metaAwareFetch, metaPausedUntil } from '@/lib/facebook/rate-pause'

const GRAPH = 'https://graph.facebook.com/v23.0'

export type MessengerAdRef = {
  adId: string | null
  adName: string | null
  ref: string | null
  source: string | null
  adType: string | null
  firstSeen: string
}

/**
 * Resolve an ad id to its real ad name.
 *
 * Deliberately shares the `whatsapp_ad_names` cache with the WhatsApp channel:
 * an ad id means the same thing on both, and the same campaign frequently runs
 * click-to-Messenger and click-to-WhatsApp variants. Sharing means the second
 * channel to see an ad pays no Graph call at all.
 */
async function resolveAdName(adId: string): Promise<string | null> {
  const db = createAdminClient()
  const { data: hit } = await db
    .from('whatsapp_ad_names')
    .select('ad_name')
    .eq('ad_id', adId)
    .maybeSingle()
  if (hit) return (hit.ad_name as string | null) ?? null

  const token = process.env.FACEBOOK_ACCESS_TOKEN
  if (!token) return null
  try {
    if (await metaPausedUntil()) return null
    const res = await metaAwareFetch(`${GRAPH}/${adId}?fields=name,campaign{name},adset{name}&access_token=${token}`, {
      signal: AbortSignal.timeout(5000),
    })
    const j = (await res.json()) as {
      name?: string
      campaign?: { name?: string }
      adset?: { name?: string }
      error?: unknown
    }
    if (!res.ok || j.error || !j.name) return null
    await db.from('whatsapp_ad_names').upsert(
      {
        ad_id: adId,
        ad_name: j.name,
        campaign_name: j.campaign?.name ?? null,
        adset_name: j.adset?.name ?? null,
      },
      { onConflict: 'ad_id' },
    )
    return j.name
  } catch {
    // Attribution is a nice-to-have; never let it throw into the webhook.
    return null
  }
}

/**
 * Record the ad a Messenger conversation came from.
 *
 * `messenger_ad_refs` keeps the FIRST referral per (page, sender) - the ad
 * that originally found them. Every click, including the later ones, goes to
 * `inbox_ad_clicks`, and the conversation's `ad_id`/`product` follow the
 * LATEST click: a customer who bought the Phone Holder in September and
 * clicks the Juicer today is now about the Juicer (owner, 21 Oct 2026).
 */
export async function recordAdRef(input: {
  pageId: string
  senderId: string
  adId?: string | null
  ref?: string | null
  source?: string | null
  adType?: string | null
}): Promise<void> {
  const { pageId, senderId, adId } = input
  if (!pageId || !senderId) return
  // A referral with neither an ad id nor a ref carries no attribution.
  if (!adId && !input.ref) return

  const db = createAdminClient()
  const { error: referralError } = await db.from('messenger_ad_refs').upsert(
    {
      page_id: pageId,
      sender_id: senderId,
      ad_id: adId ?? null,
      ad_name: null,
      ref: input.ref ?? null,
      source: input.source ?? null,
      ad_type: input.adType ?? null,
    },
    { onConflict: 'page_id,sender_id', ignoreDuplicates: true },
  )
  if (referralError) throw new Error('Could not persist Messenger referral')

  const clickedAt = new Date().toISOString()
  if (adId) {
    const { error: clickError } = await db.from('inbox_ad_clicks').insert({
      channel: 'messenger', page_id: pageId, customer_id: senderId, ad_id: adId,
      ref: input.ref ?? null, source: input.source ?? null, clicked_at: clickedAt,
    })
    if (clickError) console.log('[v0] messenger: ad click could not be saved')
  }

  // Capture the payload durably before contacting Graph. Naming an ad must
  // not delay the customer message or the webhook acknowledgment.
  after(async () => {
    try {
      const adName = adId
        ? await resolveAdName(adId)
        : (await db.from('messenger_ad_refs').select('ad_name').eq('page_id',pageId).eq('sender_id',senderId).maybeSingle()).data?.ad_name as string | null
      if (!adName) return
      if (adId) {
        await db.from('inbox_ad_clicks').update({ad_name:adName}).eq('channel','messenger').eq('page_id',pageId).eq('customer_id',senderId).eq('ad_id',adId).is('ad_name',null)
        await db.from('messenger_ad_refs').update({ad_name:adName})
          .eq('page_id',pageId).eq('sender_id',senderId).eq('ad_id',adId).is('ad_name',null)
      }
      const product = productFromAdName(adName)
      const match = product ? (await getProductMatcher())(product) : null
      // The thread follows the latest click: no `.is('ad_id', null)` guard.
      const query = db.from('messenger_conversations')
        .update({ad_id:adId ?? null,ad_name:adName,product,product_id:match?.productId ?? null})
        .eq('page_id',pageId).eq('psid',senderId)
      const { error: attributionError } = adId ? await query : await query.is('ad_id',null)
      if (attributionError) console.log('[v0] messenger: ad enrichment could not be saved')
    } catch { console.log('[v0] messenger: ad enrichment deferred') }
  })
}

export type AdClick = { adId: string; adName: string | null; clickedAt: string }

/**
 * Every ad a customer clicked, newest first, keyed by customer id. One query
 * per channel for the inbox route; a Messenger key is the PSID, a WhatsApp
 * key is the wa_id.
 */
export async function getAdClickHistory(
  channel: 'messenger' | 'whatsapp',
  customerIds: string[],
): Promise<Map<string, AdClick[]>> {
  const out = new Map<string, AdClick[]>()
  if (customerIds.length === 0) return out
  const db = createAdminClient()
  const { data } = await db.from('inbox_ad_clicks')
    .select('customer_id,ad_id,ad_name,clicked_at')
    .eq('channel', channel).in('customer_id', customerIds)
    .order('clicked_at', { ascending: false })
  for (const row of data ?? []) {
    const id = row.customer_id as string
    const list = out.get(id) ?? []
    // Several clicks on the same ad are one line in the history.
    if (list.some((c) => c.adId === row.ad_id)) continue
    list.push({ adId: row.ad_id as string, adName: (row.ad_name as string | null) ?? null, clickedAt: row.clicked_at as string })
    out.set(id, list)
  }
  return out
}

/**
 * Look up attribution for a set of Messenger senders in one query, keyed by
 * sender id so the inbox route can attach it without an N+1.
 */
export async function getAdRefs(senderIds: string[]): Promise<Map<string, MessengerAdRef>> {
  const out = new Map<string, MessengerAdRef>()
  if (senderIds.length === 0) return out

  const db = createAdminClient()
  const { data } = await db
    .from('messenger_ad_refs')
    .select('sender_id,ad_id,ad_name,ref,source,ad_type,first_seen')
    .in('sender_id', senderIds)

  for (const row of data ?? []) {
    out.set(row.sender_id as string, {
      adId: (row.ad_id as string | null) ?? null,
      adName: (row.ad_name as string | null) ?? null,
      ref: (row.ref as string | null) ?? null,
      source: (row.source as string | null) ?? null,
      adType: (row.ad_type as string | null) ?? null,
      firstSeen: row.first_seen as string,
    })
  }
  return out
}
