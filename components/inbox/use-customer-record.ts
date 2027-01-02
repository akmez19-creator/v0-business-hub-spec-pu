'use client'

/**
 * One SWR read of /api/clients/rating shared by the history card and the
 * Quick Order prefill, so both always describe the same customer record.
 */

import useSWR from 'swr'
import { rideableOrders } from '@/lib/inbox/ride-with'

export type OpenOrder = {
  id: string
  products: string | null
  qty: number | null
  amount: number
  deliveryDate: string | null
  originalDeliveryDate?: string | null
  requestedDeliveryDate?: string | null
  awaitingDateValidation?: boolean
  createdAt: string
  status: string
  agent: string | null
  customerName: string | null
  contact2: string | null
  locality: string | null
  notes: string | null
  business: string | null
  /** Set when this row is itself an add-on riding with another open order. */
  parentDeliveryId: string | null
  /** Public /reply/[token] page: proforma before delivery, invoice after. */
  receiptUrl?: string | null
}

/**
 * The open order a new item should ride with: the earliest root order (not an
 * add-on itself) that is still ahead and in the same business, so every add-on
 * points at the same drop. Past-dated pending orders and the other business's
 * orders stay listed for duplicate checks but are never the target.
 */
export function primaryOpenOrder(open: OpenOrder[] | undefined, today: string, business?: string | null): OpenOrder | null {
  const candidates = rideableOrders(open, today, business)
  if (!candidates.length) return null
  const roots = candidates.filter(o => !o.parentDeliveryId)
  const pool = roots.length ? roots : candidates
  return [...pool].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0] ?? null
}

/** Fields an add-on inherits from the order it rides with; the agent may still edit them. */
export function prefillFromOpenOrder(order: OpenOrder, regions: readonly string[]) {
  const wanted = order.locality?.trim().toLowerCase()
  const region = wanted ? regions.find(r => r.trim().toLowerCase() === wanted) ?? '' : ''
  return {
    customerName: order.customerName?.trim() ?? '',
    contact2: localMobile(order.contact2) ?? '',
    region,
    notes: order.notes?.trim() ?? '',
    deliveryDate: order.deliveryDate ?? '',
  }
}

export type LastDelivery = {
  id: string
  /** History stays visible even if its destination was specific to that drop. */
  addressReusable?: boolean
  customerName: string | null
  contact2: string | null
  locality: string | null
  notes: string | null
  products: string | null
  status: string
  createdAt: string
  pastOrders: number
  /** Public /reply/[token] page: proforma before delivery, invoice after. */
  receiptUrl?: string | null
}

export type CustomerRecord = {
  found: boolean
  rating?: string
  name?: string | null
  totalOrders?: number
  delivered?: number
  cms?: number
  lastOrderDate?: string | null
  openOrders?: OpenOrder[]
  lastDelivery?: LastDelivery | null
  /** The thread had no number: this customer was identified by name alone. */
  matchedByName?: boolean
  /** The name belongs to more than one number, so no record could be trusted. */
  nameAmbiguous?: boolean
  phone?: string
}

/** Local Mauritian mobile (8 digits from 5), from the order phone or the wa_id. */
export function localMobile(raw: string | null | undefined): string | null {
  if (!raw) return null
  let digits = raw.replace(/\D/g, '')
  if (digits.length === 11 && digits.startsWith('230')) digits = digits.slice(3)
  return /^5\d{7}$/.test(digits) ? digits : null
}

const fetcher = async (url: string): Promise<CustomerRecord> => {
  const res = await fetch(url)
  if (!res.ok) throw new Error('lookup failed')
  return res.json()
}

/**
 * The customer behind this thread, by phone when we have one and otherwise by
 * name. A Messenger thread carries no number, so without the name fallback a
 * returning customer's open order stays invisible and the agent is told nothing
 * exists - the state Ashvin Allock's thread was in while he asked for a second
 * product with a pending Grip Tape order already on the books.
 */
/** Channel placeholders stand for "we don't know", so they must never be a lookup key. */
const PLACEHOLDER_NAMES = new Set(['facebook user', 'instagram user', 'unknown'])

export function useCustomerRecord(lookup: string | null, name?: string | null) {
  const trimmed = name?.trim() ?? ''
  // A single word is too weak to identify a person by name alone.
  const usable = trimmed.length >= 4 && trimmed.includes(' ') && !PLACEHOLDER_NAMES.has(trimmed.toLowerCase())
  const byName = !lookup && usable ? trimmed : null
  const key = lookup
    ? `/api/clients/rating?phone=${encodeURIComponent(lookup)}`
    : byName
      ? `/api/clients/rating?name=${encodeURIComponent(byName)}`
      : null
  return useSWR<CustomerRecord>(key, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
}

/**
 * The order fields a past delivery can prefill; `region` only when it is in the
 * active locality list. `phoneOnFile` is the record's number when the thread
 * itself had none (matched by name): a returning Messenger customer is not asked
 * to retype it - the AI confirmation states it so they can correct it instead.
 */
export function prefillFromLastDelivery(last: LastDelivery, regions: readonly string[], phoneOnFile?: string | null, hasCurrentDrop = false) {
  // The live drop may be going to work while the previous order went home.
  // Leave its locality and rider instructions to prefillFromOpenOrder.
  const wanted = !hasCurrentDrop && last.addressReusable === true ? last.locality?.trim().toLowerCase() : null
  const region = wanted ? regions.find(r => r.trim().toLowerCase() === wanted) ?? '' : ''
  return {
    fields: {
      customerName: last.customerName?.trim() ?? '',
      contact1: localMobile(phoneOnFile) ?? '',
      contact2: localMobile(last.contact2) ?? '',
      region,
      notes: region ? last.notes?.trim() ?? '' : '',
    },
    localityNotInList: Boolean(wanted) && !region,
  }
}
