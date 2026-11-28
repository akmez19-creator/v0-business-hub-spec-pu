import type { CollectionMode, IntelligenceDashboard } from './types'

export const APIFY_ACTOR_ID = 'JJghSZmShuco4j9gJ'
export const APIFY_ACTOR_NAME = 'apify/facebook-ads-scraper'

// Matched to the current page_logos records and owned-channel contracts, not inferred from ad copy.
export const VERIFIED_BASELINES = {
  MBM: { pageId: '308584892331429', name: 'Made By Moris' },
  DBM: { pageId: '471644012696537', name: 'Destockage By Moris' },
} as const

export interface IntelligenceConfig {
  configured: boolean
  missing: string[]
  enabled: boolean
  approved: boolean
  recurringApproved: boolean
  mode: CollectionMode
  token: string
  actorId: string
  maxAdsPerRun: number
  maxTotalChargeUsd: number
  dailyBudgetUsd: number
  timeoutSeconds: number
  refreshHours: number
  leaseSeconds: number
  mbmPageId: string
  dbmPageId: string
}

function numberSetting(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number, missing: string[], integer = false) {
  const value = env[key]?.trim()
  if (!value) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) {
    missing.push(`${key} (invalid limit)`)
    return fallback
  }
  return parsed
}

/** Server configuration contains a secret. Only publicConfiguration may cross into the UI. */
export function getConfiguration(env: NodeJS.ProcessEnv = process.env): IntelligenceConfig {
  const missing = ['APIFY_API_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_SUPABASE_URL', 'CRON_SECRET'].filter(key => !env[key]?.trim())
  if (env.CRON_SECRET && env.CRON_SECRET.length < 32) missing.push('CRON_SECRET (at least 32 characters)')
  const approved = env.AD_INTELLIGENCE_COLLECTION_APPROVED === 'true'
  const recurringApproved = env.AD_INTELLIGENCE_RECURRING_APPROVED === 'true'
  if (!approved) missing.push('AD_INTELLIGENCE_COLLECTION_APPROVED')
  const maxTotalChargeUsd = numberSetting(env, 'AD_INTELLIGENCE_MAX_RUN_USD', 0.5, 0.01, 20, missing)
  const dailyBudgetUsd = numberSetting(env, 'AD_INTELLIGENCE_DAILY_BUDGET_USD', 0.5, 0.01, 100, missing)
  const maxAdsPerRun = numberSetting(env, 'AD_INTELLIGENCE_MAX_ADS_PER_RUN', 50, 1, 10_000, missing, true)
  const timeoutSeconds = numberSetting(env, 'AD_INTELLIGENCE_TIMEOUT_SECONDS', 300, 30, 900, missing, true)
  const refreshHours = numberSetting(env, 'AD_INTELLIGENCE_REFRESH_HOURS', 24, 1, 168, missing, true)
  if (dailyBudgetUsd < maxTotalChargeUsd) missing.push('AD_INTELLIGENCE_DAILY_BUDGET_USD (must cover one reservation)')
  return {
    configured: missing.length === 0, missing, enabled: env.AD_INTELLIGENCE_ENABLED === 'true',
    approved, recurringApproved, mode: recurringApproved ? 'recurring' : 'test',
    token: env.APIFY_API_TOKEN?.trim() ?? '', actorId: APIFY_ACTOR_ID,
    maxAdsPerRun: recurringApproved ? maxAdsPerRun : Math.min(maxAdsPerRun, 50),
    maxTotalChargeUsd: recurringApproved ? maxTotalChargeUsd : Math.min(maxTotalChargeUsd, 0.5),
    dailyBudgetUsd, timeoutSeconds: recurringApproved ? timeoutSeconds : Math.min(timeoutSeconds, 300),
    refreshHours, leaseSeconds: 120,
    mbmPageId: VERIFIED_BASELINES.MBM.pageId, dbmPageId: VERIFIED_BASELINES.DBM.pageId,
  }
}

export function publicConfiguration(config: IntelligenceConfig): Pick<IntelligenceDashboard, 'configured' | 'missing' | 'enabled' | 'collection'> {
  return {
    configured: config.configured, missing: config.missing, enabled: config.enabled,
    collection: {
      mode: config.mode, approved: config.approved, recurringApproved: config.recurringApproved,
      maxAdsPerRun: config.maxAdsPerRun, maxRunUsd: config.maxTotalChargeUsd,
      dailyBudgetUsd: config.dailyBudgetUsd, timeoutSeconds: config.timeoutSeconds,
    },
  }
}
