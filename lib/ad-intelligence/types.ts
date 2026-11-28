export type AdState = 'active' | 'inactive' | 'unknown'
export type CollectionMode = 'test' | 'recurring'
export type CreativeMedia = { type: 'image' | 'video'; url: string; previewUrl?: string }
export type CreativeCard = { body: string; title: string; cta: string; link_url: string | null; media: CreativeMedia[] }

export interface NormalizedAd {
  ad_id: string
  page_id: string
  page_name: string
  page_url: string | null
  is_active: boolean | null
  start_date: string | null
  end_date: string | null
  platforms: string[]
  copy: string
  headline: string
  cta: string
  destination_url: string | null
  destination_domain: string | null
  media: CreativeMedia[]
  cards: CreativeCard[]
  category: string
  category_evidence: string[]
  product_label: string | null
  product_tokens: string[]
  ecommerce: boolean
  ecommerce_evidence: string[]
  price_mur: number | null
  price_text: string | null
  offer: string | null
  creative_hash: string
  collation_id: string | null
  source_url: string
}

export interface AdRecord extends NormalizedAd {
  page_active_ads: number
  page_stale_ads: number
  first_seen: string
  last_seen: string
  last_active_seen: string | null
  days_since_start: number | null
  freshness: 'recent' | 'stale'
}

export interface IntelligenceFilters {
  keyword?: string
  advertiser?: string
  category?: string
  platform?: string
  domain?: string
  minPrice?: number
  maxPrice?: number
  offer?: string
  ecommerce?: boolean
  since?: string
  until?: string
  minAge?: number
  maxAge?: number
  status?: AdState | 'all'
  sort?: 'newest' | 'oldest' | 'last_seen'
  page?: number
  pageSize?: number
}

export interface AdvertiserFilters {
  keyword?: string
  category?: string
  status?: 'active' | 'all'
  ecommerce?: boolean
  sort?: 'active' | 'ads' | 'new' | 'newest' | 'last_seen' | 'name'
  page?: number
  pageSize?: number
}

export interface AdvertiserRow {
  page_id: string
  page_name: string
  page_url: string | null
  total_ads: number
  active_ads: number
  ecommerce_ads: number
  unknown_ads: number
  new_ads_7d: number
  min_price: number | null
  max_price: number | null
  newest_start: string | null
  first_seen: string
  last_seen: string
  categories: string[]
  domains: string[]
  evidence: string[]
  platforms: string[]
}

export interface AdvertiserDirectory {
  advertisers: AdvertiserRow[]
  total: number
  page: number
  pageSize: number
  summary: { pages: number; activePages: number; ecommercePages: number; latestObservation: string | null }
}

export interface IntelligenceOverview {
  activeAds: number
  advertisers: number
  newAds7d: number
  staleAds: number
  unknownAds: number
  latestObservation: string | null
  categories: { category: string; count: number }[]
  activity: {
    page_id: string; page_name: string; current: number; previous: number; change: number
    observed_at: string; previous_observed_at: string
  }[]
  patterns: { label: string; kind: 'creative' | 'product'; ads: number; advertisers: number }[]
  longestRunning: { ad_id: string; page_name: string; headline: string; start_date: string; days: number; last_seen: string }[]
  newAds: { ad_id: string; page_name: string; headline: string; first_seen: string }[]
}

export interface SimilarityRow {
  page_id: string
  page_name: string
  active_ads: number
  last_seen: string
  score: number
  reasons: string[]
}

export interface CollectionRun {
  id: string
  label: string
  kind: 'search' | 'page'
  mode: CollectionMode
  status: 'reserved' | 'polling' | 'importing' | 'complete' | 'partial' | 'failed' | 'uncertain'
  created_at: string
  finished_at: string | null
  received: number
  rejected: number
  unknown_status: number
  dataset_offset: number
  reserved_usd: number
  attempts?: number
  error?: string | null
}

export interface IntelligenceDashboard {
  configured: boolean
  missing: string[]
  enabled: boolean
  ads: AdRecord[]
  total: number
  page: number
  pageSize: number
  overview: IntelligenceOverview
  similarity: { baseline: 'MBM' | 'DBM'; pageId: string; available: boolean; rows: SimilarityRow[] }[]
  coverage: {
    scopes: number; due: number; completed: number; partial: number; failed: number
    uncertain: number; open: number; latestRun: string | null; reservedToday: number
    heldReservations: number; runs: CollectionRun[]
  }
  collection: {
    mode: CollectionMode; approved: boolean; recurringApproved: boolean
    maxAdsPerRun: number; maxRunUsd: number; dailyBudgetUsd: number; timeoutSeconds: number
  }
}

export interface SavedObservation {
  observed_at: string
  run_id: string
  data: NormalizedAd
}

export interface ObservationHistoryPage {
  observations: SavedObservation[]
  page: number
  pageSize: number
  total: number
}
