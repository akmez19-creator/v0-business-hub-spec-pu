import { DEFAULT_FILTERS, parseAdvertiserFilters, parseFilters } from '../../../lib/ad-intelligence/filters'
import type { AdRecord, AdvertiserDirectory, AdvertiserRow, IntelligenceDashboard, IntelligenceFilters, ObservationHistoryPage } from '../../../lib/ad-intelligence/types'

const observedAt = '2026-09-26T08:00:00.000Z'

const ads: AdRecord[] = Array.from({ length: 26 }, (_, index) => ({
  ad_id: String(90000000 + index), page_id: index % 2 ? '91000002' : '91000001',
  page_name: index % 2 ? 'UI fixture · Professional services' : 'UI fixture · Homeware',
  page_url: null, is_active: true, start_date: '2026-08-01T00:00:00.000Z', end_date: null,
  platforms: ['facebook', 'instagram'], copy: `Synthetic browser-test creative ${index + 1}. No provider or database has been contacted.`,
  headline: index % 2 ? `Consultation fixture ${index + 1}` : `Kitchen fixture ${index + 1}`,
  cta: 'LEARN_MORE', destination_url: 'https://example.com/', destination_domain: 'example.com', media: [], cards: [],
  category: index % 2 ? 'Professional services' : 'Home & kitchen', category_evidence: [index % 2 ? 'consultation' : 'kitchen'],
  product_label: index % 2 ? 'Consultation' : 'Kitchen fixture', product_tokens: [index % 2 ? 'consultation' : 'kitchen'],
  ecommerce: index % 2 === 0, ecommerce_evidence: index % 2 ? [] : ['Explicit price'],
  price_mur: index % 2 ? null : 500, price_text: index % 2 ? null : 'MUR 500', offer: null,
  creative_hash: `test-creative-${index}`, collation_id: null, source_url: `https://www.facebook.com/ads/library/?id=${90000000 + index}`,
  page_active_ads: 13, page_stale_ads: 0, first_seen: observedAt, last_seen: observedAt,
  last_active_seen: observedAt, days_since_start: 56, freshness: 'recent',
}))

export function fixtureDashboard(filters: IntelligenceFilters = DEFAULT_FILTERS, empty = false): IntelligenceDashboard {
  const all = empty ? [] : ads.filter(ad => !filters.ecommerce || ad.ecommerce)
  let matching = all.filter(ad => (!filters.keyword || `${ad.headline} ${ad.copy} ${ad.page_name}`.toLowerCase().includes(filters.keyword.toLowerCase()))
    && (!filters.advertiser || `${ad.page_name} ${ad.page_id}`.toLowerCase().includes(filters.advertiser.toLowerCase()))
    && (!filters.category || ad.category === filters.category)
    && (!filters.status || filters.status === 'all' || filters.status === 'active')
    && (filters.minPrice === undefined || (ad.price_mur !== null && ad.price_mur >= filters.minPrice))
    && (filters.maxPrice === undefined || (ad.price_mur !== null && ad.price_mur <= filters.maxPrice)))
  if (filters.sort === 'oldest') matching = matching.toReversed()
  const page = filters.page ?? 1
  const pageSize = filters.pageSize ?? 24
  return {
    configured: false, missing: ['APIFY_API_TOKEN', 'AD_INTELLIGENCE_COLLECTION_APPROVED'], enabled: false,
    ads: matching.slice((page - 1) * pageSize, page * pageSize), total: matching.length, page, pageSize,
    overview: {
      activeAds: all.length, advertisers: new Set(all.map(ad => ad.page_id)).size, newAds7d: all.length, staleAds: 0, unknownAds: 0,
      latestObservation: empty ? null : observedAt,
      categories: [...new Set(all.map(ad => ad.category))].map(category => ({ category, count: all.filter(ad => ad.category === category).length })),
      activity: [], patterns: [], longestRunning: all.slice(0, 3).map(ad => ({ ad_id: ad.ad_id, page_name: ad.page_name, headline: ad.headline, start_date: ad.start_date!, days: ad.days_since_start!, last_seen: ad.last_seen })),
      newAds: all.slice(0, 3).map(ad => ({ ad_id: ad.ad_id, page_name: ad.page_name, headline: ad.headline, first_seen: ad.first_seen })),
    },
    similarity: [{ baseline: 'MBM', pageId: '92000001', available: false, rows: [] }, { baseline: 'DBM', pageId: '92000002', available: false, rows: [] }],
    coverage: { scopes: 0, due: 0, completed: 0, partial: 0, failed: 0, uncertain: 0, open: 0, latestRun: null, reservedToday: 0, heldReservations: 0, runs: [] },
    collection: { mode: 'test', approved: false, recurringApproved: false, maxAdsPerRun: 50, maxRunUsd: 0.5, dailyBudgetUsd: 0.5, timeoutSeconds: 300 },
  }
}

