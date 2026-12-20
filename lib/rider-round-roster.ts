import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'
import { checkedDispatchRows } from './dispatch-address'
import { muToday } from './business-date'
import { ROUND_CALL_FIELDS } from './confirmation-calls'
import { createAdminClient } from './supabase/server'
import { canDispatchOrder, isOpenRoundOrder } from './stock/live-opening-rows'

// First full round under the phone-confirmation rule. Older rounds remain as recorded.
const FIRST_GATED_ROUND = '2026-11-23'

type ScopedDelivery = {
  id: string
  rider_id: string | null
  status: string | null
}

export async function findRiderMapDate(db: SupabaseClient, riderIds: string[], today: string): Promise<string> {
  if (!riderIds.length) return today
  const dates = () => db.from('deliveries').select('active_date').in('rider_id', riderIds).neq('status', 'cancelled')
  const { data: next, error } = await dates().gte('active_date', today).order('active_date').limit(1).maybeSingle()
  if (error) throw new Error('Could not find the next delivery route.')
  if (next?.active_date) return next.active_date
  const { data: last, error: historyError } = await dates().lt('active_date', today).order('active_date', { ascending: false }).limit(1).maybeSingle()
  if (historyError) throw new Error('Could not find the previous delivery route.')
  return last?.active_date ?? today
}

export async function filterRiderRound<T extends ScopedDelivery>(orders: T[], date: string): Promise<T[]> {
  const visible = orders.filter((order) => order.status !== 'cancelled')
  if (date < FIRST_GATED_ROUND) return visible

  const candidates = visible.filter((order) => order.rider_id && isOpenRoundOrder(order))
  const eligible = new Map<string, string>()
  if (candidates.length) {
    const db = createAdminClient()
    // Look up readiness only for orders already read through the caller's rider/contractor scope.
    for (let i = 0; i < candidates.length; i += 200) {
      const { data, error } = await db.from('deliveries')
        .select(`id, rider_id, status, sales_type, no_stock, locality, stock_out, delivery_verified_addresses(detail, locality, verified_at), ${ROUND_CALL_FIELDS}`)
        .eq('active_date', date)
        .in('id', candidates.slice(i, i + 200).map((order) => order.id))
      if (error) throw new Error('Could not verify which orders are ready for this delivery round.')
      const ready = (data ?? []).filter(canDispatchOrder)
      for (const order of date < muToday() ? ready : await checkedDispatchRows(db, ready, date)) {
        if (order.rider_id) eligible.set(order.id, order.rider_id)
      }
    }
  }

  return visible.filter((order) => !isOpenRoundOrder(order) || (order.rider_id !== null && eligible.get(order.id) === order.rider_id))
}
