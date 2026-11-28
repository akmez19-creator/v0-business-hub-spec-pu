import { createHash } from 'node:crypto'
import { fbGet, FbGraphError } from './graph'
import { sharedLookup } from './shared-cache'

const GRAPH = 'https://graph.facebook.com/v21.0'

export type FbPage = {
  id: string
  name: string
  access_token: string
  /**
   * True when the Page came from /me/accounts, i.e. it was explicitly granted
   * to the app during login. Pages found only through ad-account discovery are
   * manageable but were never deliberately connected, so anything that has to
   * pick ONE Page on the user's behalf should prefer a granted one.
   */
  direct?: boolean
}

// Meta's own "most active endpoints" table for 15 Nov, the day the app was blocked, listed four lines and no
// message read or send among them: Page 3,741, User/accounts 2,043, debug_token 414, InvalidID 4. The first two
// are this file asking for Page credentials with the owner's token. A Page credential stays valid as long as the
// owner's token does and the list of Pages changes a few times a year, so both are kept for hours, not minutes.
const PAGE_SECONDS = 6 * 60 * 60
const LIST_SECONDS = 60 * 60
const inflight = new Map<string, Promise<unknown>>()
const memory = new Map<string, { value: unknown; at: number }>()
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex')
class NoManageablePage extends Error {}

/**
 * Page credentials stay in this server's memory and the shared server Data Cache, keyed by a hash of the full
 * credential, never sent to the UI. When Meta refuses or cannot be reached, the credential this server last
 * used is still good: on 15 Nov every Messenger send failed on this lookup, before the message was even tried.
 */
async function cachedLookup<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const held = memory.get(key)
  if (held && Date.now() - held.at < seconds * 1000) return held.value as T
  const existing = inflight.get(key)
  if (existing) return existing as Promise<T>
  const pending = sharedLookup(['facebook-page-lookup-v2', key], seconds, load).then(
    (value) => { memory.set(key, { value, at: Date.now() }); return value },
    (error: unknown) => {
      if (held && error instanceof FbGraphError && (error.isRateLimit || error.isTransient)) return held.value as T
      memory.delete(key)
      throw error
    },
  )
  inflight.set(key, pending)
  try {
    return await pending
  } finally {
    if (inflight.get(key) === pending) inflight.delete(key)
  }
}

function stopDiscovery(error: unknown): void {
  if (error instanceof FbGraphError && (error.isRateLimit || error.isTransient || error.code === 190)) throw error
}

/** An explicit Page is already known on Send/hydration: never enumerate unrelated ad accounts to resolve it. */
export async function getManageablePage(token: string, pageId: string): Promise<FbPage | null> {
  if (!/^\d{5,40}$/.test(pageId)) return null
  const enc = encodeURIComponent(token)
  try {
    return await cachedLookup(`${fingerprint(token)}:page:${pageId}`, PAGE_SECONDS, async () => {
      try {
        const page = await fbGet<Partial<FbPage>>(`${GRAPH}/${pageId}?fields=id,name,access_token&access_token=${enc}`, { cacheTtl: 0 })
        if (page.id === pageId && page.access_token) return { id: pageId, name: page.name || pageId, access_token: page.access_token }
      } catch (error) {
        stopDiscovery(error)
        if (!(error instanceof FbGraphError) || ![100, 200].includes(error.code ?? 0)) throw error
      }
      // Some granular grants expose the Page token only through /me/accounts. This is one bounded fallback,
      // not promote_pages discovery, and it must match the requested Page exactly.
      const granted = await grantedPages(token)
      const page = granted.find((candidate) => candidate.id === pageId && candidate.access_token)
      if (!page) throw new NoManageablePage('The selected Page is not available')
      return { ...page, direct: true }
    })
  } catch (error) {
    if (error instanceof NoManageablePage) return null
    throw error
  }
}

async function grantedPages(token: string): Promise<FbPage[]> {
  return cachedLookup(`${fingerprint(token)}:granted`, LIST_SECONDS, async () => {
    const result = await fbGet<{ data?: FbPage[] }>(`${GRAPH}/me/accounts?fields=id,name,access_token&limit=100&access_token=${encodeURIComponent(token)}`, { cacheTtl: 0 })
    if (!Array.isArray(result.data)) throw new Error('Could not read granted Facebook Pages')
    return result.data.filter((page) => page.access_token).map((page) => ({ ...page, direct: true }))
  })
}

// Broad discovery is still needed by the Page picker and ads tools, but not by a send to an explicit Page.
export async function getManageablePages(token: string): Promise<FbPage[]> {
  try {
    return await cachedLookup(`${fingerprint(token)}:all`, LIST_SECONDS, async () => {
      const enc = encodeURIComponent(token)
      const byId = new Map<string, FbPage>()
      try {
        for (const page of await grantedPages(token)) byId.set(page.id, page)
      } catch (error) {
        stopDiscovery(error)
      }

      const candidates = new Map<string, string>()
      try {
        const accounts = await fbGet<{ data?: { id: string }[] }>(`${GRAPH}/me/adaccounts?fields=id&limit=50&access_token=${enc}`, { cacheTtl: 0 })
        // Serial discovery stops at the first throttle instead of launching ten calls into an exhausted quota.
        for (const account of (accounts.data ?? []).slice(0, 10)) {
          try {
            const result = await fbGet<{ data?: { id: string; name: string }[] }>(`${GRAPH}/${account.id}/promote_pages?fields=id,name&limit=50&access_token=${enc}`, { cacheTtl: 0 })
            for (const page of result.data ?? []) if (!byId.has(page.id)) candidates.set(page.id, page.name)
          } catch (error) {
            stopDiscovery(error)
          }
        }
      } catch (error) {
        stopDiscovery(error)
      }

      for (const [id, name] of candidates) {
        try {
          const result = await fbGet<{ access_token?: string }>(`${GRAPH}/${id}?fields=access_token&access_token=${enc}`, { cacheTtl: 0 })
          if (result.access_token) byId.set(id, { id, name, access_token: result.access_token })
        } catch (error) {
          stopDiscovery(error)
        }
      }
      const pages = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
      if (!pages.length) throw new NoManageablePage('No manageable Facebook Pages')
      return pages
    })
  } catch (error) {
    if (error instanceof NoManageablePage) return []
    throw error
  }
}
