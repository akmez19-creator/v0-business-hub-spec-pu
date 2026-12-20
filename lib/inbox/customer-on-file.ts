/**
 * The number and address a returning customer already gave us, found from the
 * profile name when the thread itself carries no number (Messenger, comments).
 *
 * Same rule as /api/clients/rating, which the Quick Order panel already trusts
 * for the locality, alt phone and notes prefill: a name identifies a customer
 * only when EVERY delivery under it carries the same number. Measured 23 Sep:
 * 2,265 of 2,287 messenger names present in deliveries resolve to one phone;
 * the 22 that do not are two different people and get nothing.
 *
 * Marie-Ange Nayna Nauvel, 9 Oct: her Spatula Tongs confirmation (31 Aug) was
 * on this very thread, the panel had found her and filled Sodnac, yet the draft
 * still asked "Kindly share your contact number and delivery address" because
 * the draft route only knew a number typed in the transcript or a WhatsApp line.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { mayReuseLastAddress } from './address-history'

export type CustomerOnFile = { phone: string; locality: string | null; addressNeedsReview?: boolean }

/** Channel placeholders stand for "we don't know", so they must never be a lookup key. */
const PLACEHOLDER_NAMES = new Set(['facebook user', 'instagram user', 'unknown'])

/** A full name (two words or more), not a placeholder and not a phone number shown as the name. */
export function usableLookupName(name: string | null | undefined): string | null {
  const trimmed = (name ?? '').trim()
  if (trimmed.length < 4 || !trimmed.includes(' ')) return null
  if (PLACEHOLDER_NAMES.has(trimmed.toLowerCase())) return null
  if (/^\+?\d[\d\s]*$/.test(trimmed)) return null
  return trimmed
}

/**
 * The ONE local mobile every row agrees on, else null. Numbers are compared
 * after normalising ('5820 7097', '+230 58207097' and '23058207097' are the
 * same line); a landline or a second distinct number means no match.
 */
export function uniqueLocalMobile(numbers: ReadonlyArray<string | null | undefined>): string | null {
  const distinct = new Set<string>()
  for (const raw of numbers) {
    if (!raw) continue
    let digits = String(raw).replace(/\D/g, '')
    if (digits.length === 11 && digits.startsWith('230')) digits = digits.slice(3)
    if (digits.length >= 7) distinct.add(digits)
  }
  if (distinct.size !== 1) return null
  const [only] = distinct
  return /^5\d{7}$/.test(only) ? only : null
}

export async function customerOnFile(db: SupabaseClient, name: string | null | undefined): Promise<CustomerOnFile | null> {
  const lookup = usableLookupName(name)
  if (!lookup) return null
  const { data } = await db
    .from('deliveries')
    .select('id, contact_1')
    .ilike('customer_name', lookup)
    .not('contact_1', 'is', null)
    .limit(200)
  const rows = (data ?? []) as Array<{ id: string; contact_1: string | null }>
  const phone = uniqueLocalMobile(rows.map((r) => r.contact_1))
  if (!phone) return null
  // Sam Sam, 22-25 Nov: a new "Sam Sam" was booked on the number of an older Sam
  // Sam; the confirmation call reached a different person and said so. A number
  // the team has already proven wrong for this name is never reused for it.
  const { data: calls } = await db.from('order_confirmation_calls').select('delivery_id').eq('outcome', 'wrong_number').in('delivery_id', rows.map((r) => r.id).slice(0, 200))
  if (calls?.length) return null
  // Same normalised-number RPC the rating lookup uses for the prefill, so the
  // address the draft states is the one the panel shows.
  const withoutAddress = { phone, locality: null, addressNeedsReview: true }
  try {
    const { data: last, error } = await db.rpc('get_client_last_delivery', { p_phone: phone })
    const row = (last as Array<{ id: string; locality: string | null; status: string }> | null)?.[0]
    if (error || !row?.locality || !(await mayReuseLastAddress(db, row))) return withoutAddress
    return { phone, locality: row.locality.trim() }
  } catch {
    return withoutAddress
  }
}
