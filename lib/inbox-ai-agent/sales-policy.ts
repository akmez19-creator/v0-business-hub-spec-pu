import { productFromAdName, productFromCampaignName } from '@/lib/facebook/ad-product-name'
import { normalise } from '@/lib/inbox/name-match'
import { isAdClickGreeting } from '@/lib/inbox/thread-subject'
import { MAX_QUICK_ORDER_QTY, priceFor, type QuickOrderProduct } from '@/lib/orders/quick-order'

export type SalesScope =
  | { kind: 'support' }
  | { kind: 'review'; detail: string }
  | { kind: 'offer'; productId: string; productName: string; qty: number; amount: number; requiredAdId: string | null; requiredPostId?: string; labels: string[]; verifiedPriceReply?: string }

type Offer = Extract<SalesScope, { kind: 'offer' }>
type Sale = { productId: string; products: string; qty: number; amount: number }

export async function checkSalesAction(scope: SalesScope | undefined, order: Sale | null, addsStock: boolean, verify: (offer: Offer) => Promise<string | null>): Promise<string | null> {
  if (!scope) return 'No exact active-ad product was established for this enquiry.'
  if (scope.kind === 'review') return scope.detail
  if (scope.kind === 'support') return order || addsStock ? 'A new item or quantity increase needs a verified sales offer.' : null
  if (scope.verifiedPriceReply && (order || addsStock)) return 'A price question cannot authorise a booking or stock change.'
  if (order && (order.productId !== scope.productId || order.products !== scope.productName || order.qty !== scope.qty || order.amount !== scope.amount)) {
    return 'The proposed booking does not match the product, quantity and price verified for the enquiry.'
  }
  return verify(scope)
}

type Product = { id: string; name: string; shownAliases?: string[]; is_b1g1?: boolean | null }

function key(text: string) {
  return normalise(text.normalize('NFKC'))
}

export function salesProductLabels(product: Product): string[] {
  const alternate = key(product.name) === 'm8 smartband' ? ['M8 SmartWatch', 'smart 8', 'M8'] : []
  return [...new Set([product.name, ...alternate, ...(product.shownAliases ?? [])].map(key).filter(Boolean))]
}

export function exactSalesProducts<T extends Product>(label: string, catalogue: T[]): T[] {
  const expected = key(label)
  return catalogue.filter((product) => salesProductLabels(product).includes(expected))
}

export function resolveSalesAdProduct<T extends Product>(label: string | null | undefined, catalogue: T[]): T | null {
  if (!label) return null
  const exact = exactSalesProducts(label, catalogue)
  if (exact.length) return exact.length === 1 ? exact[0] : null
  // B1G1 describes the offer, not a fuzzy product alias or a separate variant.
  const base = key(label).match(/^(.+) b1g1$/)?.[1]
  if (!base) return null
  const matches = exactSalesProducts(base, catalogue)
  return matches.length === 1 && matches[0].is_b1g1 ? matches[0] : null
}

export function salesOfferLabels<T extends Product>(product: T, catalogue: T[]): string[] {
  return salesProductLabels(product)
    .flatMap((label) => product.is_b1g1 ? [label, `${label} b1g1`] : [label])
    .filter((label) => resolveSalesAdProduct(label, catalogue)?.id === product.id)
}

export function standalonePriceProduct<T extends Product>(text: string, catalogue: T[], freshAdProduct?: T | null): T | null {
  if (!text.trim() || /[\r\n]/.test(text) || text.length > 250) return null
  // Meta's own click-to-message greeting: the customer tapped the ad, the quote is the answer.
  if (isAdClickGreeting(text)) return freshAdProduct ?? null
  const question = key(text).replace(/^(?:hello|hi|bonjour|salut|bonzur) /, '').replace(/ (?:please|pls|svp|stp|sil vous plait)$/, '')
  const match = /^(?:price|prix|how much|quel est le prix|quel prix|ki pri|ki prix|combien|komie|komien)(?: (?:(?:for|of|is|du|de la|de|pou|pour) )?(?:(?:the|le|la) )?(.+))?$/.exec(question)
  if (!match) return null
  const subject = match[1]
  if (!subject || /^(?:is it|is this|is that|this|that|it|c est|ca|sa)$/.test(subject)) return freshAdProduct ?? null
  const matches = exactSalesProducts(subject.replace(/^l /, ''), catalogue)
  return matches.length === 1 ? matches[0] : null
}

