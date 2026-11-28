import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cache = vi.hoisted(() => new Map<string, unknown>())
const cacheKeys = vi.hoisted(() => [] as string[])
vi.mock('next/cache', () => ({
  unstable_cache: (load: () => Promise<unknown>, keys: string[]) => async () => {
    const key = keys.join(':')
    cacheKeys.push(key)
    if (cache.has(key)) return cache.get(key)
    const value = await load()
    cache.set(key, value)
    return value
  },
}))

const TOKEN = 'synthetic-owner-token-not-a-real-credential'
const PAGE = '123456789'
const OTHER = '987654321'
const page = { id: PAGE, name: 'Test Page', access_token: 'synthetic-page-token' }
const json = (body: unknown, status = 200, headers?: Record<string, string>) => new Response(JSON.stringify(body), { status, headers })
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.resetModules()
  cache.clear()
  cacheKeys.length = 0
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

async function modules() {
  return { ...await import('./pages'), ...await import('./graph') }
}

describe('selected Page lookup protects message-send quota', () => {
  it('one cold lookup plus one send makes two calls, with no ad-account discovery', async () => {
    fetchMock.mockResolvedValueOnce(json(page)).mockResolvedValueOnce(json({ message_id: 'synthetic-message-id' }))
    const { getManageablePage, fbWrite } = await modules()
    const selected = await getManageablePage(TOKEN, PAGE)
    await fbWrite(`https://graph.facebook.com/v21.0/${selected!.id}/messages`, { retries: 0, body: new URLSearchParams({ message: 'synthetic test' }) })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toContain(`/${PAGE}?fields=id,name,access_token`)
    expect(fetchMock.mock.calls.some(([url]) => /adaccounts|promote_pages/.test(String(url)))).toBe(false)
  })

  it('twenty concurrent lookups share one request, without deduplicating the sends themselves', async () => {
    fetchMock.mockImplementation(async () => { await Promise.resolve(); return json(page) })
    const { getManageablePage } = await modules()
    const results = await Promise.all(Array.from({ length: 20 }, () => getManageablePage(TOKEN, PAGE)))
    expect(results.every((result) => result?.id === PAGE)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reuses the server Data Cache after a module restart', async () => {
    fetchMock.mockResolvedValueOnce(json(page))
    const first = await modules()
    await first.getManageablePage(TOKEN, PAGE)
    vi.resetModules()
    const second = await modules()
    expect(await second.getManageablePage(TOKEN, PAGE)).toEqual(page)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cacheKeys.every((key) => !key.includes(TOKEN))).toBe(true)
  })

  it('isolates Pages and full owner credentials, including credentials with the same suffix', async () => {
    fetchMock.mockResolvedValueOnce(json(page)).mockResolvedValueOnce(json({ ...page, id: OTHER })).mockResolvedValueOnce(json(page))
    const { getManageablePage } = await modules()
    const suffix = 'a'.repeat(24)
    await getManageablePage(`first-${suffix}`, PAGE)
    await getManageablePage(`first-${suffix}`, OTHER)
    await getManageablePage(`second-${suffix}`, PAGE)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(new Set(cacheKeys).size).toBe(3)
  })

  it('uses only the granted Page list when direct lookup has no Page token', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: PAGE })).mockResolvedValueOnce(json({ data: [{ ...page, id: OTHER }, page] }))
    const { getManageablePage } = await modules()
    expect(await getManageablePage(TOKEN, PAGE)).toEqual({ ...page, direct: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toContain('/me/accounts?')
  })

  it('never falls back to another business when the selected Page is absent', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: PAGE })).mockResolvedValueOnce(json({ data: [{ ...page, id: OTHER }] }))
    const { getManageablePage } = await modules()
    expect(await getManageablePage(TOKEN, PAGE)).toBeNull()
  })

  it.each([32, 613, 80006, 190])('does not start discovery or cache a failure after Meta code %s', async (code) => {
    fetchMock.mockResolvedValueOnce(json({ error: { message: 'Synthetic failure', code } }, 400)).mockResolvedValueOnce(json(page))
    const { getManageablePage } = await modules()
    await expect(getManageablePage(TOKEN, PAGE)).rejects.toMatchObject({ code })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await getManageablePage(TOKEN, PAGE)).toEqual(page)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([4, 17])('after app-wide code %s the next lookup waits out the cooldown instead of calling Meta', async (code) => {
    fetchMock.mockResolvedValueOnce(json({ error: { message: 'Synthetic failure', code } }, 400)).mockResolvedValueOnce(json(page))
    const { getManageablePage } = await modules()
    await expect(getManageablePage(TOKEN, PAGE)).rejects.toMatchObject({ code })
    await expect(getManageablePage(TOKEN, PAGE)).rejects.toMatchObject({ isRateLimit: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cache.size).toBe(0)
  })

  it('a server asks for a Page credential once in six hours, and does not even read the shared cache in between', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    fetchMock.mockImplementation(async () => json(page))
    const { getManageablePage } = await modules()
    await getManageablePage(TOKEN, PAGE)
    vi.setSystemTime(Date.now() + 5 * 60 * 60 * 1000)
    expect(await getManageablePage(TOKEN, PAGE)).toEqual(page)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cacheKeys).toHaveLength(1)
  })

  it.each([4, 17, 32])('when Meta refuses the lookup (code %s) the last good credential is used, so a send is still tried', async (code) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    fetchMock.mockResolvedValueOnce(json(page)).mockImplementation(async () => json({ error: { message: 'Synthetic limit', code } }, 400))
    const { getManageablePage } = await modules()
    await getManageablePage(TOKEN, PAGE)
    vi.setSystemTime(Date.now() + 7 * 60 * 60 * 1000)
    cache.clear()
    expect(await getManageablePage(TOKEN, PAGE)).toEqual(page)
    expect(await getManageablePage(TOKEN, PAGE)).toEqual(page)
  })

  it('a credential Meta declares invalid is dropped, not reused', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    fetchMock.mockResolvedValueOnce(json(page))
      .mockResolvedValueOnce(json({ error: { message: 'Synthetic invalid token', code: 190 } }, 400))
      .mockResolvedValueOnce(json({ ...page, access_token: 'synthetic-new-page-token' }))
    const { getManageablePage } = await modules()
    await getManageablePage(TOKEN, PAGE)
    vi.setSystemTime(Date.now() + 7 * 60 * 60 * 1000)
    cache.clear()
    await expect(getManageablePage(TOKEN, PAGE)).rejects.toMatchObject({ code: 190 })
    expect((await getManageablePage(TOKEN, PAGE))?.access_token).toBe('synthetic-new-page-token')
  })

  it('makes no Graph request for malformed Page identifiers', async () => {
    const { getManageablePage } = await modules()
    expect(await getManageablePage(TOKEN, '../me/accounts')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not retry a rate-limited message send', async () => {
    fetchMock.mockResolvedValue(json({ error: { code: 4, message: 'Synthetic rate limit' } }, 400))
    const { fbWrite } = await modules()
    await expect(fbWrite(`https://graph.facebook.com/v21.0/${PAGE}/messages`, { retries: 0 })).rejects.toMatchObject({ code: 4 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('background Page discovery', () => {
  it('stops immediately when granted-Page lookup is throttled', async () => {
    fetchMock.mockResolvedValue(json({ error: { code: 4, message: 'Synthetic rate limit' } }, 400))
    const { getManageablePages } = await modules()
    await expect(getManageablePages(TOKEN)).rejects.toMatchObject({ code: 4 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stops after the first throttled ad account rather than fanning out across the rest', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: [page] }))
      .mockResolvedValueOnce(json({ data: [{ id: 'act_1' }, { id: 'act_2' }] }))
      .mockResolvedValueOnce(json({ error: { code: 4, message: 'Synthetic rate limit' } }, 400))
    const { getManageablePages } = await modules()
    await expect(getManageablePages(TOKEN)).rejects.toMatchObject({ code: 4 })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('act_2/promote_pages'))).toBe(false)
  })

  it('preserves discovery-only Pages and direct Page preference on successful refresh', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: [page] }))
      .mockResolvedValueOnce(json({ data: [{ id: 'act_1' }] }))
      .mockResolvedValueOnce(json({ data: [{ id: OTHER, name: 'Another Page' }] }))
      .mockResolvedValueOnce(json({ access_token: 'synthetic-other-page-token' }))
    const { getManageablePages } = await modules()
    const pages = await getManageablePages(TOKEN)
    expect(pages).toHaveLength(2)
    expect(pages.find((p) => p.id === PAGE)?.direct).toBe(true)
    expect(pages.find((p) => p.id === OTHER)?.direct).toBeUndefined()
    expect(await getManageablePages(TOKEN)).toEqual(pages)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('tracks quota headers from discovery in the central client', async () => {
    fetchMock.mockResolvedValueOnce(json(page, 200, { 'x-app-usage': JSON.stringify({ call_count: 95 }) }))
    const { getManageablePage, getAppUsage } = await modules()
    await getManageablePage(TOKEN, PAGE)
    expect(getAppUsage()?.pct).toBe(95)
  })

  it('stops on transient errors without misclassifying them as a permanent empty Page list', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { code: 2, message: 'Temporary failure', is_transient: true } }, 500))
    const { getManageablePages } = await modules()
    await expect(getManageablePages(TOKEN)).rejects.toMatchObject({ isTransient: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
