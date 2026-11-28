import { intelligenceDatabase } from './access'
import { publicConfiguration, type IntelligenceConfig } from './config'
import { collectionScopes } from './discovery'
import { IntelligenceAccessError } from './guards'
import type { ClaimResult, CollectionStore, TransitionOperation } from './ingestion'
import type { AdvertiserDirectory, AdvertiserFilters, IntelligenceDashboard, IntelligenceFilters, ObservationHistoryPage } from './types'

async function rpc<T>(name: string, args: Record<string, unknown>, deadlineAt = Date.now() + 10_000): Promise<T> {
  const remaining = Math.min(10_000, deadlineAt - Date.now())
  if (remaining <= 0) throw new IntelligenceAccessError(503, 'The collection checkpoint time budget expired. Retry its saved state.')
  const { data, error } = await intelligenceDatabase().rpc(name, args).abortSignal(AbortSignal.timeout(remaining))
  if (error || data === null) throw new IntelligenceAccessError(503, 'Saved Ad Intelligence data is temporarily unavailable. No empty result has been substituted.')
  return data as T
}

export async function loadDashboard(filters: IntelligenceFilters, config: IntelligenceConfig): Promise<IntelligenceDashboard> {
  const saved = await rpc<Omit<IntelligenceDashboard, 'configured' | 'missing' | 'enabled' | 'collection'>>('ad_intelligence_dashboard', {
    p_filters: filters, p_baselines: { MBM: config.mbmPageId, DBM: config.dbmPageId },
  })
  return { ...saved, ...publicConfiguration(config) }
}

export function loadAdvertisers(filters: AdvertiserFilters) {
  return rpc<AdvertiserDirectory>('ad_intelligence_advertisers', { p_filters: filters })
}

export function loadHistory(adId: string, page: number, pageSize: number) {
  return rpc<ObservationHistoryPage>('ad_intelligence_history', { p_ad_id: adId, p_page: page, p_page_size: pageSize })
}

export { collectionScopes }

export function createCollectionStore(): CollectionStore {
  return {
    claim(config, deadlineAt) {
      return rpc<ClaimResult>('ad_intelligence_claim', {
        p_scopes: collectionScopes(config), p_reserve: config.maxTotalChargeUsd, p_daily: config.dailyBudgetUsd,
        p_max_results: config.maxAdsPerRun, p_lease_seconds: config.leaseSeconds,
        p_timeout_seconds: config.timeoutSeconds, p_mode: config.mode,
      }, deadlineAt)
    },
    async transition(id: string, lease: string, operation: TransitionOperation, payload: Record<string, unknown>, deadlineAt: number) {
      const result = await rpc<{ owned: boolean }>('ad_intelligence_transition', {
        p_id: id, p_lease: lease, p_operation: operation, p_payload: payload,
      }, deadlineAt)
      return result.owned === true
    },
  }
}
