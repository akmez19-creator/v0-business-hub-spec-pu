import { createAdminClient } from '@/lib/supabase/server'
import { getManageablePage } from '@/lib/facebook/pages'
import { fbGet, FbGraphError } from '@/lib/facebook/graph'
import { clip } from '@/lib/text/well-formed'

/** The public post (usually a Reel) an ad boosts, in the shape the AI prompt needs. */
export type AdPostLink = {
  adId: string
  adName: string | null
  permalinkUrl: string
  /** Post caption, trimmed to what a short product description needs. */
  message: string | null
  mediaType: string | null
}

const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000
const GRAPH = 'https://graph.facebook.com/v21.0'

/**
 * Resolve the ad a customer clicked to the post it boosts and that post's
 * permalink + caption. `page_post_ads` already maps ad -> post; the link and
 * caption are fetched once with the PAGE token (the user token gets
 * "Unsupported get request" on page posts) and cached on the same row.
 * Returns null when the ad is unknown or the post is not public.
 */
export async function getAdPostLink(adId: string | null | undefined): Promise<AdPostLink | null> {
  if (!adId) return null
  const supabase = createAdminClient()
  const { data: row } = await supabase
    .from('page_post_ads')
    .select('page_id, post_id, ad_name, permalink_url, post_message, media_type, post_fetched_at')
    .eq('ad_id', adId)
    .maybeSingle()
  if (!row?.post_id) return null

  // The answer of the last 24 hours stands, including "Meta would not show this post": asking again on every
  // draft for a post that is not public was one wasted request per draft.
  const fresh = row.post_fetched_at && Date.now() - new Date(row.post_fetched_at).getTime() < REFRESH_AFTER_MS
  if (fresh) return row.permalink_url ? cached(adId, row) : null
  const remember = () => supabase.from('page_post_ads').update({ post_fetched_at: new Date().toISOString() }).eq('ad_id', adId)

  // Only the Page that owns the post - not the discovery of every Page and ad account.
  const userToken = process.env.FACEBOOK_ACCESS_TOKEN
  let token: string | undefined
  try {
    token = userToken && row.page_id ? (await getManageablePage(userToken, String(row.page_id)))?.access_token : undefined
  } catch {
    // Throttled or unreachable: no verdict about this ad.
    return row.permalink_url ? cached(adId, row) : null
  }
  if (!token) {
    // A Page this token cannot read stays unreadable today.
    if (userToken) await remember()
    return row.permalink_url ? cached(adId, row) : null
  }

  try {
    const json = await fbGet<{
      permalink_url?: string
      message?: string
      attachments?: { data?: Array<{ media_type?: string }> }
    }>(
      `${GRAPH}/${row.post_id}?fields=permalink_url,message,attachments{media_type}&access_token=${encodeURIComponent(token)}`,
      { cacheTtl: 0, timeoutMs: 8000 },
    )
    if (!json.permalink_url) {
      await remember()
      return row.permalink_url ? cached(adId, row) : null
    }

    const mediaType = json.attachments?.data?.[0]?.media_type ?? null
    // Cut on a character boundary: a caption cut inside an emoji left a lone
    // surrogate that broke every model request AND the cache write below, so
    // this ad was re-fetched and re-broken on every draft (Floating Boat, 11 Oct).
    const message = clip(json.message?.trim() ?? '', 600) || null
    await supabase
      .from('page_post_ads')
      .update({ permalink_url: json.permalink_url, post_message: message, media_type: mediaType, post_fetched_at: new Date().toISOString() })
      .eq('ad_id', adId)
    return { adId, adName: row.ad_name, permalinkUrl: json.permalink_url, message, mediaType }
  } catch (error) {
    // Meta refusing the post itself is an answer for the day. A throttle or an outage is not: try on a later draft.
    if (error instanceof FbGraphError && !error.isRateLimit && !error.isTransient) await remember()
    return row.permalink_url ? cached(adId, row) : null
  }
}

function cached(adId: string, row: { ad_name: string | null; permalink_url: string | null; post_message: string | null; media_type: string | null }): AdPostLink {
  return { adId, adName: row.ad_name, permalinkUrl: row.permalink_url as string, message: row.post_message, mediaType: row.media_type }
}
