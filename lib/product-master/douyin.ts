/**
 * Douyin through TMAPI's Douyin plan (subscribed 30 Nov).
 *
 * Measured against the live API, 30 Nov:
 *  - It is the Douyin SHOP (e-commerce) API, not a video search: the routes are
 *    /douyin/search/items?keyword= and /douyin/item_detail?item_id= on the same
 *    host as 1688 (api.tmapi.top), like the 1688 listing videos.
 *  - The key is the console's "Live Key" (ak_live_...), sent in the `apikey`
 *    header (DOUYIN_API_KEY). The old 1688 TMAPI_TOKEN is a legacy token.
 *  - On 30 Nov every search answered {"code":417,"msg":"Search items error"} on
 *    TMAPI's side, for Chinese and English keywords alike, so the source reports
 *    that and the rest of the photo search carries on.
 *
 * The item response shape could not be seen yet (no search succeeded), so the
 * videos are collected wherever an mp4 address sits in the item, and the detail
 * record is read for the first few items when the search row carries none -
 * the same way a 1688 listing video only lives on its detail record.
 */
import { TMAPI_BASE } from './tmapi'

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

type Json = Record<string, unknown>

const MP4 = /^https?:\/\/[^\s"]+?(\.mp4|\/video\/|video_id=|douyinvod|zjcdn)[^\s"]*$/i
const IMG = /^https?:\/\/[^\s"]+?\.(jpe?g|png|webp)(\?[^\s"]*)?$/i

/** Every string under `node` that looks like a video (or image) address. */
function urlsIn(node: unknown, test: RegExp, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || node == null) return out
  if (typeof node === 'string') {
    if (test.test(node)) out.push(node)
  } else if (Array.isArray(node)) {
    for (const v of node) urlsIn(v, test, out, depth + 1)
  } else if (typeof node === 'object') {
    for (const v of Object.values(node as Json)) urlsIn(v, test, out, depth + 1)
  }
  return out
}

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')

async function call(path: string, params: Record<string, string>, key: string): Promise<Json> {
  const url = `${TMAPI_BASE}${path}?${new URLSearchParams(params)}`
  const res = await fetch(url, { headers: { apikey: key }, signal: AbortSignal.timeout(20_000) })
  const json = (await res.json().catch(() => null)) as { code?: number; msg?: string; data?: unknown } | null
  if (!json) throw new Error(`Douyin API answered HTTP ${res.status}`)
  if (json.code !== 200) throw new Error(`Douyin API: ${json.msg || `code ${json.code}`}`)
  return (json.data ?? {}) as Json
}

function itemsOf(data: Json): Json[] {
  for (const key of ['items', 'list', 'result', 'products']) {
    if (Array.isArray(data[key])) return data[key] as Json[]
  }
  return []
}

function toHit(item: Json, detail: Json | null): DouyinHit | null {
  const id = str(item.item_id ?? item.product_id ?? item.id)
  const play = urlsIn(detail ?? item, MP4)[0] ?? urlsIn(item, MP4)[0] ?? null
  if (!id || !play) return null
  return {
    id: `dy-${id}`,
    title: (str(item.title ?? item.name) || 'Douyin product video').slice(0, 160),
    cover: str(item.img ?? item.image ?? item.main_image ?? item.pic_url) || urlsIn(item, IMG)[0] || null,
    play,
    duration: 0,
    author: str(item.shop_name ?? (item.shop as Json | undefined)?.name) || 'Douyin shop',
    authorId: '',
    pageUrl: str(item.product_url ?? item.detail_url ?? item.url) || `https://haohuo.jinritemai.com/views/product/detail?id=${id}`,
    plays: Number(item.sales ?? item.sold ?? 0) || 0,
    likes: 0,
    platform: 'douyin',
    downloadable: true,
  }
}

export async function searchDouyin(keywords: string[]): Promise<DouyinOutcome> {
  const key = process.env.DOUYIN_API_KEY?.trim()
  if (!key) return { videos: [], error: 'No Douyin API key set (DOUYIN_API_KEY).' }
  const terms = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))].slice(0, 2)
  if (!terms.length) return { videos: [], error: '' }

  const seen = new Set<string>()
  const videos: DouyinHit[] = []
  let lastError = ''
  for (const keyword of terms) {
    try {
      const items = itemsOf(await call('/douyin/search/items', { keyword, page: '1' }, key))
      let details = 0
      for (const item of items.slice(0, 12)) {
        let hit = toHit(item, null)
        // Like 1688: the listing video often lives only on the detail record.
        if (!hit && details < 4) {
          details++
          const id = str(item.item_id ?? item.product_id ?? item.id)
          if (id) hit = toHit(item, await call('/douyin/item_detail', { item_id: id }, key).catch(() => null))
        }
        if (hit && !seen.has(hit.id)) {
          seen.add(hit.id)
          videos.push(hit)
        }
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : 'Douyin search failed'
      console.log('[v0] douyin search failed:', keyword, '-', lastError)
    }
  }
  return { videos, error: videos.length ? '' : lastError }
}
