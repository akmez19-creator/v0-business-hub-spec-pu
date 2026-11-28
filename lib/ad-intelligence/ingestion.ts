import type { IntelligenceConfig } from './config'
import { normalizeAd } from './normalize'
import { getDatasetPage, getRun, inspectDatasetCompleteness, ProviderError, startRun, type ProviderConfiguration } from './provider'
import type { CollectionMode, NormalizedAd } from './types'

export const COLLECTION_TICK_MS = 45_000
export interface ClaimedRun {
  id: string; mode: CollectionMode; status: 'reserved' | 'polling' | 'importing'
  lease_key: string; provider_run_id: string | null; dataset_id: string | null
  dataset_offset: number; max_results: number; reserved_usd: number; timeout_seconds: number
}
export type ClaimResult = {
  run: ClaimedRun
  scope: { scope_id: string; kind: 'search' | 'page'; source_url: string; page_id: string | null }
} | { status: 'budget' | 'busy' | 'idle' | 'test_exists'; message: string }
export type TransitionOperation = 'submitted' | 'ready' | 'release' | 'retry' | 'uncertain' | 'failed' | 'commit'
/** The provider says the run or dataset no longer exists (or the request itself is malformed). No retry can fix it. */
const PERMANENT_READ_STATUSES = new Set([400, 404, 410])
export function isPermanentReadError(error: unknown) {
  return error instanceof ProviderError && error.status !== null && PERMANENT_READ_STATUSES.has(error.status)
}
export interface CollectionStore {
  claim(config: IntelligenceConfig, deadlineAt: number): Promise<ClaimResult>
  transition(id: string, lease: string, operation: TransitionOperation, payload: Record<string, unknown>, deadlineAt: number): Promise<boolean>
}
export interface CollectionProvider {
  startRun: typeof startRun
  getRun: typeof getRun
  getDatasetPage: typeof getDatasetPage
}
export interface CollectionResult { status: string; message: string }
const defaultProvider: CollectionProvider = { startRun, getRun, getDatasetPage }

