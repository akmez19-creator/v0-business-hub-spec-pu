/**
 * Douyin video search through TikHub (switched 30 Nov).
 *
 * TMAPI's Douyin plan was a shop-product search and answered "Search items
 * error" on every keyword, so it never produced a clip. TikHub searches real
 * Douyin videos: POST /api/v1/douyin/search/fetch_video_search_v2 with the
 * token in `Authorization: Bearer` (TIKHUB_API_KEY). Measured 30 Nov: 21 videos
 * for 晾衣绳, each with a playable douyinvod address and a cover.
 *
 * There is no photo search for Douyin, so the caller searches with the Chinese
 * names the photo pass already wrote. About $0.01 per call, so only the first
 * two terms are searched.
 */

const ENDPOINT = 'https://api.tikhub.io/api/v1/douyin/search/fetch_video_search_v2'

export type DouyinHit = {
  id: string
  title: string
  cover: string | null
  play: string | null
  duration: number
  author: string
  authorId: string
  pageUrl: string
  plays: number
  likes: number
  platform: 'douyin'
  downloadable: boolean
}

export type DouyinOutcome = { videos: DouyinHit[]; error: string }

type Aweme = {
  aweme_id?: string
  desc?: string
  share_url?: string
  author?: { nickname?: string; unique_id?: string; short_id?: string }
  statistics?: { digg_count?: number; play_count?: number }
  video?: {
    duration?: number
    play_addr?: { url_list?: string[] }
    download_addr?: { url_list?: string[] }
    cover?: { url_list?: string[] }
    origin_cover?: { url_list?: string[] }
  }
}

/** The response wraps each video several layers deep; collect them wherever they sit. */
function collect(node: unknown, out: Aweme[], depth = 0) {
  if (!node || typeof node !== 'object' || depth > 9) return
  if (Array.isArray(node)) {
    for (const item of node) collect(item, out, depth + 1)
    return
  }
  const obj = node as Record<string, unknown>
  if (typeof obj.aweme_id === 'string' && obj.video && typeof obj.video === 'object') {
    out.push(obj as Aweme)
    return
  }
  for (const value of Object.values(obj)) collect(value, out, depth + 1)
}

/** A direct CDN address, never the api-play redirect, which our proxy cannot follow. */
const direct = (list?: string[]) =>
  (list ?? []).find((u) => /^https?:\/\//.test(u) && !/\/aweme\/v1\/play/.test(u)) ?? null

function toHit(a: Aweme): DouyinHit | null {
  const id = a.aweme_id
  const play = direct(a.video?.play_addr?.url_list) ?? direct(a.video?.download_addr?.url_list)
  if (!id || !play) return null
  const ms = Number(a.video?.duration || 0)
  return {
    id: `dy-${id}`,
    title: (a.desc || 'Douyin video').replace(/#[^\s#]+/g, '').trim().slice(0, 160) || 'Douyin video',
    cover: direct(a.video?.cover?.url_list) ?? direct(a.video?.origin_cover?.url_list),
    play,
    duration: ms > 1000 ? Math.round(ms / 1000) : ms,
    author: a.author?.nickname || 'Douyin',
    authorId: a.author?.unique_id || a.author?.short_id || '',
    pageUrl: a.share_url || `https://www.douyin.com/video/${id}`,
    plays: Number(a.statistics?.play_count || 0),
    likes: Number(a.statistics?.digg_count || 0),
    platform: 'douyin',
    downloadable: true,
  }
}

async function searchOne(keyword: string, key: string): Promise<DouyinHit[]> {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    // Every filter field is required in practice: a body with only the keyword
    // comes back "Request failed" (measured 30 Nov), the documented defaults work.
    body: JSON.stringify({ keyword, cursor: 0, sort_type: '0', publish_time: '0', filter_duration: '0', content_type: '0', search_id: '', backtrace: '' }),
    signal: AbortSignal.timeout(25_000),
  })
  const json = (await res.json().catch(() => null)) as { code?: number; message?: string; detail?: { message?: string } } | null
  if (!res.ok || !json || json.code !== 200) {
    throw new Error(json?.detail?.message || json?.message || `Douyin search failed (HTTP ${res.status})`)
  }
  const awemes: Aweme[] = []
  collect(json, awemes)
  return awemes.map(toHit).filter((h): h is DouyinHit => h !== null)
}

export async function searchDouyin(keywords: string[]): Promise<DouyinOutcome> {
  const key = process.env.TIKHUB_API_KEY?.trim()
  if (!key) return { videos: [], error: 'No TikHub API key set (TIKHUB_API_KEY).' }
  const terms = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))].slice(0, 2)
  if (!terms.length) return { videos: [], error: '' }
  const seen = new Set<string>()
  const videos: DouyinHit[] = []
  let lastError = ''
  for (const term of terms) {
    try {
      for (const hit of await searchOne(term, key)) {
        if (seen.has(hit.id)) continue
        seen.add(hit.id)
        videos.push(hit)
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : 'Douyin search failed'
      console.log('[v0] douyin search failed:', term, '-', lastError)
    }
  }
  return { videos, error: videos.length ? '' : lastError }
}
