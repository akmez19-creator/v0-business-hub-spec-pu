'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'

const DENOMS = [2000, 1000, 500, 200, 100, 50, 25, 20, 10, 5, 1] as const
export type Denoms = Record<(typeof DENOMS)[number], number>

/**
 * Edit a cash count AFTER collection (storekeeper / admin). The expected amount is recomputed from the orders
 * (a payment method corrected later changes it), the denominations are re-entered, and both the session and
 * the counting row on the deliveries are rewritten so Balance, Cash collection and the contractor's page agree.
 */
export async function recountCollectedCash(input: { contractorId: string; date: string; denoms: Partial<Denoms>; note?: string }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) return { error: 'Only the storekeeper or an admin can edit a count' }

  const counted = DENOMS.reduce((t, d) => t + d * Math.max(0, Math.floor(Number(input.denoms[d] ?? 0))), 0)
  const { data: rows } = await db
    .from('deliveries')
    .select('id, payment_cash, contractor_cash_counted_at')
    .eq('contractor_id', input.contractorId)
    .eq('active_date', input.date)
    .eq('status', 'delivered')
    .neq('payment_cash', 0)
  if (!rows?.length) return { error: 'No cash orders for that contractor on that day' }
  const expected = rows.reduce((t, r) => t + Number(r.payment_cash || 0), 0)
  const now = new Date().toISOString()
  const denomsFormatted = Object.fromEntries(DENOMS.map((d) => [`denomination_${d}`, Math.max(0, Math.floor(Number(input.denoms[d] ?? 0)))]))
  const status = counted === expected ? 'matched' : counted > expected ? 'over' : 'short'

  // One row carries the count for the whole day (the others hold 0) - keep that convention.
  const holder = rows.find((r) => r.contractor_cash_counted_at) ?? rows[0]
  await db.from('deliveries').update({ contractor_cash_counted: 0, contractor_cash_denoms: null, contractor_cash_counted_at: now }).in('id', rows.map((r) => r.id))
  await db.from('deliveries').update({ contractor_cash_counted: counted, contractor_cash_denoms: denomsFormatted, contractor_cash_counted_at: now }).eq('id', holder.id)

  const { data: session } = await db.from('cash_collection_sessions').select('id, notes').eq('contractor_id', input.contractorId).eq('collection_date', input.date).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const patch = {
    expected_cash: expected, collected_cash: counted, ...denomsFormatted, status,
    shortage: counted < expected ? expected - counted : 0, surplus: counted > expected ? counted - expected : 0,
    notes: [session?.notes, `Count edited ${now.slice(0, 16).replace('T', ' ')} UTC: Rs ${counted} vs expected Rs ${expected}${input.note ? ` - ${input.note}` : ''}`].filter(Boolean).join(' | '),
    updated_at: now,
  }
  if (session) await db.from('cash_collection_sessions').update(patch).eq('id', session.id)
  else await db.from('cash_collection_sessions').insert({ contractor_id: input.contractorId, collection_date: input.date, collected_by: user.id, ...patch })

  for (const p of ['/dashboard/storekeeper/cash-collection', '/dashboard/storekeeper/balance', '/dashboard/contractors/cash-collection']) revalidatePath(p)
  return { success: true, counted, expected, status }
}