export async function runCollectionTick(config: IntelligenceConfig, store: CollectionStore, provider: CollectionProvider = defaultProvider): Promise<CollectionResult> {
  if (!config.enabled || !config.configured || !config.approved) return { status: 'disabled', message: 'Collection is paused. No provider request or budget reservation was made.' }
  const deadlineAt = Date.now() + COLLECTION_TICK_MS
  const claimed = await store.claim(config, deadlineAt)
  if (!('run' in claimed)) return claimed
  const { run, scope } = claimed
  const providerConfig: ProviderConfiguration = {
    token: config.token, actorId: config.actorId, deadlineAt: deadlineAt - 10_000,
    resultsLimit: run.max_results, maxChargeUsd: Number(run.reserved_usd), timeoutSecs: run.timeout_seconds,
  }
  const save = async (operation: TransitionOperation, payload: Record<string, unknown> = {}) => {
    const owned = await store.transition(run.id, run.lease_key, operation, payload, deadlineAt)
    if (!owned) throw new Error('Collection lease changed. Check the saved run before retrying.')
  }

  if (run.status === 'reserved') {
    let launched
    try { launched = await provider.startRun(scope.source_url, providerConfig) }
    catch {
      // Even a rejected POST is quarantined: no second submission is automatic.
      await save('uncertain', { error: 'Launch outcome is not confirmed. Reconcile the provider run before resolving this reservation.' })
      return { status: 'uncertain', message: 'The launch could not be confirmed. Its budget remains reserved; no automatic relaunch will occur.' }
    }
    await save('submitted', { providerRunId: launched.id, datasetId: launched.datasetId })
    return { status: 'submitted', message: 'The provider run ID is saved. A later step will poll this same run; no synchronous collection is waiting here.' }
  }

  if (run.status === 'polling') {
    if (!run.provider_run_id) {
      await save('failed', { error: 'Saved run has no provider identity. Manual reconciliation is required.' })
      return { status: 'failed', message: 'The saved run needs manual reconciliation. No replacement was launched.' }
    }
    let observed
    try { observed = await provider.getRun(run.provider_run_id, providerConfig) }
    catch (error) {
      if (isPermanentReadError(error)) {
        await save('failed', { error: 'The provider no longer reports this run. Its saved identity and reservation are kept for reconciliation.' })
        return { status: 'failed', message: 'The provider no longer has this run. Nothing was imported and no replacement was launched.' }
      }
      await save('retry', { error: 'Provider status was unavailable.' })
      return { status: 'retry', message: 'Provider status was unavailable. The same run is retried with backoff and quarantined after repeated failures.' }
    }
    if (observed.id !== run.provider_run_id || run.dataset_id && observed.datasetId !== run.dataset_id) {
      await save('failed', { error: 'Provider identity does not match the saved run.' })
      return { status: 'failed', message: 'Provider identity changed. Nothing was imported; reconcile the saved run.' }
    }
    if (!observed.terminal) {
      await save('release')
      return { status: 'polling', message: 'The existing provider run is still working. Its ID is saved for the next step.' }
    }
    if (observed.status !== 'SUCCEEDED' || !observed.datasetId) {
      await save('failed', { error: 'The provider run did not finish successfully with an importable dataset.' })
      return { status: 'failed', message: 'The provider run failed or timed out. No ads were inferred inactive and no automatic retry was launched.' }
    }
    await save('ready', { datasetId: observed.datasetId })
    return { status: 'ready', message: 'The completed dataset is saved. Import starts on a separate bounded step.' }
  }

  if (!run.dataset_id) {
    await save('failed', { error: 'Saved importing run has no dataset identity.' })
    return { status: 'failed', message: 'The import checkpoint needs reconciliation. No replacement run was launched.' }
  }
  const remaining = run.max_results - run.dataset_offset
  if (remaining <= 0) {
    await save('commit', { offset: run.dataset_offset, nextOffset: run.dataset_offset, ads: [], rejected: 0, finished: true, explicitIncomplete: true, refreshHours: config.refreshHours })
    return { status: 'partial', message: 'The saved result cap was reached. This run cannot certify a comparable full-page count.' }
  }
  let batch
  try { batch = await provider.getDatasetPage(run.dataset_id, run.dataset_offset, providerConfig, Math.min(500, remaining)) }
  catch (error) {
    if (isPermanentReadError(error)) {
      await save('failed', { error: 'The provider no longer serves this dataset. Imported observations and the saved offset are kept.' })
      return { status: 'failed', message: 'The dataset is no longer available. Already imported observations are kept; no replacement was launched.' }
    }
    await save('retry', { error: 'The dataset read was unavailable.' })
    return { status: 'retry', message: 'The dataset read was unavailable. Its saved offset has not advanced; it is retried with backoff and quarantined after repeated failures.' }
  }
  const completeness = inspectDatasetCompleteness(batch.items)
  const ads = batch.items.map(item => normalizeAd(item, scope.source_url)).filter((item): item is NormalizedAd => item !== null)
  const finished = !batch.hasMore || batch.nextOffset >= run.max_results
  await save('commit', {
    offset: run.dataset_offset, nextOffset: batch.nextOffset, ads, rejected: batch.items.length - ads.length,
    explicitComplete: completeness.explicitComplete,
    explicitIncomplete: completeness.explicitIncomplete || completeness.errors > 0 || batch.hasMore && batch.nextOffset >= run.max_results,
    finished, refreshHours: config.refreshHours,
  })
  return { status: finished ? 'imported' : 'importing', message: finished
    ? 'Observations and the final checkpoint are saved. Collection health shows whether completeness was actually established.'
    : 'One bounded batch and its offset are saved atomically. The next step resumes at that offset.' }
}
