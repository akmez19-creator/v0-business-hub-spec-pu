import { createAdminClient } from '@/lib/supabase/server'
import { SYSTEM_LIVE_FROM } from '@/lib/business-date'

/**
 * Pay of a PER-DAY rider (payment_type 'daily'): every day from SYSTEM_LIVE_FROM on which he is marked
 * present (full) / half_day (half) / absent (0), plus days with any order on his name (present unless marked),
 * plus the contractor's adjustment for the day. Returns a function giving { days, amount } for a date range.
 */
export async function loadDayPay(riderId: string, dailyRate: number) {
  const db = createAdminClient()
  const [{ data: work }, { data: orders }] = await Promise.all([
    db.from('rider_work_days').select('work_date, status, adjustment_amount').eq('rider_id', riderId).gte('work_date', SYSTEM_LIVE_FROM),
    db.from('deliveries').select('active_date').eq('rider_id', riderId).gte('active_date', SYSTEM_LIVE_FROM).in('status', ['delivered', 'cms']),
  ])
  const byDay = new Map<string, { status: string; adj: number }>()
  for (const o of orders ?? []) if (o.active_date) byDay.set(String(o.active_date).slice(0, 10), { status: 'present', adj: 0 })
  for (const w of work ?? []) byDay.set(String(w.work_date).slice(0, 10), { status: w.status as string, adj: Number(w.adjustment_amount || 0) })
  return (from?: string, to?: string) => {
    let days = 0
    let amount = 0
    for (const [day, v] of byDay) {
      if ((from && day < from) || (to && day > to)) continue
      const f = v.status === 'present' ? 1 : v.status === 'half_day' ? 0.5 : 0
      days += f
      amount += f * dailyRate + v.adj
    }
    return { days, amount }
  }
}
