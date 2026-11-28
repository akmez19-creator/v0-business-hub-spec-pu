import type { AdvertiserFilters, IntelligenceFilters } from './types'

export class FilterError extends Error {}

/** The owner's normal question is "every ecommerce seller like us", so the ecommerce subset is the default view. */
export const DEFAULT_FILTERS: IntelligenceFilters = { status: 'active', sort: 'newest', page: 1, pageSize: 24, ecommerce: true }
export const DEFAULT_ADVERTISER_FILTERS: AdvertiserFilters = { status: 'active', sort: 'active', page: 1, pageSize: 200, ecommerce: true }
export const EXPLORER_PAGE_SIZES = [24, 48, 100, 200] as const
export const DIRECTORY_PAGE_SIZES = [100, 200, 500] as const

function parseEcommerce(params: URLSearchParams) {
  const ecommerce = params.get('ecommerce')
  if (ecommerce && !['true', 'false'].includes(ecommerce)) throw new FilterError('Invalid ecommerce filter.')
  return ecommerce !== 'false'
}

function parsePositiveInteger(params: URLSearchParams, key: string, limit: number, fallback: number) {
  const value = params.get(key)
  if (value === null || value === '') return fallback
  const num = Number(value)
  if (!/^\d+$/.test(value) || !Number.isInteger(num) || num < 1 || num > limit) throw new FilterError(`Invalid ${key}.`)
  return num
}

export function parseAdvertiserFilters(params: URLSearchParams): AdvertiserFilters {
  const result: AdvertiserFilters = {}
  for (const key of ['keyword', 'category'] as const) {
    const value = params.get(key)?.trim()
    if (value && (value.length > 200 || value.includes('\u0000'))) throw new FilterError(`Invalid ${key}.`)
    if (value) result[key] = value
  }
  const status = params.get('status')
  if (status && !['active', 'all'].includes(status)) throw new FilterError('Invalid status.')
  result.status = (status as AdvertiserFilters['status']) || 'active'
  const sort = params.get('sort')
  if (sort && !['active', 'ads', 'new', 'newest', 'last_seen', 'name'].includes(sort)) throw new FilterError('Invalid sort order.')
  result.sort = (sort as AdvertiserFilters['sort']) || 'active'
  result.ecommerce = parseEcommerce(params)
  result.page = parsePositiveInteger(params, 'page', 10_000, 1)
  result.pageSize = parsePositiveInteger(params, 'pageSize', 500, 200)
  return result
}

export function parseFilters(params: URLSearchParams): IntelligenceFilters {
  const result: IntelligenceFilters = {}
  for (const key of ['keyword', 'advertiser', 'category', 'platform', 'domain', 'offer'] as const) {
    const value = params.get(key)?.trim()
    if (value && (value.length > 200 || value.includes('\u0000'))) throw new FilterError(`Invalid ${key}.`)
    if (value) result[key] = value
  }
  for (const key of ['minPrice', 'maxPrice', 'minAge', 'maxAge', 'page', 'pageSize'] as const) {
    const value = params.get(key)
    if (value === null || value === '') continue
    const num = Number(value)
    const limit = key === 'pageSize' ? 200 : key === 'page' ? 10_000 : key.endsWith('Age') ? 100_000 : 1_000_000_000
    const integer = key === 'page' || key === 'pageSize' || key.endsWith('Age')
    const min = key === 'page' || key === 'pageSize' ? 1 : 0
    if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(num) || num < min || num > limit || (integer && !Number.isInteger(num))) {
      throw new FilterError(key.endsWith('Age') ? 'Age must be a whole number of days.' : `Invalid ${key}.`)
    }
    result[key] = num
  }
  for (const key of ['since', 'until'] as const) {
    const value = params.get(key)
    if (!value) continue
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new FilterError(`Invalid ${key} date.`)
    result[key] = value
  }
  if (result.since && result.until && result.since > result.until) throw new FilterError('Start date must precede end date.')
  if (result.minPrice !== undefined && result.maxPrice !== undefined && result.minPrice > result.maxPrice) throw new FilterError('Minimum price must not exceed maximum price.')
  if (result.minAge !== undefined && result.maxAge !== undefined && result.minAge > result.maxAge) throw new FilterError('Minimum age must not exceed maximum age.')
  const status = params.get('status')
  if (status && !['active', 'inactive', 'unknown', 'all'].includes(status)) throw new FilterError('Invalid status.')
  result.status = (status as IntelligenceFilters['status']) || 'active'
  const sort = params.get('sort')
  if (sort && !['newest', 'oldest', 'last_seen'].includes(sort)) throw new FilterError('Invalid sort order.')
  result.sort = (sort as IntelligenceFilters['sort']) || 'newest'
  result.ecommerce = parseEcommerce(params)
  result.page ??= 1
  result.pageSize ??= 24
  return result
}

/** `ecommerce=false` must survive the round trip because the default is the ecommerce subset. */
export function filterParams(filters: IntelligenceFilters | AdvertiserFilters) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (key === 'ecommerce') { if (value === false) params.set(key, 'false'); continue }
    if (value !== undefined && value !== '' && value !== false) params.set(key, String(value))
  }
  return params
}
