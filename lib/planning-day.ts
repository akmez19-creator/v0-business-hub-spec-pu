import type { SupabaseClient } from '@supabase/supabase-js'
import { muToday } from './business-date'
import { nextWorkingDay, type Holiday } from './orders/quick-order'

/** Do the vans run on `day`? (Not a Sunday, not a holiday: the day after yesterday that they run is `day` itself.) */
export function vansRunOn(day: string, holidays: Holiday[]): boolean {
  const yesterday = new Date(new Date(`${day}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10)
  return nextWorkingDay(yesterday, holidays) === day
}

/**
 * Which day to plan, given the clock. Pure, so the rule can be checked without a database.
 *
 * A day the vans do not run has no round of its own: the job is the next working day at any hour. On Sun 15 Nov
 * the screens planned "Sunday", so "Return everything" was filed under a day with no orders and Monday's Stock Out
 * did not know the vans had been emptied.
 */
export function pickPlanDay(input: { today: string; tomorrow: string; hourMU: number; vansRunToday: boolean; loadedToday: boolean }): string {
  if (!input.vansRunToday) return input.tomorrow
  if (input.hourMU < 12) return input.today
  return input.loadedToday ? input.tomorrow : input.today
}

/**
 * The day the storekeeper screens (Stock Out, Assign day) should open on.
 * In the morning: today (the vans are being loaded). Once today's round has left - loading done and past
 * midday Mauritius - the job is tomorrow, so they open on the next working day. Today stays reachable with
 * the date arrows. Owner, 4 Nov: "today's delivery already dispatched, the purpose is to plan for tomorrow".
 */
export async function planningDay(db: SupabaseClient): Promise<{ today: string; planDay: string; tomorrow: string }> {
  const today = muToday()
  const { data: s } = await db.from('extension_settings').select('holidays').eq('id', 1).single()
  const holidays = Array.isArray(s?.holidays) ? (s!.holidays as Holiday[]) : []
  const tomorrow = nextWorkingDay(today, holidays)
  const hourMU = Number(new Date().toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', hour: '2-digit', hour12: false }))
  const vansRunToday = vansRunOn(today, holidays)
  if (!vansRunToday || hourMU < 12) return { today, planDay: pickPlanDay({ today, tomorrow, hourMU, vansRunToday, loadedToday: false }), tomorrow }
  const { count } = await db.from('deliveries').select('id', { count: 'exact', head: true }).eq('active_date', today).eq('stock_out', true)
  return { today, planDay: pickPlanDay({ today, tomorrow, hourMU, vansRunToday, loadedToday: (count ?? 0) > 0 }), tomorrow }
}
