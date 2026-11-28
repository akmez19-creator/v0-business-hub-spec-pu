import { createHash } from 'node:crypto'
import type { CreativeMedia, NormalizedAd } from './types'
import { sanitizePublicUrl } from './urls'
export { sanitizePublicUrl } from './urls'

type Row = Record<string, unknown>
const row = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
const list = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, 100) : []
const pick = (value: Row, ...keys: string[]): unknown => keys.map(key => value[key]).find(item => item !== undefined && item !== null)
function text(value: unknown, max = 12_000): string {
  if (typeof value === 'string') return value.replace(/\u0000/g, '').trim().slice(0, max)
  if (value && typeof value === 'object') return text(row(value).text, max)
  return ''
}
const fold = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const meaningful = (value: string) => value.replace(/\{\{[^}]*\}\}/g, '').trim()

function stableId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value)
  if (typeof value === 'string' && /^\d{1,64}$/.test(value.trim())) return value.trim()
  return null
}

function date(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  let timestamp: number
  if (typeof value === 'number' || typeof value === 'string' && /^\d{10,13}$/.test(value)) {
    const numeric = Number(value)
    if (!Number.isFinite(numeric) || numeric <= 0) return null
    timestamp = numeric < 100_000_000_000 ? numeric * 1000 : numeric
  } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) {
    timestamp = Date.parse(value)
    const calendarDate = value.slice(0, 10)
    const calendarTimestamp = Date.parse(`${calendarDate}T00:00:00Z`)
    if (!Number.isFinite(timestamp) || !Number.isFinite(calendarTimestamp) || new Date(calendarTimestamp).toISOString().slice(0, 10) !== calendarDate) return null
  } else return null
  if (!Number.isFinite(timestamp) || timestamp < Date.UTC(2004, 0, 1) || timestamp > Date.UTC(2200, 0, 1)) return null
  return new Date(timestamp).toISOString()
}

function status(value: unknown): boolean | null {
  if (value === true || value === false) return value
  if (typeof value === 'string') {
    if (['true', 'active'].includes(value.toLowerCase())) return true
    if (['false', 'inactive'].includes(value.toLowerCase())) return false
  }
  return null
}

