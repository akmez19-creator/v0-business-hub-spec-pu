import assert from 'node:assert/strict'
import { test } from 'node:test'
import { productFromAdName } from '@/lib/facebook/ad-product-name'
import { assistBody } from '@/lib/inbox-ai-agent/client'
import { fromComment } from '@/lib/inbox/unified'
import { ENQUIRY_GAP } from '@/lib/inbox/thread-subject'
import { matchProductName } from '@/lib/inbox/name-match'
import { freshReadableWhatsAppText } from '@/lib/whatsapp/draft-policy'
import { activeSalesAd, checkSalesAction, matchesSalesAd, resolveSalesAdProduct, resolveSalesRequest, salesAdIsSource, salesOfferLabels, salesPriceIssue, salesProductLabels, standalonePriceProduct, type MetaSaleAd, type SalesScope } from '@/lib/inbox-ai-agent/sales-policy'

const m8 = { id: 'm8', name: 'M8 Smartband', price: 475, quantity: 239, sold_out: false, has_variants: true }
const broom = { id: 'broom', name: 'Silicone Broom - Set of 3', shownAliases: ['Silicone Broom'] }
const catalogue = [m8, broom]
const scope: SalesScope = { kind: 'offer', productId: m8.id, productName: m8.name, qty: 1, amount: 475, labels: salesProductLabels(m8), requiredAdId: null }
const now = Date.parse('2026-11-24T23:00:00+04:00')
const ad: MetaSaleAd = {
  id: '1', name: 'MBM - M8 SmartWatch - 4', effective_status: 'ACTIVE',
  creative: { effective_object_story_id: '55_789' },
  adset: { effective_status: 'ACTIVE', start_time: '2026-11-23T11:00:00+04:00', end_time: '2026-11-25T00:00:00+04:00' },
  campaign: { effective_status: 'ACTIVE', name: 'M8 Smartband' },
}

test('M8 beats the clicked broom even when the newest turns are Pink and a phone number', () => {
  assert.equal(resolveSalesRequest(['57000000', 'pink', 'Mo le smart 8'], null, catalogue).product?.id, m8.id)
  assert.equal(resolveSalesRequest(['I do not want the Silicone Broom', 'Mo le smart 8'], 'smart 8', catalogue).product?.id, m8.id)
})

test('unknown named item or ambiguous alias cannot become the clicked product', () => {
  const unknown = resolveSalesRequest(['Can I get the XYZ 12?', 'Silicone Broom'], 'XYZ 12', catalogue)
  assert.equal(unknown.product, null)
  assert.match(unknown.detail ?? '', /XYZ 12/)
  assert.ok(resolveSalesRequest(['M8'], null, [...catalogue, { id: 'another', name: 'M8 case', shownAliases: ['M8'] }]).detail)
  assert.equal(resolveSalesRequest(['How much?'], 'M8', catalogue).product, null)
  assert.ok(resolveSalesRequest(['Actually I want smart 8', 'Silicone Broom'], 'Silicone Broom', catalogue).detail)
})

const sealer = { id: 'sealer', name: '500G Waterproof Sealer', price: 475, quantity: 1144, is_b1g1: true }
const bucket = { id: 'bucket', name: '9L Foldable Bucket', price: 475, quantity: 800, is_b1g1: true }
const adCatalogue = [...catalogue, sealer, bucket]
const sealerAd = 'MBM - 500G Waterproof Sealer - B1G1 - 1'
const bucketAd = 'DBM - \t 9L Foldable Bucket - B1G1 - 1'

test('the real B1G1 ad names resolve to exactly the same catalogue items for drafting and live verification', () => {
  assert.equal(resolveSalesAdProduct(productFromAdName(sealerAd), adCatalogue)?.id, sealer.id)
  assert.equal(resolveSalesAdProduct(productFromAdName(bucketAd), adCatalogue)?.id, bucket.id)
  const labels = new Set(salesOfferLabels(sealer, adCatalogue))
  assert.equal(matchesSalesAd({ ...ad, name: sealerAd }, labels, new Set()), true)
  assert.equal(matchesSalesAd({ ...ad, name: bucketAd }, labels, new Set()), false)
  assert.equal(matchesSalesAd({ ...ad, name: 'MBM - 1KG Waterproof Sealer - B1G1 - 1' }, labels, new Set()), false)
  assert.equal(resolveSalesAdProduct(productFromAdName(sealerAd), [{ ...sealer, is_b1g1: false }]), null)
  const differentOffer = { ...sealer, id: 'different', name: `${sealer.name} - B1G1` }
  assert.equal(resolveSalesAdProduct(productFromAdName(sealerAd), [...adCatalogue, differentOffer])?.id, differentOffer.id)
  assert.equal(matchesSalesAd({ ...ad, name: sealerAd }, new Set(salesOfferLabels(sealer, [...adCatalogue, differentOffer])), new Set()), false)
  assert.equal(resolveSalesAdProduct(productFromAdName(sealerAd), [...adCatalogue, { ...sealer, id: 'duplicate' }]), null)
})

