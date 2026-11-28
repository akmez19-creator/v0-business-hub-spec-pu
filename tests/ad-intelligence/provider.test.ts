import { afterEach, describe, expect, it, vi } from 'vitest'
import { APIFY_ACTOR_ID } from '../../lib/ad-intelligence/config'
import { buildPageUrl, buildSearchUrl } from '../../lib/ad-intelligence/discovery'
import { getDatasetPage, getRun, inspectDatasetCompleteness, PROVIDER_ATTEMPT_MS, PROVIDER_SEQUENCE_MS, startRun, type ProviderConfiguration } from '../../lib/ad-intelligence/provider'

const token = 'synthetic-provider-token-not-a-credential'
const payload = (extra: Record<string, unknown> = {}) => ({ data: { id: 'run_123', actId: APIFY_ACTOR_ID, status: 'SUCCEEDED', defaultDatasetId: 'dataset_123', ...extra } })
const config = (fetchImpl: typeof fetch): ProviderConfiguration => ({ token, fetchImpl })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('maintained actor and bounded launch contract', () => {
  it('submits exactly one MU active all-sector URL with the approved-test ceilings', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload({ status: 'RUNNING' })))
    const result = await startRun(buildSearchUrl('Mauritius'), config(fetcher))
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [input, init] = fetcher.mock.calls[0]
    const url = new URL(String(input))
    expect(url.pathname).toBe(`/v2/actors/${APIFY_ACTOR_ID}/runs`)
    expect(Object.fromEntries(url.searchParams)).toEqual({ maxTotalChargeUsd: '0.5', timeout: '300', restartOnError: 'false', waitForFinish: '0' })
    expect(String(input)).not.toContain(token)
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store', headers: { Authorization: `Bearer ${token}` } })
    expect(JSON.parse(String(init?.body))).toEqual({ startUrls: [{ url: buildSearchUrl('Mauritius') }], resultsLimit: 50, activeStatus: 'active', onlyTotal: false, includeAboutPage: false, isDetailsPerAd: false, enrichWithEcommerceData: false })
    expect(result).toMatchObject({ id: 'run_123', datasetId: 'dataset_123', terminal: false })
  })
  it('keeps explicit all-status page observations in the MU URL', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload()))
    await startRun(buildPageUrl('123456789'), config(fetcher))
    const url = new URL(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).startUrls[0].url)
    expect(url.searchParams.get('active_status')).toBe('all')
    expect(url.searchParams.get('country')).toBe('MU')
    expect(url.searchParams.get('view_all_page_id')).toBe('123456789')
  })
  it.each(['http://www.facebook.com/ads/library/?country=MU&ad_type=all', 'https://evil.com/ads/library/?country=MU&ad_type=all', buildSearchUrl('Mauritius').replace('country=MU', 'country=US'), buildSearchUrl('Mauritius').replace('active_status=active', 'active_status=all')])('rejects an out-of-contract scope before fetching: %s', async url => {
    const fetcher = vi.fn<typeof fetch>()
    await expect(startRun(url, config(fetcher))).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each([{ resultsLimit: 1.5 }, { resultsLimit: 10_001 }, { maxChargeUsd: 0 }, { timeoutSecs: 301.2 }, { actorId: 'unmaintained/actor' }])('rejects invalid launch limits or actor identity: %j', async overrides => {
    const fetcher = vi.fn<typeof fetch>()
    await expect(startRun(buildSearchUrl('Mauritius'), { ...config(fetcher), ...overrides })).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each([400, 429, 500])('never retries HTTP %s launch failures or propagates provider error bodies', async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(`private ${token}`, { status }))
    await expect(startRun(buildSearchUrl('Mauritius'), config(fetcher))).rejects.toMatchObject({ ambiguous: true, status, message: `Provider request failed (HTTP ${status}).` })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('quarantines malformed launch responses instead of resubmitting', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: { id: 'run_123', status: 'NEW_UNKNOWN_STATUS' } }))
    await expect(startRun(buildSearchUrl('Mauritius'), config(fetcher))).rejects.toMatchObject({ ambiguous: true })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('read retry, identity and total time budget', () => {
  it('retries transient GETs but never POSTs', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json(payload()))
    expect((await getRun('run_123', config(fetcher))).terminal).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('does not retry a definitive unauthorized GET', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 }))
    await expect(getRun('run_123', config(fetcher))).rejects.toMatchObject({ status: 401, ambiguous: false })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it.each([{ id: 'different_run' }, { actId: 'different_actor' }])('rejects mismatched saved identities: %j', async extra => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload(extra)))
    await expect(getRun('run_123', config(fetcher))).rejects.toThrow(/different/)
  })
  it('caps stalled reads at three seven-second attempts inside one 25-second sequence', async () => {
    vi.useFakeTimers()
    const start = Date.now()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), ms)
      return controller.signal
    })
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })
    }))
    const rejected = expect(getRun('run_123', config(fetcher))).rejects.toMatchObject({ ambiguous: false })
    await vi.advanceTimersByTimeAsync(21_750)
    await rejected
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([PROVIDER_ATTEMPT_MS, PROVIDER_ATTEMPT_MS, PROVIDER_ATTEMPT_MS])
    expect(Date.now() - start).toBeLessThan(PROVIDER_SEQUENCE_MS)
  })
  it('never fetches once the shared tick deadline has expired', async () => {
    const fetcher = vi.fn<typeof fetch>()
    await expect(getRun('run_123', { ...config(fetcher), deadlineAt: Date.now() - 1 })).rejects.toThrow(/time budget/)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('bounds response bodies even when Content-Length is missing', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(12 * 1024 * 1024 + 1)))
    await expect(startRun(buildSearchUrl('Mauritius'), config(fetcher))).rejects.toMatchObject({ ambiguous: true })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('dataset offsets and conservative completeness', () => {
  it('uses uncleaned pages and honors reported totals over short batches', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json([{}], { headers: { 'x-apify-pagination-total': '10', 'x-apify-pagination-offset': '5', 'x-apify-pagination-count': '1' } }))
    expect(await getDatasetPage('dataset_123', 5, config(fetcher), 2)).toEqual({ items: [{}], offset: 5, limit: 2, total: 10, nextOffset: 6, hasMore: true })
    const url = new URL(String(fetcher.mock.calls[0][0]))
    expect(Object.fromEntries(url.searchParams)).toEqual({ format: 'json', offset: '5', limit: '2' })
  })
  it('requires another page after a full batch with no total header', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json([{}]))
    expect((await getDatasetPage('dataset_123', 0, config(fetcher), 1)).hasMore).toBe(true)
  })
  it.each([['x-apify-pagination-offset', '2'], ['x-apify-pagination-count', '9'], ['x-apify-pagination-total', '0']])('rejects inconsistent pagination header %s=%s', async (header, value) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json([{}], { headers: { [header]: value } }))
    await expect(getDatasetPage('dataset_123', 0, config(fetcher))).rejects.toThrow(/pagination|size/)
  })
  it('does not advance over an empty page before the reported end', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json([], { headers: { 'x-apify-pagination-total': '2' } }))
    await expect(getDatasetPage('dataset_123', 0, config(fetcher))).rejects.toThrow(/empty before/)
  })
  it('requires explicit completeness without errors or contradictory flags', () => {
    expect(inspectDatasetCompleteness([{}]).explicitComplete).toBe(false)
    expect(inspectDatasetCompleteness([{ isResultComplete: true }]).explicitComplete).toBe(true)
    expect(inspectDatasetCompleteness([{ isResultComplete: true }, { is_result_complete: false }])).toMatchObject({ explicitComplete: false, explicitIncomplete: true })
    expect(inspectDatasetCompleteness([{ isResultComplete: true, errorDescription: 'partial' }])).toMatchObject({ explicitComplete: false, errors: 1 })
  })
})
