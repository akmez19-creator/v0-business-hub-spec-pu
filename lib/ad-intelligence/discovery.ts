import type { IntelligenceConfig } from './config'

/**
 * The Ad Library has no "list every advertiser" query: each scope needs a search term.
 * These are the words Mauritian cash-on-delivery sellers put in their own ads (EN / FR / Kreol),
 * so together they approximate the ecommerce population that sells the way MBM and DBM do.
 * Scope ids sort before `page:` and `search:`, so on an equal due date they are collected first.
 */
export const ECOMMERCE_QUERIES = [
  ['cod', 'cash on delivery', 'Payment'], ['cod_fr', 'paiement à la livraison', 'Payment'],
  ['pay_delivery', 'payment on delivery', 'Payment'], ['juice', 'juice', 'Payment'], ['myt_money', 'my.t money', 'Payment'],
  ['free_delivery', 'free delivery', 'Delivery'], ['livraison_gratuite', 'livraison gratuite', 'Delivery'],
  ['home_delivery', 'home delivery', 'Delivery'], ['livraison_domicile', 'livraison à domicile', 'Delivery'],
  ['livraison_partout', 'livraison partout', 'Delivery'], ['livrezon', 'livrezon', 'Delivery'],
  ['around_island', 'delivery around the island', 'Delivery'], ['island_wide', 'island wide delivery', 'Delivery'],
  ['islandwide', 'islandwide', 'Delivery'], ['toute_ile', "livraison dans toute l'île", 'Delivery'],
  ['partout_ile', "partout dans l'île", 'Delivery'], ['delivery_available', 'delivery available', 'Delivery'],
  ['livraison_disponible', 'livraison disponible', 'Delivery'], ['pick_up', 'pick up', 'Delivery'],
  ['pickup', 'pickup available', 'Delivery'], ['delivery_pickup', 'delivery or pick up', 'Delivery'],
  ['order_now', 'order now', 'Ordering'], ['commander', 'commander', 'Ordering'], ['commandez', 'commandez', 'Ordering'],
  ['whatsapp', 'whatsapp', 'Ordering'], ['inbox', 'inbox', 'Ordering'], ['shop_now', 'shop now', 'Ordering'],
  ['buy_now', 'buy now', 'Ordering'], ['achetez', 'achetez', 'Ordering'],
  ['in_stock', 'in stock', 'Stock'], ['en_stock', 'en stock', 'Stock'], ['limited_stock', 'limited stock', 'Stock'],
  ['stock_limite', 'stock limité', 'Stock'], ['arrivage', 'arrivage', 'Stock'],
  ['prix', 'prix', 'Price'], ['price', 'price', 'Price'], ['offre', 'offre spéciale', 'Price'], ['kado', 'kado', 'Price'],
].map(([key, keyword, category]) => ({ key: `ecom:${key}`, keyword, category: `Ecommerce · ${category}` }))

/** Rotating discovery across sectors is an expanding sample, never a census. */
export const DISCOVERY_QUERIES = [
  ['mauritius', 'Mauritius', 'General'], ['maurice', 'Maurice', 'General'],
  ['rupees', 'Rs', 'General'], ['services', 'services', 'Professional services'],
  ['delivery', 'delivery', 'Retail'], ['livraison', 'livraison', 'Retail'],
  ['shopping', 'shopping', 'Retail'], ['promo', 'promotion', 'Retail'],
  ['property', 'property', 'Property'], ['immobilier', 'immobilier', 'Property'],
  ['rental', 'location maison', 'Property'], ['land', 'terrain', 'Property'],
  ['vehicles', 'car', 'Vehicles'], ['voiture', 'voiture', 'Vehicles'],
  ['hotel', 'hotel', 'Hospitality & travel'], ['voyage', 'voyage', 'Hospitality & travel'],
  ['restaurant', 'restaurant', 'Food & dining'], ['menu', 'menu', 'Food & dining'],
  ['banking', 'bank', 'Finance & insurance'], ['assurance', 'assurance', 'Finance & insurance'],
  ['courses', 'course', 'Education'], ['formation', 'formation', 'Education'],
  ['recruitment', 'recruitment', 'Jobs & recruitment'], ['emploi', 'emploi', 'Jobs & recruitment'],
  ['health', 'clinic', 'Health & wellness'], ['sante', 'santé', 'Health & wellness'],
  ['beauty', 'beauty', 'Beauty & personal care'], ['beaute', 'beauté', 'Beauty & personal care'],
  ['events', 'event', 'Events & entertainment'], ['concert', 'concert', 'Events & entertainment'],
  ['telecom', 'internet', 'Technology & telecom'], ['business', 'business', 'Professional services'],
  ['ngo', 'association', 'Community & public affairs'], ['campaign', 'campaign', 'Community & public affairs'],
  ['kreol', 'nou', 'General'], ['kreol_offer', 'ou', 'General'],
].map(([key, keyword, category]) => ({ key, keyword, category }))

function libraryUrl() {
  const url = new URL('https://www.facebook.com/ads/library/')
  url.searchParams.set('active_status', 'active')
  url.searchParams.set('ad_type', 'all')
  url.searchParams.set('country', 'MU')
  url.searchParams.set('media_type', 'all')
  return url
}

export function buildSearchUrl(keyword: string) {
  const query = keyword.trim()
  if (!query || query.length > 200) throw new Error('Discovery keyword must contain 1–200 characters.')
  const url = libraryUrl()
  url.searchParams.set('q', query)
  url.searchParams.set('search_type', 'keyword_unordered')
  return url.toString()
}

export function buildPageUrl(pageId: string, activeStatus: 'active' | 'all' = 'all') {
  if (!/^\d{1,64}$/.test(pageId)) throw new Error('A numeric Meta page ID is required.')
  const url = libraryUrl()
  url.searchParams.set('active_status', activeStatus)
  url.searchParams.set('search_type', 'page')
  url.searchParams.set('view_all_page_id', pageId)
  return url.toString()
}

export interface CollectionScope { scope_id: string; kind: 'search' | 'page'; source_url: string; label: string; page_id: string | null }

export function collectionScopes(config: Pick<IntelligenceConfig, 'mode' | 'mbmPageId' | 'dbmPageId'>): CollectionScope[] {
  if (config.mode === 'test') return [{ scope_id: 'test:mauritius', kind: 'search', source_url: buildSearchUrl('Mauritius'), label: 'Mauritius · one-off test', page_id: null }]
  return [
    ...ECOMMERCE_QUERIES.map(query => ({ scope_id: query.key, kind: 'search' as const, source_url: buildSearchUrl(query.keyword), label: `${query.keyword} · ${query.category}`, page_id: null })),
    ...DISCOVERY_QUERIES.map(query => ({ scope_id: `search:${query.key}`, kind: 'search' as const, source_url: buildSearchUrl(query.keyword), label: `${query.keyword} · ${query.category}`, page_id: null })),
    ...[config.mbmPageId, config.dbmPageId].map(id => ({ scope_id: `page:${id}`, kind: 'page' as const, source_url: buildPageUrl(id), label: id === config.mbmPageId ? 'Made By Moris' : 'Destockage By Moris', page_id: id })),
  ]
}