test('quantity-only bucket references keep the current ad subject, not a different item or an old ad', () => {
  assert.deepEqual(resolveSalesRequest(['Want to order 1 bucket'], 'bucket', adCatalogue, sealer), { product: null, detail: null })
  assert.deepEqual(resolveSalesRequest(['Hello need one bucket'], 'one bucket', adCatalogue, bucket), { product: null, detail: null })
  assert.equal(resolveSalesRequest(['I want the 9L Foldable Bucket instead'], '9L Foldable Bucket', adCatalogue, sealer).product?.id, bucket.id)
  assert.equal(resolveSalesRequest(['Mo le smart 8', 'Want to order 1 bucket'], 'bucket', adCatalogue, sealer).product?.id, m8.id)
  assert.ok(resolveSalesRequest(['Want to order 1 bucket'], 'bucket', adCatalogue).detail)
  assert.ok(resolveSalesRequest(['Need one bucket'], 'bucket', adCatalogue, m8).detail)
  assert.ok(resolveSalesRequest(['I want one bucket of another brand'], 'bucket', adCatalogue, sealer).detail)
  assert.ok(resolveSalesRequest(['Can I get the XYZ 12?'], 'XYZ 12', adCatalogue, sealer).detail)
})

test('the model echoing the ad label with its offer tag still names the catalogue product', () => {
  const named = adCatalogue.map((p) => ({ ...p, aliases: [] as string[] }))
  assert.equal(matchProductName('500G Waterproof Sealer - B1G1', named)?.id, sealer.id)
  assert.equal(matchProductName('9L Foldable Bucket (Buy 1 Get 1 Free)', named)?.id, bucket.id)
  assert.equal(matchProductName('Unknown Thing - B1G1', named), null)
})

test('comment drafts carry the promoted post without inventing a clicked ad id', () => {
  const thread = fromComment({ id: 'comment', pageId: '55', postId: '55_789', message: 'Price please', product: sealer.name, needsReply: true })
  const body = assistBody(thread, [], 'MBM', false)
  assert.equal(body.commentPostId, '55_789')
  assert.equal(body.pageId, '55')
  assert.equal(body.adId, null)
})

test('a simple price question needs exact product wording or a current ad, never an old or different item', () => {
  assert.equal(standalonePriceProduct('Price pls?', adCatalogue, sealer)?.id, sealer.id)
  assert.equal(standalonePriceProduct('How much is it?', adCatalogue, sealer)?.id, sealer.id)
  assert.equal(standalonePriceProduct('Bonjour, prix du 500G Waterproof Sealer svp ?', adCatalogue)?.id, sealer.id)
  assert.equal(standalonePriceProduct('Komie pou M8?', adCatalogue, sealer)?.id, m8.id)
  assert.equal(standalonePriceProduct('Hello! Can I get more info on this?', adCatalogue, sealer)?.id, sealer.id)
  assert.equal(standalonePriceProduct('Hello! Can I get more info on this?', adCatalogue), null)
  assert.equal(standalonePriceProduct('Price pls?', adCatalogue), null)
  assert.equal(standalonePriceProduct('Price of delivery?', adCatalogue, sealer), null)
  assert.equal(standalonePriceProduct('Price XYZ 12?', adCatalogue, sealer), null)
  assert.equal(standalonePriceProduct('Price of 2 M8 and book please?', adCatalogue, sealer), null)
  assert.equal(standalonePriceProduct('Price for M8?\nI already paid.', adCatalogue, sealer), null)
  assert.equal(standalonePriceProduct('Price for M8?', [...adCatalogue, { id: 'duplicate', name: 'M8' }], sealer), null)
})

test('WhatsApp old unreadable history only permits a fresh isolated text candidate', () => {
  const old = { direction: 'out', type: 'text', body: null, at: now - ENQUIRY_GAP }
  const price = { direction: 'in', type: 'text', body: 'Prix du M8?', at: now }
  assert.equal(freshReadableWhatsAppText([old, price]), price)
  assert.equal(freshReadableWhatsAppText([price]), null)
  assert.equal(freshReadableWhatsAppText([{ ...old, at: old.at + 1 }, price]), null)
  assert.equal(freshReadableWhatsAppText([old, { ...price, type: 'image', media_id: 'photo' }]), null)
  assert.equal(freshReadableWhatsAppText([old, { ...price, direction: 'out' }]), null)
  assert.equal(freshReadableWhatsAppText([old, price, { ...price, type: 'audio', media_id: 'voice', at: now + 1 }]), null)
})

test('a commented post or clicked ad cannot be replaced by a different ad for the same product', () => {
  assert.equal(salesAdIsSource(ad, { requiredAdId: ad.id }), true)
  assert.equal(salesAdIsSource(ad, { requiredAdId: 'other' }), false)
  assert.equal(salesAdIsSource(ad, { requiredAdId: null, requiredPostId: '55_789' }), true)
  assert.equal(salesAdIsSource(ad, { requiredAdId: null, requiredPostId: '55_987' }), false)
  assert.equal(salesAdIsSource({ ...ad, creative: { object_story_spec: { page_id: '55' } } }, { requiredAdId: null, requiredPostId: '55_789' }), false)
})

