import { describe, expect, it } from 'vitest'
import { APIFY_ACTOR_ID, getConfiguration, publicConfiguration, VERIFIED_BASELINES } from '../../lib/ad-intelligence/config'
import { buildPageUrl, buildSearchUrl, collectionScopes, DISCOVERY_QUERIES, ECOMMERCE_QUERIES } from '../../lib/ad-intelligence/discovery'
import { DEFAULT_FILTERS, FilterError, filterParams, parseAdvertiserFilters, parseFilters } from '../../lib/ad-intelligence/filters'

const configuredEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'test', APIFY_API_TOKEN: 'synthetic-secret-not-a-credential', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
  NEXT_PUBLIC_SUPABASE_URL: 'https://test-project.supabase.co', CRON_SECRET: 'synthetic-cron-secret-at-least-32-characters',
  AD_INTELLIGENCE_COLLECTION_APPROVED: 'true', AD_INTELLIGENCE_ENABLED: 'true',
}

describe('fail-closed configuration and disclosed budgets', () => {
  it('defaults to disabled, unapproved, one-off test mode', () => {
    expect(getConfiguration({ NODE_ENV: 'test' })).toMatchObject({ enabled: false, configured: false, approved: false, recurringApproved: false, mode: 'test', actorId: APIFY_ACTOR_ID, maxAdsPerRun: 50, maxTotalChargeUsd: 0.5, dailyBudgetUsd: 0.5, timeoutSeconds: 300 })
  })
  it('does not equate credential readiness with enabling collection or recurring spend', () => {
    const env = { ...configuredEnv, AD_INTELLIGENCE_ENABLED: 'false' }
    expect(getConfiguration(env)).toMatchObject({ configured: true, enabled: false, recurringApproved: false, mode: 'test' })
  })
  it('caps tests at 50 results, $0.50 and 300 seconds even with larger configured limits', () => {
    expect(getConfiguration({ ...configuredEnv, AD_INTELLIGENCE_MAX_ADS_PER_RUN: '1000', AD_INTELLIGENCE_MAX_RUN_USD: '2', AD_INTELLIGENCE_DAILY_BUDGET_USD: '5', AD_INTELLIGENCE_TIMEOUT_SECONDS: '600' })).toMatchObject({ maxAdsPerRun: 50, maxTotalChargeUsd: 0.5, timeoutSeconds: 300, mode: 'test' })
  })
  it.each([{ AD_INTELLIGENCE_MAX_ADS_PER_RUN: '1.5' }, { AD_INTELLIGENCE_MAX_RUN_USD: 'garbage' }, { AD_INTELLIGENCE_TIMEOUT_SECONDS: '10000' }, { AD_INTELLIGENCE_DAILY_BUDGET_USD: '0.1' }, { CRON_SECRET: 'short' }])('fails closed on invalid configuration: %j', extra => {
    expect(getConfiguration({ ...configuredEnv, ...extra }).configured).toBe(false)
  })
  it('never serializes provider or database credentials to the dashboard', () => {
    const publicData = publicConfiguration(getConfiguration(configuredEnv))
    expect(publicData).not.toHaveProperty('token')
    expect(JSON.stringify(publicData)).not.toContain('synthetic-secret')
    expect(JSON.stringify(publicData)).not.toContain('synthetic-service-key')
  })
  it('uses verified owned page IDs rather than environment or caption guesses', () => {
    const config = getConfiguration({ ...configuredEnv, AD_INTELLIGENCE_MBM_PAGE_ID: '99999', AD_INTELLIGENCE_DBM_PAGE_ID: '99999' })
    expect(config.mbmPageId).toBe(VERIFIED_BASELINES.MBM.pageId)
    expect(config.dbmPageId).toBe(VERIFIED_BASELINES.DBM.pageId)
  })
})