export function namedSalesProducts<T extends Product>(text: string, catalogue: T[]): T[] {
  const phrase = ` ${key(text)} `
  const hits = catalogue.flatMap((product) => salesProductLabels(product)
    .filter((label) => label.length > 1 && phrase.includes(` ${label} `))
    .map((label) => ({ product, label })))
  const ids = new Set(hits.filter(({ label }) => !hits.some((other) => other.label !== label && ` ${other.label} `.includes(` ${label} `))).map(({ product }) => product.id))
  return catalogue.filter((product) => ids.has(product.id))
}

const BUCKET_COUNT = '(?:[1-9][0-9]?|one|two|three|enn|un|une|deux|trois) buckets?'
const BUCKET_QUOTE = new RegExp(`^(?:buckets?|${BUCKET_COUNT})$`)
const BUCKET_TURN = new RegExp(`^(?:(?:hello|hi|bonjour|salut) )?(?:(?:(?:i |we )?(?:need|want(?: to (?:order|buy))?|would like|will take)|mo (?:le|bizin|pran)|je (?:veux|prends|voudrais)) )?${BUCKET_COUNT}(?: (?:please|pls|svp|stp))?$`)

export function resolveSalesRequest<T extends Product>(customerTexts: string[], extracted: string | null, catalogue: T[], currentAdProduct?: T | null): { product: T | null; detail: string | null } {
  const phrase = key(extracted ?? '')
  const quoteIndex = phrase ? customerTexts.findIndex((text) => ` ${key(text)} `.includes(` ${phrase} `)) : -1
  const bucketSubject = currentAdProduct && /\b(?:500g waterproof sealer|bucket)\b/.test(key(currentAdProduct.name))
  const isQuantityOnly = bucketSubject && quoteIndex >= 0 && BUCKET_QUOTE.test(phrase) && BUCKET_TURN.test(key(customerTexts[quoteIndex]))
  if (isQuantityOnly && !namedSalesProducts(phrase, catalogue).some((product) => product.id !== currentAdProduct.id)) {
    return resolveSalesRequest(customerTexts, null, catalogue)
  }
  if (quoteIndex >= 0) {
    const exact = exactSalesProducts(phrase, catalogue)
    const named = exact.length ? exact : namedSalesProducts(phrase, catalogue)
    if (named.length === 1) {
      const laterMentions = customerTexts.slice(0, quoteIndex).filter((text) => !/\b(?:don.t want|do not want|not the|pa (?:le|ole|oule)|pas le|pas la)\b/i.test(text))
      if (laterMentions.some((text) => namedSalesProducts(text, catalogue).some((product) => product.id !== named[0].id))) {
        return { product: null, detail: 'The customer mentioned another product more recently. Confirm which item they want.' }
      }
      return { product: named[0], detail: null }
    }
    return { product: null, detail: `The customer named “${(extracted ?? '').slice(0, 80)}”, but it does not identify one catalogue product.` }
  }
  for (const text of customerTexts) {
    const named = namedSalesProducts(text, catalogue)
    if (named.length === 1) return { product: named[0], detail: null }
    if (named.length > 1) return { product: null, detail: 'The customer mentioned several products. Confirm which one they want before replying.' }
  }
  return { product: null, detail: null }
}