test('requires the correct business page and effective statuses at every level', () => {
  assert.equal(activeSalesAd(ad, '55', now), true)
  assert.equal(activeSalesAd(ad, '56', now), false)
  assert.equal(activeSalesAd({ ...ad, creative: { object_story_spec: { page_id: '55' } } }, '55', now), true)
  assert.equal(activeSalesAd({ ...ad, creative: { ...ad.creative, object_story_spec: { page_id: '56' } } }, '55', now), false)
  assert.equal(activeSalesAd({ ...ad, effective_status: 'PAUSED' }, '55', now), false)
  assert.equal(activeSalesAd({ ...ad, campaign: { effective_status: 'PAUSED' } }, '55', now), false)
  assert.equal(activeSalesAd({ ...ad, adset: { ...ad.adset, effective_status: 'PAUSED' } }, '55', now), false)
})

test('future, expired and unverified schedules do not count as running', () => {
  assert.equal(activeSalesAd(ad, '55', Date.parse('2026-11-23T10:59:00+04:00')), false)
  assert.equal(activeSalesAd(ad, '55', Date.parse('2026-11-25T00:00:00+04:00')), false)
  assert.equal(activeSalesAd({ ...ad, adset: { effective_status: 'ACTIVE' } }, '55', now), false)
  assert.equal(activeSalesAd({ ...ad, adset: { ...ad.adset, adset_schedule: [{}] } }, '55', now), false)
})

test('an ad scheduled today still counts between slots, but not on an unscheduled Mauritius weekday', () => {
  const allWeek = { ...ad, adset: { ...ad.adset, end_time: undefined } }
  const timed = { ...allWeek, accountTimezone: 'Indian/Mauritius', adset: { ...allWeek.adset, adset_schedule: [{ days: [2], start_minute: 300, end_minute: 840, timezone_type: 'ADVERTISER' }] } }
  assert.equal(activeSalesAd(timed, '55', now), true)
  assert.equal(activeSalesAd(timed, '55', Date.parse('2026-11-24T20:00:00Z')), false)
  assert.equal(activeSalesAd({ ...timed, accountTimezone: undefined }, '55', now), false)
  const viewer = { ...timed, accountTimezone: undefined, adset: { ...timed.adset, adset_schedule: [{ days: [2], start_minute: 300, end_minute: 840, timezone_type: 'USER' }] } }
  assert.equal(activeSalesAd(viewer, '55', now), true)
})

test('an active broom ad is not proof the M8 offer is running', () => {
  const labels = new Set(salesProductLabels(m8))
  assert.equal(matchesSalesAd(ad, labels, new Set()), true)
  assert.equal(matchesSalesAd({ ...ad, name: 'MBM - Silicone Broom - 2' }, labels, new Set()), false)
  assert.equal(matchesSalesAd({ ...ad, name: 'New Engagement Ad' }, labels, new Set()), true)
  assert.equal(matchesSalesAd({ ...ad, name: 'M8 Smartband Stand' }, labels, new Set()), false)
})

test('requires the present catalogue price; stock is the running ad, never the catalogue count', () => {
  assert.equal(salesPriceIssue(m8, 1, 475), null)
  assert.ok(salesPriceIssue({ ...m8, price: 0 }, 1, 0))
  assert.ok(salesPriceIssue({ ...m8, price: 575 }, 1, 475))
  assert.ok(salesPriceIssue(m8, 0, 0))
  assert.ok(salesPriceIssue(m8, 51, 475 * 51))
  assert.equal(salesPriceIssue({ ...m8, quantity: 0, sold_out: true } as typeof m8, 1, 475), null, 'catalogue counts and sold_out never hold: the running ad is the stock evidence')
  assert.equal(salesPriceIssue({ ...m8, price: 0, bundle_prices: { 3: 475 } }, 4, 950), null)
})

test('holds before replies and bookings, but does not gate unchanged order support', async () => {
  const sale = { productId: m8.id, products: m8.name, qty: 1, amount: 475 }
  let checks = 0
  const verifyOff = async () => { checks++; return 'Ad off' }
  assert.equal(await checkSalesAction({ kind: 'support' }, null, false, verifyOff), null)
  assert.ok(await checkSalesAction({ kind: 'support' }, sale, false, verifyOff))
  assert.ok(await checkSalesAction({ kind: 'support' }, null, true, verifyOff))
  assert.ok(await checkSalesAction(undefined, null, false, verifyOff))
  assert.equal(await checkSalesAction({ kind: 'review', detail: 'Wrong item' }, null, false, verifyOff), 'Wrong item')
  assert.ok(await checkSalesAction(scope, { ...sale, productId: broom.id, products: broom.name }, false, verifyOff))
  assert.equal(checks, 0)
  assert.equal(await checkSalesAction(scope, null, false, verifyOff), 'Ad off')
  assert.equal(await checkSalesAction(scope, sale, false, verifyOff), 'Ad off')
  assert.equal(await checkSalesAction(scope, sale, false, async () => null), null)
  assert.equal(checks, 2)
})