describe('all-sector MU discovery', () => {
  it('includes non-retail sectors and keeps every keyword scope in MU', () => {
    expect(new Set(DISCOVERY_QUERIES.map(item => item.category)).size).toBeGreaterThan(10)
    for (const query of DISCOVERY_QUERIES) {
      const url = new URL(buildSearchUrl(query.keyword))
      expect(url.searchParams.get('country')).toBe('MU')
      expect(url.searchParams.get('ad_type')).toBe('all')
      expect(url.searchParams.get('active_status')).toBe('active')
    }
    expect(new URL(buildPageUrl('12345')).searchParams.get('active_status')).toBe('all')
  })
  it('collects ecommerce seller wording first and stays under the 100-scope ceiling', () => {
    expect(ECOMMERCE_QUERIES.length).toBeGreaterThanOrEqual(20)
    expect(new Set(ECOMMERCE_QUERIES.map(item => item.key)).size).toBe(ECOMMERCE_QUERIES.length)
    for (const query of ECOMMERCE_QUERIES) {
      expect(query.key.startsWith('ecom:')).toBe(true)
      expect(new URL(buildSearchUrl(query.keyword)).searchParams.get('country')).toBe('MU')
    }
    const scopes = collectionScopes(getConfiguration({ ...configuredEnv, AD_INTELLIGENCE_RECURRING_APPROVED: 'true' }))
    expect(scopes.length).toBeLessThanOrEqual(100)
    expect(scopes[0].scope_id.startsWith('ecom:')).toBe(true)
    // Equal due dates are claimed in scope_id order, so ecommerce scopes must sort ahead of page: and search:.
    expect([...scopes.map(scope => scope.scope_id)].sort()[0].startsWith('ecom:')).toBe(true)
  })
  it('rejects unbounded or empty search input and nonnumeric page IDs', () => {
    expect(() => buildSearchUrl(' ')).toThrow()
    expect(() => buildSearchUrl('x'.repeat(201))).toThrow()
    expect(() => buildPageUrl('1&country=US')).toThrow()
  })
})

describe('server filter validation', () => {
  it.each(['minAge=1.5', 'maxAge=4.2', 'page=0', 'page=1.5', 'pageSize=201', 'minAge=-1', 'minAge=1e2', 'maxPrice=Infinity', 'since=2026-02-30', 'since=2026-09-26&until=2026-09-01', 'minAge=5&maxAge=4', 'minPrice=2&maxPrice=1', 'ecommerce=yes', 'status=deleted', 'sort=spend'])('returns validation errors for %s', query => {
    expect(() => parseFilters(new URLSearchParams(query))).toThrow()
  })
  it('allows decimal prices, integer ages, explicit inactive/unknown records and bounded pagination', () => {
    const filters = parseFilters(new URLSearchParams('minPrice=550.5&maxPrice=550.75&minAge=0&maxAge=15&page=2&pageSize=100&status=unknown&ecommerce=true'))
    expect(filters).toMatchObject({ minPrice: 550.5, maxPrice: 550.75, minAge: 0, maxAge: 15, page: 2, pageSize: 100, status: 'unknown', ecommerce: true })
    expect(parseFilters(filterParams(filters))).toEqual(filters)
  })
  it('defaults to active observations across all sectors', () => {
    expect(parseFilters(new URLSearchParams())).toEqual({ status: 'active', sort: 'newest', ecommerce: true, page: 1, pageSize: 24 })
    expect(parseFilters(new URLSearchParams('ecommerce=false')).ecommerce).toBe(false)
    expect(filterParams({ ...DEFAULT_FILTERS, ecommerce: false }).get('ecommerce')).toBe('false')
    expect(filterParams(DEFAULT_FILTERS).has('ecommerce')).toBe(false)
  })
  it('parses the advertiser directory filters with a 500-row ceiling', () => {
    expect(parseAdvertiserFilters(new URLSearchParams())).toEqual({ status: 'active', sort: 'active', ecommerce: true, page: 1, pageSize: 200 })
    expect(parseAdvertiserFilters(new URLSearchParams('keyword=moris&sort=name&status=all&pageSize=500&ecommerce=false'))).toMatchObject({ keyword: 'moris', sort: 'name', status: 'all', pageSize: 500, ecommerce: false })
    for (const query of ['pageSize=501', 'page=0', 'sort=spend', 'status=inactive', 'ecommerce=yes', `keyword=${'x'.repeat(201)}`]) {
      expect(() => parseAdvertiserFilters(new URLSearchParams(query))).toThrow(FilterError)
    }
  })
})
