import { describe, expect, it } from 'vitest'
import { buildSearchUrl } from '../../lib/ad-intelligence/discovery'
import { normalizeAd } from '../../lib/ad-intelligence/normalize'
import { adLibraryUrl, mediaUrl, sanitizePublicUrl } from '../../lib/ad-intelligence/urls'

const source = buildSearchUrl('Mauritius')
const raw = (extra: Record<string, unknown> = {}) => ({ adArchiveId: '987654321234567890', pageId: '123456789', pageName: 'Synthetic advertiser', isActive: true, snapshot: { body: { text: 'Garden hose. MUR 550.50. Free delivery' }, title: 'Garden hose reel', ctaText: 'Shop now', linkUrl: 'https://garden.mu/products/hose' }, ...extra })

describe('stable identities and explicit observations', () => {
  it('preserves long string IDs, explicit activity and source evidence', () => {
    expect(normalizeAd(raw(), source)).toMatchObject({ ad_id: '987654321234567890', page_id: '123456789', is_active: true, headline: 'Garden hose reel', price_mur: 550.5, destination_domain: 'garden.mu', source_url: source })
  })
  it.each([{ adArchiveId: undefined }, { pageId: undefined }, { adArchiveId: 9_876_543_212_345_678_900 }, { adArchiveId: 'not-an-id' }, { errorDescription: 'Incomplete provider row' }])('rejects unusable provider observations: %j', extra => {
    expect(normalizeAd(raw(extra), source)).toBeNull()
  })
  it('accepts snake-case aliases without inventing status, dates or creative', () => {
    expect(normalizeAd({ ad_archive_id: '12', page_id: '34', publisher_platform: ['INSTAGRAM', 'FACEBOOK'] }, source)).toMatchObject({ ad_id: '12', page_id: '34', page_name: 'Page 34', is_active: null, start_date: null, creative_hash: '', platforms: ['facebook', 'instagram'] })
  })
  it.each([[false, false], ['INACTIVE', false], ['active', true], ['unknown', null], [0, null]])('normalizes status %s only when explicit', (input, expected) => {
    expect(normalizeAd(raw({ isActive: input }), source)?.is_active).toBe(expected)
  })
  it('parses reported dates with numeric fallback and rejects impossible calendar days', () => {
    expect(normalizeAd(raw({ startDateFormatted: '2026-02-30', startDate: 1_700_000_000, endDateFormatted: '2026-09-25' }), source)).toMatchObject({ start_date: '2023-11-14T22:13:20.000Z', end_date: '2026-09-25T00:00:00.000Z' })
    expect(normalizeAd(raw({ startDateFormatted: '2026-02-30' }), source)?.start_date).toBeNull()
  })
})

describe('prices and inferences retain their evidence', () => {
  it.each([['MUR 1,250.50', 1250.5], ['1 250,50 MUR', 1250.5], ['Rs 1,250 Mauritius', 1250], ['Rs 550', null], ['Rs 550 in Mauritius. INR', null]])('handles currency evidence in %s', (copy, expected) => {
    const ad = normalizeAd(raw({ snapshot: { body: { text: copy } } }), source)
    expect(ad?.price_mur).toBe(expected)
    expect(ad?.price_text).toBeTruthy()
  })
  it('accepts .mu destination evidence for Rs but not the MU search URL alone', () => {
    expect(normalizeAd(raw({ snapshot: { body: 'Rs 500', linkUrl: 'https://garden.mu/item' } }), source)?.price_mur).toBe(500)
    expect(normalizeAd(raw({ snapshot: { body: 'Rs 500' } }), source)?.price_mur).toBeNull()
  })
  it('keeps non-ecommerce sectors and explains ecommerce inference', () => {
    const services = normalizeAd(raw({ snapshot: { body: 'University course and education' } }), source)
    expect(services).toMatchObject({ category: 'Education', ecommerce: false, ecommerce_evidence: [] })
    expect(services?.category_evidence).toContain('university')
    expect(normalizeAd(raw(), source)?.ecommerce_evidence).toContain('free delivery')
  })
  it('does not match sector words inside unrelated words', () => {
    expect(normalizeAd(raw({ snapshot: { body: 'Spaulding spectacular spaceship' } }), source)?.category).toBe('Unclassified')
  })
  it('preserves offer snippets rather than inventing performance metrics', () => {
    const ad = normalizeAd(raw({ snapshot: { body: '20% off! Free delivery. Buy 1 get 1 free' } }), source)
    expect(ad?.offer).toContain('20% off')
    expect(ad?.offer).toContain('Free delivery')
    expect(ad).not.toHaveProperty('spend')
    expect(ad).not.toHaveProperty('impressions')
  })
})

