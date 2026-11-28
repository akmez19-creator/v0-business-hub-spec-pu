import { publicConfiguration, type IntelligenceConfig } from './config'
import type { IntelligenceDashboard, IntelligenceFilters } from './types'

export function emptyDashboard(config: IntelligenceConfig, filters: IntelligenceFilters = {}): IntelligenceDashboard {
  return {
    ...publicConfiguration(config), ads: [], total: 0, page: filters.page ?? 1, pageSize: filters.pageSize ?? 24,
    overview: {
      activeAds: 0, advertisers: 0, newAds7d: 0, staleAds: 0, unknownAds: 0,
      latestObservation: null, categories: [], activity: [], patterns: [], longestRunning: [], newAds: [],
    },
    similarity: [
      { baseline: 'MBM', pageId: config.mbmPageId, available: false, rows: [] },
      { baseline: 'DBM', pageId: config.dbmPageId, available: false, rows: [] },
    ],
    coverage: {
      scopes: 0, due: 0, completed: 0, partial: 0, failed: 0, uncertain: 0, open: 0,
      latestRun: null, reservedToday: 0, heldReservations: 0, runs: [],
    },
  }
}