export function fixtureResponse(url: URL, mode: string): Response {
  if (url.pathname === '/api/ad-intelligence/history') {
    const ad = ads.find(item => item.ad_id === url.searchParams.get('adId'))
    const history: ObservationHistoryPage = {
      observations: ad ? [
        { observed_at: observedAt, run_id: 'fixture-current', data: ad },
        { observed_at: '2026-09-25T08:00:00.000Z', run_id: 'fixture-previous', data: { ...ad, price_text: 'MUR 600', price_mur: 600 } },
      ] : [], page: 1, pageSize: 20, total: ad ? 2 : 0,
    }
    return Response.json(history)
  }
  if (url.pathname === '/api/ad-intelligence/advertisers') {
    const filters = parseAdvertiserFilters(url.searchParams)
    const rows: AdvertiserRow[] = mode === 'empty' ? [] : Array.from({ length: 340 }, (_, index) => {
      const ecommerce = index % 3 !== 1
      return {
        // Rows 003 and 004 (visible under the default filters) share page ids with the fixture ads so the detail drawer has something to list.
        page_id: index === 2 || index === 3 ? `9100000${index - 1}` : String(93000000 + index), page_name: `Fixture seller ${String(index + 1).padStart(3, '0')}`, page_url: null,
        total_ads: 2 + (index % 9), active_ads: index % 7 === 0 ? 0 : 1 + (index % 6), ecommerce_ads: ecommerce ? 1 + (index % 4) : 0,
        unknown_ads: 0, new_ads_7d: index % 4, min_price: ecommerce ? 250 + index : null, max_price: ecommerce ? 990 + index : null,
        newest_start: '2026-09-01', first_seen: observedAt, last_seen: observedAt,
        categories: [index % 2 ? 'Home & kitchen' : 'Beauty & personal care'], domains: ecommerce ? ['example.mu'] : [],
        evidence: ecommerce ? ['free delivery', 'shop now'] : [], platforms: ['facebook', 'instagram'],
      }
    }).filter(row => (!filters.ecommerce || row.ecommerce_ads > 0) && (filters.status === 'all' || row.active_ads > 0)
      && (!filters.keyword || `${row.page_name} ${row.page_id}`.toLowerCase().includes(filters.keyword.toLowerCase())))
    const page = filters.page ?? 1
    const pageSize = filters.pageSize ?? 200
    const directory: AdvertiserDirectory = {
      advertisers: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize,
      summary: { pages: 340, activePages: 291, ecommercePages: 227, latestObservation: mode === 'empty' ? null : observedAt },
    }
    return Response.json(directory)
  }
  if (url.pathname === '/api/ad-intelligence') {
    if (mode === 'error') return Response.json({ error: 'Synthetic saved-data failure' }, { status: 503 })
    return Response.json(fixtureDashboard(parseFilters(url.searchParams), mode === 'empty'))
  }
  return Response.json({ error: 'External and mutation requests are disabled in this fixture.' }, { status: 403 })
}