describe('creative fingerprints and carousel evidence', () => {
  it.each([{}, { ctaText: 'Learn more' }, { body: '{{product.name}}', title: '{{product.title}}' }])('never groups an absent or CTA-only creative: %j', snapshot => {
    expect(normalizeAd(raw({ snapshot }), source)?.creative_hash).toBe('')
  })
  it('ignores rotating media query signatures but not actual media paths', () => {
    const withImage = (url: string) => normalizeAd(raw({ snapshot: { images: [{ originalImageUrl: url }] } }), source)!
    expect(withImage('https://images.fbcdn.net/a.jpg?sig=1').creative_hash).toBe(withImage('https://images.fbcdn.net/a.jpg?sig=2').creative_hash)
    expect(withImage('https://images.fbcdn.net/a.jpg').creative_hash).not.toBe(withImage('https://images.fbcdn.net/b.jpg').creative_hash)
  })
  it('keeps carousel text, media, CTA and destination without duplicate media', () => {
    const result = normalizeAd(raw({ snapshot: { cards: [{ body: 'Garden tools', title: 'Steel garden shovel', ctaText: 'Buy now', linkUrl: 'https://garden.mu/products/shovel', originalImageUrl: 'https://images.fbcdn.net/a.jpg' }, { title: 'Garden hose reel', videoHdUrl: 'https://video.fbcdn.net/clip.mp4', videoPreviewImageUrl: 'https://images.fbcdn.net/preview.jpg' }] } }), source)
    expect(result).toMatchObject({ headline: 'Steel garden shovel', copy: 'Garden tools', cta: 'Buy now', destination_domain: 'garden.mu' })
    expect(result?.cards).toHaveLength(2)
    expect(result?.media).toHaveLength(2)
    expect(result?.media[1]).toMatchObject({ type: 'video', previewUrl: 'https://images.fbcdn.net/preview.jpg' })
  })
  it('unwraps public Facebook destinations without allowing unsafe targets', () => {
    const result = normalizeAd(raw({ snapshot: { linkUrl: `https://l.facebook.com/l.php?u=${encodeURIComponent('https://garden.mu/product')}` } }), source)
    expect(result?.destination_domain).toBe('garden.mu')
    expect(normalizeAd(raw({ snapshot: { linkUrl: 'https://l.facebook.com/l.php?u=javascript:alert(1)' } }), source)?.destination_url).toBeNull()
  })
})

describe('display URL safety', () => {
  it.each(['javascript:alert(1)', 'data:text/html,test', 'http://localhost/x', 'http://127.0.0.1/x', 'http://[::1]/', 'https://user:password@public.com', 'https://host.internal/x', 'https://public.com:8443/x'])('rejects %s', value => {
    expect(sanitizePublicUrl(value)).toBeNull()
  })
  it('only embeds HTTPS media and validates ad IDs in public library links', () => {
    expect(mediaUrl('http://images.fbcdn.net/a.jpg')).toBeNull()
    expect(mediaUrl('https://images.fbcdn.net/a.jpg#unused')).toBe('https://images.fbcdn.net/a.jpg')
    expect(adLibraryUrl('12')).toBe('https://www.facebook.com/ads/library/?id=12')
    expect(adLibraryUrl('12&x=evil')).toBeNull()
  })
})
