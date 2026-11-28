import { describe, expect, it, vi } from 'vitest'
import { getConfiguration, type IntelligenceConfig } from '../../lib/ad-intelligence/config'
import { buildSearchUrl } from '../../lib/ad-intelligence/discovery'
import { COLLECTION_TICK_MS, isPermanentReadError, runCollectionTick, type ClaimedRun, type CollectionProvider, type CollectionStore } from '../../lib/ad-intelligence/ingestion'
import { ProviderError, type ProviderRun } from '../../lib/ad-intelligence/provider'

const ready: IntelligenceConfig = getConfiguration({ NODE_ENV: 'test', APIFY_API_TOKEN: 'synthetic-token', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service', NEXT_PUBLIC_SUPABASE_URL: 'https://test-project.supabase.co', CRON_SECRET: 'synthetic-cron-secret-at-least-32-characters', AD_INTELLIGENCE_ENABLED: 'true', AD_INTELLIGENCE_COLLECTION_APPROVED: 'true' })
const observedRun: ProviderRun = { id: 'provider-run', datasetId: 'dataset', status: 'SUCCEEDED', terminal: true, startedAt: null, finishedAt: null }
function setup(status: ClaimedRun['status'] = 'reserved', overrides: Partial<ClaimedRun> = {}) {
  const run: ClaimedRun = { id: 'saved-run', mode: 'test', status, lease_key: 'lease', provider_run_id: status === 'reserved' ? null : 'provider-run', dataset_id: 'dataset', dataset_offset: 0, max_results: 50, reserved_usd: 0.5, timeout_seconds: 300, ...overrides }
  const scope = { scope_id: 'test:mauritius', kind: 'search' as const, source_url: buildSearchUrl('Mauritius'), page_id: null }
  const store = { claim: vi.fn<CollectionStore['claim']>().mockResolvedValue({ run, scope }), transition: vi.fn<CollectionStore['transition']>().mockResolvedValue(true) }
  const provider = {
    startRun: vi.fn<CollectionProvider['startRun']>().mockResolvedValue({ ...observedRun, status: 'RUNNING', terminal: false }),
    getRun: vi.fn<CollectionProvider['getRun']>().mockResolvedValue(observedRun),
    getDatasetPage: vi.fn<CollectionProvider['getDatasetPage']>().mockResolvedValue({ items: [], offset: run.dataset_offset, nextOffset: run.dataset_offset, limit: 50, total: run.dataset_offset, hasMore: false }),
  }
  return { run, scope, store, provider }
}

describe('no spend without every explicit gate', () => {
  it.each([{ enabled: false }, { configured: false }, { approved: false }])('makes no reservation or provider call when %j', async gate => {
    const { store, provider } = setup()
    expect((await runCollectionTick({ ...ready, ...gate }, store, provider)).status).toBe('disabled')
    expect(store.claim).not.toHaveBeenCalled()
    expect(provider.startRun).not.toHaveBeenCalled()
  })
  it.each(['budget', 'busy', 'idle', 'test_exists'] as const)('does not launch when the atomic store returns %s', async status => {
    const { store, provider } = setup()
    store.claim.mockResolvedValue({ status, message: 'No launch allowed' })
    expect((await runCollectionTick(ready, store, provider)).status).toBe(status)
    expect(provider.startRun).not.toHaveBeenCalled()
  })
})

describe('durable launch, polling and import state boundaries', () => {
  it('saves run identity after one POST and never polls or imports in that step', async () => {
    const { store, provider } = setup()
    const before = Date.now()
    expect((await runCollectionTick(ready, store, provider)).status).toBe('submitted')
    expect(provider.startRun).toHaveBeenCalledTimes(1)
    expect(provider.getRun).not.toHaveBeenCalled()
    expect(provider.getDatasetPage).not.toHaveBeenCalled()
    expect(store.transition).toHaveBeenCalledWith('saved-run', 'lease', 'submitted', { providerRunId: 'provider-run', datasetId: 'dataset' }, expect.any(Number))
    const deadline = store.claim.mock.calls[0][1]
    expect(deadline - before).toBeLessThanOrEqual(COLLECTION_TICK_MS + 100)
    expect(provider.startRun.mock.calls[0][1]).toMatchObject({ deadlineAt: deadline - 10_000, resultsLimit: 50, maxChargeUsd: 0.5, timeoutSecs: 300 })
  })
  it('quarantines uncertain launches without leaking provider errors or retrying', async () => {
    const { store, provider } = setup()
    provider.startRun.mockRejectedValue(new Error('private token-bearing provider response'))
    expect((await runCollectionTick(ready, store, provider)).status).toBe('uncertain')
    expect(provider.startRun).toHaveBeenCalledTimes(1)
    expect(store.transition.mock.calls[0][2]).toBe('uncertain')
    expect(JSON.stringify(store.transition.mock.calls)).not.toContain('token-bearing')
  })
  it('does not repeat a provider launch if its checkpoint write loses the lease', async () => {
    const { store, provider } = setup()
    store.transition.mockResolvedValue(false)
    await expect(runCollectionTick(ready, store, provider)).rejects.toThrow(/lease changed/)
    expect(provider.startRun).toHaveBeenCalledTimes(1)
  })
  it('saves a ready dataset and imports only on a separate later tick', async () => {
    const { store, provider } = setup('polling')
    expect((await runCollectionTick(ready, store, provider)).status).toBe('ready')
    expect(provider.getRun).toHaveBeenCalledWith('provider-run', expect.any(Object))
    expect(provider.startRun).not.toHaveBeenCalled()
    expect(provider.getDatasetPage).not.toHaveBeenCalled()
    expect(store.transition.mock.calls[0].slice(2, 4)).toEqual(['ready', { datasetId: 'dataset' }])
  })
  it('releases a working run for later polling rather than relaunching it', async () => {
    const { store, provider } = setup('polling')
    provider.getRun.mockResolvedValue({ ...observedRun, status: 'RUNNING', terminal: false })
    expect((await runCollectionTick(ready, store, provider)).status).toBe('polling')
    expect(store.transition.mock.calls[0][2]).toBe('release')
    expect(provider.startRun).not.toHaveBeenCalled()
  })
  it.each([{ id: 'wrong-run' }, { datasetId: 'wrong-dataset' }, { status: 'FAILED' }])('fails closed on changed identity or unsuccessful completion: %j', async extra => {
    const { store, provider } = setup('polling')
    provider.getRun.mockResolvedValue({ ...observedRun, ...extra })
    expect((await runCollectionTick(ready, store, provider)).status).toBe('failed')
    expect(provider.getDatasetPage).not.toHaveBeenCalled()
    expect(provider.startRun).not.toHaveBeenCalled()
  })
  it('keeps the saved cursor on a failed dataset read and persists the retry', async () => {
    const { store, provider } = setup('importing', { dataset_offset: 20 })
    provider.getDatasetPage.mockRejectedValue(new Error('network unavailable'))
    expect((await runCollectionTick(ready, store, provider)).status).toBe('retry')
    expect(store.transition.mock.calls[0].slice(2, 4)).toEqual(['retry', { error: 'The dataset read was unavailable.' }])
    expect(JSON.stringify(store.transition.mock.calls)).not.toContain('network unavailable')
    expect(provider.getDatasetPage.mock.calls[0][1]).toBe(20)
    expect(provider.getDatasetPage.mock.calls[0][3]).toBe(30)
  })
  it('persists a retry rather than a plain release when polling fails transiently', async () => {
    const { store, provider } = setup('polling')
    provider.getRun.mockRejectedValue(new ProviderError('Provider request failed (HTTP 503).', 503, false))
    expect((await runCollectionTick(ready, store, provider)).status).toBe('retry')
    expect(store.transition.mock.calls[0][2]).toBe('retry')
    expect(provider.startRun).not.toHaveBeenCalled()
  })
  it.each([404, 410, 400])('fails closed immediately when the provider answers HTTP %i for a run', async status => {
    const { store, provider } = setup('polling')
    provider.getRun.mockRejectedValue(new ProviderError(`Provider request failed (HTTP ${status}).`, status, false))
    expect((await runCollectionTick(ready, store, provider)).status).toBe('failed')
    expect(store.transition.mock.calls[0][2]).toBe('failed')
    expect(provider.startRun).not.toHaveBeenCalled()
  })
  it('fails closed on a vanished dataset without advancing the cursor', async () => {
    const { store, provider } = setup('importing', { dataset_offset: 20 })
    provider.getDatasetPage.mockRejectedValue(new ProviderError('Provider request failed (HTTP 404).', 404, false))
    expect((await runCollectionTick(ready, store, provider)).status).toBe('failed')
    expect(store.transition.mock.calls[0][2]).toBe('failed')
    expect(isPermanentReadError(new ProviderError('x', 500, false))).toBe(false)
    expect(isPermanentReadError(new Error('x'))).toBe(false)
  })
  it('commits normalized observations and cursor together while flagging rejected rows', async () => {
    const { store, provider } = setup('importing')
    provider.getDatasetPage.mockResolvedValue({ items: [{ adArchiveId: '1', pageId: '2', isResultComplete: true }, { error: 'provider partial row' }], offset: 0, nextOffset: 2, total: 2, limit: 50, hasMore: false })
    expect((await runCollectionTick(ready, store, provider)).status).toBe('imported')
    expect(provider.getRun).not.toHaveBeenCalled()
    expect(store.transition.mock.calls[0][3]).toMatchObject({ offset: 0, nextOffset: 2, rejected: 1, explicitComplete: false, explicitIncomplete: true, finished: true })
    const ads = store.transition.mock.calls[0][3].ads as { is_active: boolean | null }[]
    expect(ads).toHaveLength(1)
    expect(ads[0].is_active).toBeNull()
  })
  it('finishes as incomplete at the result cap without fetching another page', async () => {
    const { store, provider } = setup('importing', { dataset_offset: 50 })
    expect((await runCollectionTick(ready, store, provider)).status).toBe('partial')
    expect(provider.getDatasetPage).not.toHaveBeenCalled()
    expect(store.transition.mock.calls[0][3]).toMatchObject({ offset: 50, nextOffset: 50, finished: true, explicitIncomplete: true })
  })
})
