import type { SupabaseClient } from '@supabase/supabase-js'
import { verifiedAddress, type DeliveryAddressFields } from './delivery-address'
import { localityConflict, localityEvidence, normaliseLocality } from './inbox/locality-match'
import { fetchAll } from './supabase/fetch-all'

/** This is a second check of the original booking, never a new address inference. */
export type AddressCandidate = DeliveryAddressFields & {
  id: string
  locality: string | null
  rider_id?: string | null
  active_date?: string | null
  stock_out?: boolean | null
  status?: string | null
  sales_type?: string | null
}

type Booking = { delivery_id: string; plan: unknown; customer_text: string | null; review: unknown }
type ReviewResult = { holds: Map<string, string>; unavailable: boolean }

export const ADDRESS_CHECK_UNAVAILABLE = 'Could not check the original booking. Retry or verify the exact locality and landmark in Confirmation calls.'
export const ADDRESS_CHECK_REQUIRED = 'Verify the exact locality and a street or landmark with the client in Confirmation calls before dispatch.'

function dataObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return null }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function needsLookup(row: AddressCandidate) {
  return row.sales_type === 'sale' && (row.status === 'pending' || row.status === 'assigned')
    && !row.stock_out && !!row.locality?.trim() && !verifiedAddress(row)?.detail?.trim()
}

export function addressReviewReason(row: AddressCandidate, booking: Booking): string | null {
  if (!needsLookup(row) || booking.delivery_id !== row.id) return null
  const plan = dataObject(booking.plan)
  const chosen = plan?.region
  if (typeof chosen !== 'string' || !chosen.trim() || normaliseLocality(chosen) !== normaliseLocality(row.locality!)) return null

  // Only a creation has a plan. A subsequent amendment can have the same delivery_id
  // and an assist snapshot, but must not be mistaken for the original booking.
  const review = dataObject(booking.review)
  if (review?.status === 'unresolved' && review.locality == null) return 'The AI could not verify the delivery area. ' + ADDRESS_CHECK_REQUIRED
  if (review && typeof review.locality === 'string' && normaliseLocality(review.locality) === normaliseLocality(chosen)) {
    if (review.status === 'verified') return null
    if (review.status === 'check' || review.status === 'unresolved') return 'The AI could not verify the delivery area. ' + ADDRESS_CHECK_REQUIRED
  }

  // Historical customer_text is just the final message. A phone number or “yes”
  // says nothing about the address supplied earlier. Only positive conflicts count.
  const address = typeof plan?.notes === 'string' ? plan.notes.match(/(?:^|[|\n])\s*Address:\s*([^|\n]+)/i)?.[1] : null
  for (const text of [booking.customer_text, address]) {
    const evidence = localityEvidence(text)
    if (!evidence) continue
    // An isolated "Bois Chéri" was also mapped to unrelated Grand Bay.
    // A longer message may contain a street, suburb or a second destination.
    const bareNamesake = evidence.family === 'bois-cheri' && !evidence.locality &&
      /^(?:(?:at|in|to|a|kot|dan|address|adresse|deliver to) )?bois cheri(?: please| svp)?$/.test(normaliseLocality(text ?? ''))
    if (!bareNamesake && !localityConflict(text, chosen)) continue
    return (evidence.family === 'bassin' ? 'Check for confusion between Bassin, Beau Bassin and Grand Bassin. ' : 'Check which Bois Chéri the client means. ') + ADDRESS_CHECK_REQUIRED
  }
  return null
}

const BATCH_SIZE = 120

/** Run bounded, independent batches so one unavailable history read cannot clear a known conflict. */
export async function loadAddressReviews(db: SupabaseClient, orders: readonly AddressCandidate[], day?: string, printed?: ReadonlySet<string>): Promise<ReviewResult> {
  const holds = new Map<string, string>()
  const candidates = new Map(orders.filter((row) => needsLookup(row) && !printed?.has(row.id)).map((row) => [row.id, row]))
  const ids = [...candidates.keys()]
  let unavailable = false
  let cursor = 0
  const worker = async () => {
    while (cursor < ids.length) {
      const batch = ids.slice(cursor, cursor + BATCH_SIZE)
      cursor += BATCH_SIZE
      try {
        const rows = await fetchAll<Booking>((from, to) => db.from('inbox_ai_agent_actions')
          .select('delivery_id, customer_text, plan:order, review:assist->addressReview')
          .in('delivery_id', batch).order('id').range(from, to))
        const seen = new Set<string>()
        for (const booking of rows) {
          const row = candidates.get(booking.delivery_id)
          if (!row || seen.has(row.id) || !dataObject(booking.plan)?.region) continue
          seen.add(row.id)
          const reason = addressReviewReason(row, booking)
          if (reason) holds.set(row.id, reason)
        }
      } catch {
        unavailable = true
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, Math.ceil(ids.length / BATCH_SIZE)) }, worker))

  // A printed or loaded delivery stays with its rider. Only check sheets for
  // actual conflicts and only for their rider and scheduled round.
  if (!printed && holds.size) {
    const check = [...holds.keys()].map((id) => candidates.get(id)!).filter((row) => row.rider_id && (row.active_date || day))
    if (check.length) {
      try {
        const dates = [...new Set(check.map((row) => row.active_date || day!))]
        const riders = [...new Set(check.map((row) => row.rider_id!))]
        const issues = await fetchAll<{ sheet_date: string; rider_id: string; orders: unknown }>((from, to) => db.from('rider_sheet_issues')
          .select('sheet_date, rider_id, orders').in('sheet_date', dates).in('rider_id', riders).order('id').range(from, to))
        for (const issue of issues) {
          if (!Array.isArray(issue.orders)) continue
          for (const item of issue.orders) {
            const row = candidates.get(item?.id)
            if (row && row.rider_id === issue.rider_id && (row.active_date || day) === issue.sheet_date) holds.delete(row.id)
          }
        }
      } catch {
        unavailable = true
      }
    }
  }
  if (unavailable) console.warn('[dispatch-address] Some booking or printed sheet history could not be checked.')
  return { holds, unavailable }
}

/** Re-read only the selected orders. The existing RPC still checks their revisions atomically. */
export async function checkAddressShortcuts(db: SupabaseClient, ids: readonly string[]): Promise<ReviewResult> {
  const selected: AddressCandidate[] = []
  try {
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      const { data, error } = await db.from('deliveries')
        .select('id, status, sales_type, stock_out, active_date, rider_id, locality, delivery_verified_addresses(detail, locality, verified_at)')
        .in('id', ids.slice(i, i + BATCH_SIZE))
      if (error) throw error
      selected.push(...(data ?? []))
    }
  } catch {
    return { holds: new Map(), unavailable: true }
  }
  return loadAddressReviews(db, selected)
}

/** Called after the existing current-round checks. Historical views do not use this filter. */
export async function checkedDispatchRows<T extends AddressCandidate>(db: SupabaseClient, rows: T[], day: string): Promise<T[]> {
  const { holds } = await loadAddressReviews(db, rows, day)
  return holds.size ? rows.filter((row) => !holds.has(row.id)) : rows
}