const CATEGORY_RULES: { category: string; terms: string[] }[] = [
  { category: 'Property', terms: ['property', 'immobilier', 'apartment', 'villa', 'terrain', 'real estate', 'house for sale', 'maison a vendre'] },
  { category: 'Vehicles', terms: ['voiture', 'used car', 'car sale', 'automotive', 'motorcycle', 'vehicle', 'vehicule', 'car rental'] },
  { category: 'Finance & insurance', terms: ['bank', 'banking', 'loan', 'insurance', 'assurance', 'mortgage', 'credit card', 'investment'] },
  { category: 'Jobs & recruitment', terms: ['recruitment', 'hiring', 'vacancy', 'vacancies', 'emploi', 'recrutement', 'job opportunity'] },
  { category: 'Education', terms: ['course', 'courses', 'university', 'school', 'formation', 'training', 'education', 'tuition', 'diploma'] },
  { category: 'Hospitality & travel', terms: ['hotel', 'resort', 'travel', 'voyage', 'holiday', 'flight', 'honeymoon', 'excursion'] },
  { category: 'Food & dining', terms: ['restaurant', 'pizza', 'menu', 'food', 'cafe', 'catering', 'buffet', 'biryani'] },
  { category: 'Health & wellness', terms: ['clinic', 'medical', 'doctor', 'dentist', 'health', 'sante', 'hospital', 'fitness', 'gym'] },
  { category: 'Beauty & personal care', terms: ['beauty', 'beaute', 'skincare', 'cosmetics', 'makeup', 'salon', 'hair', 'spa'] },
  { category: 'Events & entertainment', terms: ['concert', 'festival', 'tickets', 'event', 'spectacle', 'cinema', 'entertainment'] },
  { category: 'Technology & telecom', terms: ['internet', 'broadband', 'software', 'telecom', 'smartphone', 'laptop', 'computer'] },
  { category: 'Home & appliances', terms: ['air fryer', 'furniture', 'sofa', 'mattress', 'appliance', 'kitchen', 'fridge', 'washing machine'] },
  { category: 'Fashion & accessories', terms: ['clothing', 'dress', 'shoes', 'fashion', 'jewellery', 'jewelry', 'vetements', 'chaussures'] },
  { category: 'Community & public affairs', terms: ['association', 'nonprofit', 'charity', 'election', 'political', 'volunteer', 'donation'] },
  { category: 'Professional services', terms: ['consulting', 'accounting', 'plumbing', 'electrician', 'cleaning', 'legal services', 'design services'] },
  { category: 'Retail', terms: ['shop', 'shopping', 'store', 'boutique', 'buy now', 'commander', 'cash on delivery'] },
]
function hasTerm(value: string, term: string): boolean {
  const pattern = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^a-z0-9])${pattern}(?:$|[^a-z0-9])`, 'i').test(value)
}
function classify(value: string) {
  const normalized = fold(value)
  let best = { category: 'Unclassified', evidence: [] as string[] }
  for (const rule of CATEGORY_RULES) {
    const evidence = rule.terms.filter(term => hasTerm(normalized, term))
    if (evidence.length > best.evidence.length) best = { category: rule.category, evidence }
  }
  return best
}

const STOPWORDS = new Set(('the and this that with from your you our for are now get all more new buy shop sale offer price free delivery mauritius maurice mur rs only today limited available contact call order click link learn nous vous pour avec dans des les une est sur nos vos au aux du de la le et en ou nou bann pou pas qui son cet cette ses ces un to of on in at a an is be as by it or us visit www com facebook instagram http https').split(' '))
function productTokens(value: string): string[] {
  const words = fold(meaningful(value.replace(/https?:\/\/\S+/g, ' '))).match(/[a-z][a-z0-9]{2,}/g) ?? []
  const counts = new Map<string, number>()
  for (const word of words) if (!STOPWORDS.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 24).map(([word]) => word)
}

function amount(value: string): number | null {
  let compact = value.trim().replace(/[\s\u00a0'’]/g, '')
  if (!/^\d[\d,.]*$/.test(compact)) return null
  if (compact.includes('.') && compact.includes(',')) {
    const decimal = compact.lastIndexOf('.') > compact.lastIndexOf(',') ? '.' : ','
    const grouping = decimal === '.' ? ',' : '.'
    const [whole, fraction, ...extra] = compact.split(decimal)
    if (extra.length || !/^\d{1,2}$/.test(fraction) || !/^\d{1,3}(?:[.,]\d{3})*$|^\d+$/.test(whole)) return null
    compact = whole.split(grouping).join('') + '.' + fraction
  } else if (/[,.]/.test(compact)) {
    if (/^\d{1,3}(?:[,.]\d{3})+$/.test(compact)) compact = compact.replace(/[,.]/g, '')
    else if (/^\d+[,.]\d{1,2}$/.test(compact)) compact = compact.replace(',', '.')
    else return null
  }
  const number = Number(compact)
  return Number.isFinite(number) && number >= 0 && number <= 1_000_000_000 ? number : null
}

function advertisedPrice(value: string, domain: string | null) {
  const matches = [...value.matchAll(/\b(MUR|Rs\.?|Mauritian rupees?|roupies mauriciennes)\s*[:]?\s*(\d(?:[\d\u00a0 ,.'’]*\d)?)/gi),
    ...value.matchAll(/\b(\d(?:[\d\u00a0 ,.'’]*\d)?)\s*(MUR|Mauritian rupees?|roupies mauriciennes)\b/gi)]
  if (!matches.length) return { price: null, evidence: null }
  for (const match of matches) {
    const currency = /^\d/.test(match[1]) ? match[2] : match[1]
    const number = /^\d/.test(match[1]) ? match[1] : match[2]
    const explicitMur = /MUR|Mauritian|mauriciennes/i.test(currency)
    const localEvidence = /\b(?:Mauritius|Maurice)\b/i.test(value) || !!domain?.endsWith('.mu')
    const foreignCurrency = /\b(?:INR|PKR|LKR|NPR|SCR|Indian rupees?|Sri Lankan rupees?|Pakistani rupees?)\b/i.test(value)
    const parsed = amount(number)
    if (parsed !== null && (explicitMur || localEvidence && !foreignCurrency)) return { price: parsed, evidence: match[0].trim() }
  }
  // A country-filtered discovery URL alone cannot establish the currency of "Rs".
  return { price: null, evidence: matches[0][0].trim() }
}

function advertisedOffer(value: string): string | null {
  const matches = value.match(/\b(?:\d{1,3}\s*%\s*(?:off|discount|de r[ée]duction|de remise)?|buy\s+one\s+get\s+one(?:\s+free)?|buy\s+1\s+get\s+1(?:\s+free)?|b[1o]g[1o]|free\s+(?:islandwide\s+)?delivery|livraison\s+gratuite|cash\s+on\s+delivery|paiement\s+[aà]\s+la\s+livraison)(?=$|[\s.,!])/gi)
  return matches ? [...new Set(matches.map(value => value.trim()))].slice(0, 5).join(' · ').slice(0, 500) : null
}

function collectMedia(value: Row): CreativeMedia[] {
  const media: CreativeMedia[] = []
  const add = (type: 'image' | 'video', candidate: unknown, preview?: unknown) => {
    const url = sanitizePublicUrl(candidate)
    const previewUrl = sanitizePublicUrl(preview)
    if (url) media.push({ type, url, ...(previewUrl ? { previewUrl } : {}) })
  }
  for (const image of list(value.images)) {
    const item = row(image)
    add('image', typeof image === 'string' ? image : pick(item, 'originalImageUrl', 'original_image_url', 'resizedImageUrl', 'resized_image_url', 'url'))
  }
  for (const video of list(value.videos)) {
    const item = row(video)
    add('video', typeof video === 'string' ? video : pick(item, 'videoHdUrl', 'video_hd_url', 'videoSdUrl', 'video_sd_url', 'url'), pick(item, 'videoPreviewImageUrl', 'video_preview_image_url', 'preview_url'))
  }
  add('image', pick(value, 'originalImageUrl', 'original_image_url', 'resizedImageUrl', 'resized_image_url', 'imageUrl', 'image_url'))
  add('video', pick(value, 'videoHdUrl', 'video_hd_url', 'videoSdUrl', 'video_sd_url', 'videoUrl', 'video_url'), pick(value, 'videoPreviewImageUrl', 'video_preview_image_url'))
  return media
}

function mediaIdentity(url: string): string {
  const parsed = new URL(url)
  return `${parsed.origin}${parsed.pathname}`
}

function destinationUrl(value: unknown): string | null {
  const safe = sanitizePublicUrl(value)
  if (!safe) return null
  const url = new URL(safe)
  if (['l.facebook.com', 'lm.facebook.com'].includes(url.hostname) && url.pathname === '/l.php') return sanitizePublicUrl(url.searchParams.get('u'))
  return safe
}

export function normalizeAd(raw: unknown, sourceUrl: string): NormalizedAd | null {
  const root = row(raw)
  if (root.error || root.errorDescription || root.error_description) return null
  const snapshot = row(root.snapshot)
  const adId = stableId(pick(root, 'adArchiveId', 'adArchiveID', 'ad_archive_id', 'ad_archiveID'))
  const pageId = stableId(pick(root, 'pageId', 'pageID', 'page_id') ?? pick(snapshot, 'pageId', 'page_id'))
  const safeSource = sanitizePublicUrl(sourceUrl)
  if (!adId || !pageId || !safeSource) return null
  const cardRows = list(snapshot.cards ?? root.cards).map(row)
  const cards = cardRows.map(card => ({
    body: meaningful(text(card.body)), title: meaningful(text(card.title, 2_000)),
    cta: text(pick(card, 'ctaText', 'cta_text', 'ctaType', 'cta_type'), 300),
    link_url: destinationUrl(pick(card, 'linkUrl', 'link_url')), media: collectMedia(card),
  }))
  const copy = meaningful(text(pick(snapshot, 'body', 'text') ?? pick(root, 'body', 'adText', 'ad_text', 'text', 'ad_creative_body'))) || cards.map(card => card.body).filter(Boolean).join('\n').slice(0, 12_000)
  const headline = meaningful(text(pick(snapshot, 'title', 'headline') ?? pick(root, 'headline', 'title'), 2_000)) || cards.find(card => card.title)?.title || ''
  const cta = text(pick(snapshot, 'ctaText', 'cta_text', 'ctaType', 'cta_type') ?? pick(root, 'ctaText', 'cta_text', 'cta', 'cta_type'), 300) || cards.find(card => card.cta)?.cta || ''
  const candidates = [pick(snapshot, 'linkUrl', 'link_url'), pick(root, 'linkUrl', 'link_url', 'destinationUrl', 'destination_url', 'landingPageUrl', 'landing_page_url'), ...cards.map(card => card.link_url)]
  const destination = candidates.map(destinationUrl).find(Boolean) ?? null
  const domain = destination ? new URL(destination).hostname.replace(/^www\./, '') : null
  const media = [...collectMedia(snapshot), ...collectMedia(root), ...cardRows.flatMap(collectMedia)]
    .filter((item, index, all) => all.findIndex(other => other.type === item.type && other.url === item.url) === index).slice(0, 100)
  const creativeText = [copy, headline, ...cards.flatMap(card => [card.body, card.title])].join('\n')
  const pageCategories = list(pick(snapshot, 'pageCategories', 'page_categories') ?? pick(root, 'pageCategories', 'page_categories')).map(item => text(item, 200))
  const classified = classify(`${creativeText}\n${pageCategories.join(' ')}`)
  const ecommerceEvidence = ['buy now', 'shop now', 'add to cart', 'cash on delivery', 'commander', 'livraison gratuite', 'free delivery',
    'paiement à la livraison', 'payment on delivery', 'pay on delivery', 'home delivery', 'livraison à domicile', 'livraison partout', 'livrezon',
    'order now', 'commandez', 'achetez', 'mcb juice', 'my.t money', 'in stock', 'en stock', 'limited stock', 'stock limité', 'whatsapp',
    'around the island', 'island wide', 'islandwide', "toute l'île", "partout dans l'île", 'delivery available', 'livraison disponible', 'pick up', 'pickup']
    .filter(term => hasTerm(fold(`${creativeText} ${cta.replace(/_/g, ' ')}`), term))
  if (destination && /\/(?:products?|collections?|shop|checkout|cart)(?:\/|$)/i.test(new URL(destination).pathname)) ecommerceEvidence.push('product or shop destination')
  const price = advertisedPrice(creativeText, domain)
  const platforms = [...new Set(list(pick(root, 'publisherPlatform', 'publisher_platform', 'publisherPlatforms', 'publisher_platforms', 'platforms'))
    .map(value => text(value, 50).toLowerCase().replace(/[ -]+/g, '_')).filter(value => /^[a-z_]{1,50}$/.test(value)))].sort()
  const hasCreative = Boolean(copy || headline || media.length || cards.some(card => card.body || card.title || card.media.length))
  // An absent creative (or a generic CTA on its own) is not a shared creative.
  const creativeHash = hasCreative ? createHash('sha256').update(JSON.stringify({
    copy: fold(copy).replace(/\s+/g, ' '), headline: fold(headline), cta: fold(cta),
    media: media.map(item => [item.type, mediaIdentity(item.url)]),
    cards: cards.map(card => [fold(card.body), fold(card.title), fold(card.cta)]),
  })).digest('hex') : ''
  const tokens = productTokens(creativeText)
  return {
    ad_id: adId, page_id: pageId,
    page_name: text(pick(root, 'pageName', 'page_name') ?? pick(snapshot, 'pageName', 'page_name'), 500) || `Page ${pageId}`,
    page_url: sanitizePublicUrl(pick(snapshot, 'pageProfileUri', 'page_profile_uri') ?? pick(root, 'pageUrl', 'page_url', 'facebookUrl', 'facebook_url')),
    is_active: status(pick(root, 'isActive', 'is_active', 'active_status', 'activeStatus')),
    start_date: ['startDateFormatted', 'start_date_formatted', 'start_date', 'startDate', 'ad_delivery_start_time'].map(key => date(root[key])).find(Boolean) ?? null,
    end_date: ['endDateFormatted', 'end_date_formatted', 'end_date', 'endDate', 'ad_delivery_stop_time'].map(key => date(root[key])).find(Boolean) ?? null,
    platforms, copy, headline, cta, destination_url: destination, destination_domain: domain,
    media, cards, category: classified.category, category_evidence: classified.evidence,
    product_label: productTokens(headline).length >= 2 ? headline.slice(0, 160) : null,
    product_tokens: tokens, ecommerce: ecommerceEvidence.length > 0, ecommerce_evidence: ecommerceEvidence,
    price_mur: price.price, price_text: price.evidence, offer: advertisedOffer(creativeText),
    creative_hash: creativeHash, collation_id: stableId(pick(root, 'collationId', 'collation_id')), source_url: safeSource,
  }
}
