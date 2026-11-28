import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rows = vi.hoisted(() => new Map<string, Record<string, unknown>>())
const storage = vi.hoisted(() => ({ reads: 0, writes: 0, broken: false }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({ eq: (_column: string, key: string) => ({ maybeSingle: async () => {
        storage.reads++
        if (storage.broken) throw new Error('database unavailable')
        return { data: rows.get(key) ?? null, error: null }
      } }) }),
      upsert: async (row: Record<string, unknown>) => { storage.writes++; rows.set(String(row.key), row); return { error: null } },
    }),
  }),
}))

const KEY = 'messenger:recovery:rate-pause:v1'
const URL_A = 'https://graph.facebook.com/v21.0/123456789?fields=id&access_token=synthetic'
const START = Date.parse('2026-11-15T10:53:00Z')
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const limited = (code: number) => json({ error: { code, message: 'Synthetic limit' } }, 400)
let fetchMock: ReturnType<typeof vi.fn>

/** A fresh module graph = another server instance: same database row, empty memory. */
async function instance() {
  vi.resetModules()
  return { ...await import('./graph'), ...await import('./rate-pause') }
}

beforeEach(() => {
  rows.clear()
  Object.assign(storage, { reads: 0, writes: 0, broken: false })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://synthetic.supabase.co')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic-service-key')
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('one cooldown for every Meta caller', () => {
  it('lets requests through when Meta has not refused the app', async () => {
    fetchMock.mockResolvedValue(json({ id: '123456789' }))
    const { fbGet, metaPausedUntil } = await instance()
    expect(await metaPausedUntil()).toBeNull()
    expect(await fbGet(URL_A, { cacheTtl: 0 })).toEqual({ id: '123456789' })
  })

  it.each([4, 17])('code %s on one server instance silences the next request on another instance', async (code) => {
    fetchMock.mockResolvedValue(limited(code))
    const first = await instance()
    await expect(first.fbGet(URL_A, { cacheTtl: 0 })).rejects.toMatchObject({ code, isRateLimit: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const second = await instance()
    await expect(second.fbGet(URL_A, { cacheTtl: 0 })).rejects.toMatchObject({ code: 4, isRateLimit: true, retryAt: START + 5 * 60_000 })
    await expect(second.fbWrite(URL_A)).rejects.toMatchObject({ isRateLimit: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('writes the pause in the format the history worker reads, and reads the worker\'s own', async () => {
    fetchMock.mockResolvedValue(limited(4))
    const { fbGet } = await instance()
    await expect(fbGet(URL_A, { cacheTtl: 0 })).rejects.toBeTruthy()
    expect(JSON.parse(String(rows.get(KEY)?.cursor))).toEqual({ until: new Date(START + 5 * 60_000).toISOString(), reason: 'graph_rate_limited' })

    rows.set(KEY, { key: KEY, cursor: '{"until": "2026-11-15T10:58:30.115+00:00", "reason": "graph_rate_limited"}' })
    const other = await instance()
    expect(await other.metaPausedUntil()).toBe(Date.parse('2026-11-15T10:58:30.115Z'))
  })

  it('tries Meta again once the five minutes are over', async () => {
    fetchMock.mockResolvedValueOnce(limited(4)).mockResolvedValueOnce(json({ id: '123456789' }))
    const { fbGet } = await instance()
    await expect(fbGet(URL_A, { cacheTtl: 0 })).rejects.toBeTruthy()
    vi.setSystemTime(START + 4 * 60_000)
    await expect(fbGet(URL_A, { cacheTtl: 0 })).rejects.toMatchObject({ isRateLimit: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.setSystemTime(START + 5 * 60_000 + 1)
    expect(await fbGet(URL_A, { cacheTtl: 0 })).toEqual({ id: '123456789' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a second refusal after the pause starts a new pause', async () => {
    fetchMock.mockImplementation(async () => limited(4))
    const { fbGet, metaPausedUntil } = await instance()
    await expect(fbGet(URL_A, { cacheTtl: 0 })).rejects.toBeTruthy()
    vi.setSystemTime(START + 6 * 60_000)
    await expect(fbGet(URL_A, { cacheTtl: 0 })).rejects.toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(await metaPausedUntil()).toBe(START + 11 * 60_000)
  })

  it.each([32, 613, 80001, 80004, 80006, 190, 100])('code %s (a Page, ad-account or other scoped error) does not pause the whole app', async (code) => {
    fetchMock.mockResolvedValueOnce(limited(code)).mockResolvedValueOnce(json({ id: '123456789' }))
    const { fbGet, metaPausedUntil } = await instance()
    await expect(fbGet(URL_A, { cacheTtl: 0 })).rejects.toMatchObject({ code })
    expect(await metaPausedUntil()).toBeNull()
    expect(await fbGet(URL_A, { cacheTtl: 0 })).toEqual({ id: '123456789' })
    expect(rows.has(KEY)).toBe(false)
  })

  it('a write is not retried into a refused app', async () => {
    fetchMock.mockResolvedValue(limited(4))
    const { fbWrite } = await instance()
    await expect(fbWrite(URL_A, { body: new URLSearchParams({ message: 'synthetic' }) })).rejects.toMatchObject({ code: 4, retryAt: START + 5 * 60_000 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('serves the saved copy of a read while paused instead of failing', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: ['saved'] })).mockResolvedValueOnce(limited(4))
    const { fbGet } = await instance()
    expect(await fbGet(URL_A, { cacheTtl: 1000 })).toEqual({ data: ['saved'] })
    vi.setSystemTime(START + 2000)
    await expect(fbGet(URL_A.replace('123456789', '987654321'), { cacheTtl: 0 })).rejects.toBeTruthy()
    expect(await fbGet(URL_A, { cacheTtl: 1000 })).toEqual({ data: ['saved'] })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a caller with its own fetch still pauses everyone, and keeps its response readable', async () => {
    fetchMock.mockResolvedValue(limited(4))
    const { metaAwareFetch, metaPausedUntil, fbGet } = await instance()
    const response = await metaAwareFetch(URL_A)
    expect(await response.json()).toEqual({ error: { code: 4, message: 'Synthetic limit' } })
    await new Promise((resolve) => setImmediate(resolve))
    expect(await metaPausedUntil()).toBe(START + 5 * 60_000)
    await expect(fbGet(URL_A, { cacheTtl: 0 })).rejects.toMatchObject({ isRateLimit: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a refusal noted while another request is still reading the database is not lost', async () => {
    const { metaPausedUntil, noteMetaRateLimit } = await instance()
    const slowRead = metaPausedUntil()
    await noteMetaRateLimit()
    expect(await slowRead).toBe(START + 5 * 60_000)
    expect(await metaPausedUntil()).toBe(START + 5 * 60_000)
  })

  it('twenty requests arriving together make one database read', async () => {
    const { metaPausedUntil } = await instance()
    await Promise.all(Array.from({ length: 20 }, () => metaPausedUntil()))
    expect(storage.reads).toBe(1)
  })

  it('a database failure never blocks a request, and the instance that was refused still pauses', async () => {
    storage.broken = true
    fetchMock.mockResolvedValueOnce(json({ id: '123456789' })).mockResolvedValueOnce(limited(4))
    const { fbGet, metaPausedUntil } = await instance()
    expect(await fbGet(URL_A, { cacheTtl: 0 })).toEqual({ id: '123456789' })
    await expect(fbGet(URL_A, { cacheTtl: 0 })).rejects.toBeTruthy()
    expect(await metaPausedUntil()).toBe(START + 5 * 60_000)
  })

  it('a corrupt far-future row cannot silence the inbox for more than an hour', async () => {
    rows.set(KEY, { key: KEY, cursor: JSON.stringify({ until: '2027-01-01T00:00:00Z', reason: 'graph_rate_limited' }) })
    const { metaPausedUntil } = await instance()
    expect(await metaPausedUntil()).toBe(START + 60 * 60_000)
  })

  it('checks the database at most once every ten seconds per instance', async () => {
    fetchMock.mockImplementation(async () => json({ id: '123456789' }))
    const { fbGet } = await instance()
    for (let i = 0; i < 20; i++) await fbGet(URL_A, { cacheTtl: 0 })
    expect(storage.reads).toBe(1)
    vi.setSystemTime(START + 11_000)
    await fbGet(URL_A, { cacheTtl: 0 })
    expect(storage.reads).toBe(2)
  })

  it('the AI waits out the pause and the 90 seconds after it, so a cheap read tests Meta before a customer reply does', async () => {
    const { metaRecentlyPaused, noteMetaRateLimit } = await instance()
    expect(await metaRecentlyPaused()).toBe(false)
    await noteMetaRateLimit()
    expect(await metaRecentlyPaused()).toBe(true)
    vi.setSystemTime(START + 5 * 60_000 + 60_000)
    expect(await metaRecentlyPaused()).toBe(true)
    vi.setSystemTime(START + 5 * 60_000 + 91_000)
    expect(await metaRecentlyPaused()).toBe(false)
  })

  it('another instance, and a pause from days ago, are judged from the shared row', async () => {
    rows.set(KEY, { key: KEY, cursor: JSON.stringify({ until: new Date(START - 30_000).toISOString(), reason: 'graph_rate_limited' }) })
    expect(await (await instance()).metaRecentlyPaused()).toBe(true)
    rows.set(KEY, { key: KEY, cursor: JSON.stringify({ until: '2026-11-12T08:00:00Z', reason: 'graph_rate_limited' }) })
    expect(await (await instance()).metaRecentlyPaused()).toBe(false)
  })

  it('shows the retry time in Mauritius time', async () => {
    const { pauseLabel } = await instance()
    expect(pauseLabel(Date.parse('2026-11-15T17:45:00Z'))).toBe('21:45')
  })
})