type Period = { effective_status?: string; start_time?: string; end_time?: string; stop_time?: string }
type DayPart = { days?: number[]; start_minute?: number; end_minute?: number; timezone_type?: string }
export type MetaSaleAd = {
  id: string
  name?: string
  effective_status?: string
  accountTimezone?: string
  creative?: { effective_object_story_id?: string; object_story_spec?: { page_id?: string } }
  adset?: Period & { adset_schedule?: DayPart[] }
  campaign?: Period & { name?: string }
}

function insideWindow(period: Period | undefined, now: number, needsStart: boolean): boolean {
  if (period?.effective_status !== 'ACTIVE') return false
  const start = period.start_time ? Date.parse(period.start_time) : needsStart ? NaN : -Infinity
  const endTime = period.end_time || period.stop_time
  const end = endTime ? Date.parse(endTime) : Infinity
  return start <= now && now < end
}

function scheduledInMauritiusToday(ad: MetaSaleAd, now: number): boolean {
  const schedule = ad.adset?.adset_schedule
  if (!schedule?.length) return true
  const day = new Date(now + 4 * 60 * 60_000).getUTCDay()
  // A lead can reply between ad slots. Day-parting only gates the local day;
  // a paused ad or an expired campaign/ad-set window is still ineligible.
  return schedule.some(({ days, start_minute: start, end_minute: end, timezone_type: zone }) => (
    (zone === 'USER' || (zone === 'ADVERTISER' && ad.accountTimezone === 'Indian/Mauritius'))
    && days?.includes(day) && typeof start === 'number' && typeof end === 'number'
    && Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= 1440
  ))
}

export function activeSalesAd(ad: MetaSaleAd, pageId: string, now: number): boolean {
  const storyPage = ad.creative?.effective_object_story_id?.match(/^(\d+)_\d+$/)?.[1]
  const creativePage = ad.creative?.object_story_spec?.page_id
  return ad.effective_status === 'ACTIVE' && (storyPage === pageId || creativePage === pageId)
    && (!storyPage || storyPage === pageId) && (!creativePage || creativePage === pageId)
    && insideWindow(ad.campaign, now, false) && insideWindow(ad.adset, now, true)
    && scheduledInMauritiusToday(ad, now)
}

export function salesAdIsSource(ad: MetaSaleAd, scope: Pick<Offer, 'requiredAdId' | 'requiredPostId'>): boolean {
  return (!scope.requiredAdId || ad.id === scope.requiredAdId)
    && (!scope.requiredPostId || ad.creative?.effective_object_story_id === scope.requiredPostId)
}

export function matchesSalesAd(ad: MetaSaleAd, labels: ReadonlySet<string>, mappedAdIds: ReadonlySet<string>): boolean {
  const adLabel = key(productFromAdName(ad.name) ?? '')
  if (labels.has(adLabel)) return true
  if (mappedAdIds.has(ad.id)) return true
  const genericAdName = !adLabel || /^\d+$/.test(adLabel) || /^(?:ad|reel|video|creative|image|photo) ?\d*$/.test(adLabel)
  return genericAdName && labels.has(key(productFromCampaignName(ad.campaign?.name) ?? ''))
}

/**
 * Price and quantity sanity for a verified offer. Stock is deliberately NOT
 * checked here: the owner only runs an ad for a product that is in stock, so
 * the running ad verified in sales-offers.ts IS the stock evidence. The
 * catalogue counts cannot be used for it anyway - `quantity` 0 means "never
 * counted" (lib/orders/quick-order.ts), and reading it as empty held 245
 * in-stock replies on 24 Nov (Bath Mat, Clean Wax).
 */
export function salesPriceIssue(product: QuickOrderProduct, qty: number, quoted: number): string | null {
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QUICK_ORDER_QTY) return 'The requested quantity needs review.'
  const current = priceFor(product, qty)
  if (!Number.isFinite(current) || current <= 0) return 'No current selling price is set.'
  if (Math.round(current * 100) !== Math.round(quoted * 100)) return 'The catalogue price changed or does not match the draft.'
  return null
}
