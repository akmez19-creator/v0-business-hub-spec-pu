import { namedSalesProducts, salesOfferLabels, type SalesScope } from '@/lib/inbox-ai-agent/sales-policy'
import type { PromptCatalogueProduct } from './assist-prompt'
import { normalise } from './name-match'
import { priceFor, setSize } from '@/lib/orders/quick-order'
import type { AttachmentTurn } from './attachment-reader'

const dispenser = 'soap dispenser scrubber set of 3'
const request = /^(?:(?:hi|hello)[,!. ]+)?can i have the dish ?washer dispenser[,?.! ]+(?:please )?call me on (?:\+?230[ -]?)?5(?:[ -]?\d){7}(?:[, ]+(?:please|thanks|thank you))?[.!]*$/i

// The number here is a callback request. It is not proof of the identity
// on a delivery, even when an open order has exactly the same number.
export function adCallback(input: {
  message: AttachmentTurn
  pageId?: string | null
  adId?: string | null
  clickedAt: string | null
  earlier: { clickedAt: string }[]
  savedProduct: PromptCatalogueProduct | null
  adLabel?: string | null
  catalogue: PromptCatalogueProduct[]
}) {
  const { message, adId, savedProduct: product, catalogue } = input
  const text = message.text?.trim().replace(/ +/g, ' ')
  if (message.from !== 'customer' || message.attachments?.length || !text || text.length > 180 || !request.test(text)) return null
  // A missing or competing ad should never reopen the order lookup for
  // this callback. Keep the request with a person until the item is clear.
  const review = {
    success: true, replyOnly: true, readyToOrder: false, addition: false, order: null, reply: '',
    notice: 'Check the advertised item and callback number before replying. Leave existing orders unchanged.',
  }
  const click = Date.parse(input.clickedAt ?? '')
  const elapsed = Date.parse(message.createdAt ?? '') - click
  if (!adId || !/^\d+$/.test(adId) || !/^\d+$/.test(input.pageId ?? '') ||
      !Number.isFinite(elapsed) || elapsed < -60_000 || elapsed > 600_000 ||
      input.earlier.some(other => !(Date.parse(other.clickedAt) < click))) return review
  // Use only the Page's saved exact/strong link. Never create a general
  // product alias or treat this wording as permission to place an order.
  if (!product || product.sold_out || normalise(product.name) !== dispenser ||
      normalise(input.adLabel ?? '') !== dispenser ||
      namedSalesProducts(text, catalogue).some(p => p.id !== product.id)) return review
  const qty = setSize(product) || 1
  const amount = priceFor(product, qty)
  if (!Number.isFinite(amount) || amount <= 0) return review
  const salesScope: SalesScope = {
    kind: 'offer', productId: product.id, productName: product.name, qty, amount,
    requiredAdId: adId, labels: salesOfferLabels(product, catalogue),
  }
  return {
    success: true, replyOnly: true, intent: 'other', readyToOrder: false, addition: false,
    order: null, servedBy: null, notice: null, salesScope,
    reply: 'Thanks, we’ve received your request for a call. Is the Soap Dispenser Scrubber set of 3 in the ad the one you mean?',
  }
}
