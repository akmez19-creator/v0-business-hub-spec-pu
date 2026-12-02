import { NON_PAYOUT_SALES_TYPES } from './types'
import { muToday } from './business-date'
import { addDays, mondayOf } from './allocation/week'

/** Mauritius week (Monday) and month bounds; the server clock is UTC. */
export function muMonths(today: string = muToday()) {
  const thisMonthStart = `${today.slice(0, 8)}01`
  const lastMonthEnd = addDays(thisMonthStart, -1)
  return { today, weekStart: mondayOf(today), thisMonthStart, lastMonthStart: `${lastMonthEnd.slice(0, 8)}01`, lastMonthEnd }
}

/**
 * The ONE rule for "paid deliveries" on the contractor / rider / team screens,
 * the same as the TV wall, Finance and Rider pay (lib/rider-pay.ts):
 *
 * - counted on the day DELIVERED (`active_date`), not the booked day. Rows come
 *   back with `delivery_date` = `active_date`, so the screens' existing
 *   one-per-client keys (`name|phone|delivery_date`) keep working unchanged;
 * - every row, read page by page (a single read stops at 1,000 rows);
 * - exchange / trade-in / drop-off / refund / free item are not paid.
 *
 * Owner, 2 Dec: Kavish's own calendar matched this rule on 17 of 20 days and
 * on the month (383 vs 384); by booked day it was off almost every day.
 */
export type PaidDeliveryRow = {
  /** May be blank in the data; every caller guards with `|| ''`. */
  customer_name: string
  contact_1: string
  /** The day delivered (`active_date`). */
  delivery_date: string
  rider_id: string
}

type Db = { from: (table: string) => any }

export async function readPaidDeliveries(
  db: Db,
  opts: { riderIds: string[]; from: string; to?: string },
): Promise<PaidDeliveryRow[]> {
  if (opts.riderIds.length === 0) return []
  const rows: (PaidDeliveryRow & { sales_type: string | null })[] = []
  for (let page = 0; ; page += 1) {
    let q = db
      .from('deliveries')
      .select('id, customer_name, contact_1, delivery_date:active_date, rider_id, sales_type')
      .in('rider_id', opts.riderIds)
      .eq('status', 'delivered')
      .gte('active_date', opts.from)
    if (opts.to) q = q.lte('active_date', opts.to)
    const { data, error } = await q.order('id').range(page * 1000, page * 1000 + 999)
    if (error) throw new Error(`Could not read deliveries: ${error.message}`)
    rows.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return rows.filter((r) => !NON_PAYOUT_SALES_TYPES.includes(r.sales_type as (typeof NON_PAYOUT_SALES_TYPES)[number]))
}

/**
 * The contractor riding his own round: the rider with the same login, else a
 * rider with NO login of its own carrying the contractor's name (KAVISH /
 * JEFFREY / AZHAR: without this their own deliveries showed as "Riders Paid").
 * A rider with its own login is a different person even with the same name:
 * Kheyur drives as HISHAAM under his own login and is paid as Hishaam's rider.
 */
export function findContractorAsRider<R extends { id: string; name?: string | null; profile_id?: string | null }>(
  riders: R[] | null | undefined,
  contractor: { name?: string | null; profile_id?: string | null },
): R | null {
  const list = riders || []
  const norm = (s?: string | null) => (s || '').trim().toLowerCase()
  return (
    list.find((r) => !!r.profile_id && r.profile_id === contractor.profile_id) ||
    (norm(contractor.name) ? list.find((r) => !r.profile_id && norm(r.name) === norm(contractor.name)) : undefined) ||
    null
  )
}
