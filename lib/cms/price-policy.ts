import { createHash } from 'node:crypto'

type Numeric = string | number | null
export type PriceRequest = {
  id: string
  target_delivery_id: string
  reason: string
  status: string
  qty: Numeric
  original_qty: Numeric
  original_price: Numeric
  new_price: Numeric
  product_name: string
  rider_id: string | null
  contractor_id: string | null
  created_at: string | Date
}

export type PriceOrder = {
  id: string
  pending_modification_id: string | null
  status: string
  active_date: string | null
  rider_id: string | null
  contractor_id: string | null
  products: string | null
  amount: Numeric
  qty: Numeric
  updated_at: string | Date | null
}

export type PriceDecision = {
  deliveryId: string
  modificationId: string
  version: string
  action: 'approve' | 'reject'
  adjustedPrice?: number
}

export function validPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 &&
    Number.isSafeInteger(Math.round(value * 100)) && Math.round(value * 100) / 100 === value
}

const timestamp = (value: string | Date | null) =>
  value instanceof Date ? value.getTime() : value ? Date.parse(value) : null

// A pending product_cms request already removed the refused units. Rejecting
// the custom price keeps the reduced order and applies markProductAsCms's
// ordinary pro-rata price. The original full-order price cannot be reused.
export type PriceReviewInfo = { blocked: string } | { version: string; standardPrice: number; proposed: number; retained: number }

export function priceReview(request: PriceRequest, order: PriceOrder | undefined): PriceReviewInfo {
  if (!order || request.target_delivery_id !== order.id || request.id !== order.pending_modification_id ||
      request.reason !== 'product_cms' || request.status !== 'pending') {
    return { blocked: 'This request is no longer linked to the current order. Check its history.' } as const
  }
  if (!['pending', 'assigned'].includes(order.status) || !order.active_date) {
    return { blocked: 'This order already has a result or no active round. Check the round before correcting it.' } as const
  }
  const original = Number(request.original_qty)
  const refused = Number(request.qty)
  const retained = original - refused
  const fullPrice = Number(request.original_price)
  const proposed = Number(request.new_price)
  if (request.qty == null || !Number.isSafeInteger(refused) || refused < 0 ||
      !Number.isSafeInteger(original) || retained <= 0 || retained !== Number(order.qty) ||
      !order.products?.trim() || request.original_price == null || !validPrice(fullPrice) ||
      request.new_price == null || !validPrice(proposed) || order.amount == null || Number(order.amount) !== proposed) {
    return { blocked: 'The items or amount no longer match this request. Check the round before correcting it.' } as const
  }
  const standardPrice = Math.round((fullPrice - refused * (fullPrice / original)) * 100) / 100
  const version = createHash('sha256').update(JSON.stringify([
    request.id, request.target_delivery_id, request.product_name, original, refused, fullPrice, proposed,
    request.rider_id, request.contractor_id, timestamp(request.created_at), order.status, order.active_date,
    order.rider_id, order.contractor_id, order.products, timestamp(order.updated_at),
  ])).digest('hex')
  return { version, standardPrice, proposed, retained } as const
}
