/**
 * Douyin video search through TMAPI's Douyin API plan (subscribed 30 Nov).
 *
 * Douyin itself refuses a datacenter IP without a signed `a-bogus` param (see
 * bilibili.ts), so this goes through the paid API instead. It is NOT the same
 * key as TMAPI_TOKEN: the 1688 token is refused here with
 * "developer_api_key_invalid", so the Douyin plan's own key lives in
 * DOUYIN_API_KEY. Without it the source is skipped and says why.
 *
 * Cost: about 30 credits per search page, so only the first two Chinese terms
 * are searched.
 */

const ENDPOINT = 'https://api.trmesh.com/openapi/api/v1/douyin/search/fetch_video_search_v5'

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
  author?: { nickname?: string; unique_id?: string; short_id?: string; sec_uid?: string }
  video?: {
    duration?: number
    play_addr?: { url_list?: string[] }
    download_addr?: { url_list?: string[] }
    cover?: { url_list?: string[] }
    origin_cover?: { url_list?: string[] }
  }
  statistics?: { play_count?: number; digg_count?: number }
}

/**
 * The response nests each video as `aweme_info` inside a few wrapper layers
 * that differ between API versions, so every object with an aweme id and a
 * playable address is collected wherever it sits.
 */
function collectAwemes(node: unknown, out: Aweme[], depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return
  if (Array.isArray(node)) {
    for (const item of node) collectAwemes(item, out, depth + 1)
    return
  }
  const obj = node as Record<string, unknown>
  if (typeof obj.aweme_id === 'string' && obj.video && typeof obj.video === 'object') {
    out.push(obj as Aweme)
    return
  }
  for (const value of Object.values(obj)) collectAwemes(value, out, depth + 1)
}

const first = (list?: string[]) => list?.find((u) => /^https?:\/\//.test(u)) ?? null

function toHit(a: Aweme): DouyinHit | null {
  const id = a.aweme_id
  const play = first(a.video?.play_addr?.url_list) ?? first(a.video?.download_addr?.url_list)
  if (!id || !play) return null
  const ms = Number(a.video?.duration || 0)
  return {
    id: `dy-${id}`,
    title: (a.desc || 'Douyin video').slice(0, 160),
    cover: first(a.video?.cover?.url_list) ?? first(a.video?.origin_cover?.url_list),
    play,
    duration: ms > 1000 ? Math.round(ms / 1000) : ms,
    author: a.author?.nickname || 'Douyin',
    authorId: a.author?.unique_id || a.author?.short_id || '',
    pageUrl: `https://www.douyin.com/video/${id}`,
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
    body: JSON.stringify({ keyword, page: 1 }),
    signal: AbortSignal.timeout(20_000),
  })
  const json = (await res.json().catch(() => null)) as { code?: number; msg?: string; error_code?: string } | null
  if (!res.ok || !json) throw new Error(json?.msg || `Douyin search failed (HTTP ${res.status})`)
  const awemes: Aweme[] = []
  collectAwemes(json, awemes)
  return awemes.map(toHit).filter((h): h is DouyinHit => h !== null)
}

export async function searchDouyin(keywords: string[]): Promise<DouyinOutcome> {
  const key = process.env.DOUYIN_API_KEY?.trim()
  if (!key) return { videos: [], error: 'No Douyin API key set (DOUYIN_API_KEY).' }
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
