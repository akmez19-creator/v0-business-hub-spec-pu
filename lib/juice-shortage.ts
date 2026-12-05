import { SYSTEM_LIVE_FROM } from './business-date'

/**
 * JUICE SHORTAGE (owner, 5 Dec: "the shortage need to consider the shortage for juice also").
 * A client who paid by Juice paid the rider; the contractor then sends ONE transfer per batch (reference +
 * declared amount, see payment-confirmation). Per round day:
 *   expected = Juice of the delivered orders of that day
 *   sent     = Juice of those orders that went into a transfer, minus what a transfer declared below
 *              the orders it covers (Hishaam: batch of Rs 3,346 declared Rs 2,871 = Rs 475 short)
 * A round's Juice may be sent the next day; from the day after, what was not sent is short.
 */
export interface JuiceDay {
  /** Round day (the deliveries' day). */
  date: string
  expected: number
  sent: number
}

export interface JuiceRow {
  contractor_id: string | null
  active_date: string
  payment_juice: number | string | null
  juice_transferred_at: string | null
  juice_transfer_amount: number | string | null
}

const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

/** Juice not sent counts as short once the round is older than yesterday. */
export const juiceIsDue = (date: string, today: string) => date < shiftDay(today, -1)

/** What is short on one round day (0 when all was sent). */
export const juiceShort = (d: JuiceDay) => Math.max(0, Math.round(d.expected - d.sent))

export function juiceDaysByContractor(rows: JuiceRow[]): Map<string, JuiceDay[]> {
  const days = new Map<string, Map<string, JuiceDay>>()
  const batches = new Map<string, { contractor: string; covered: number; declared: number | null; last: string }>()
  for (const r of rows) {
    const juice = Number(r.payment_juice || 0)
    if (!r.contractor_id || juice <= 0) continue
    const date = String(r.active_date).slice(0, 10)
    const mine = days.get(r.contractor_id) ?? new Map<string, JuiceDay>()
    const day = mine.get(date) ?? { date, expected: 0, sent: 0 }
    day.expected += juice
    if (r.juice_transferred_at) {
      day.sent += juice
      const key = `${r.contractor_id}|${r.juice_transferred_at}`
      const b = batches.get(key) ?? { contractor: r.contractor_id, covered: 0, declared: null, last: date }
      b.covered += juice
      if (r.juice_transfer_amount != null && Number(r.juice_transfer_amount) > 0) b.declared = Number(r.juice_transfer_amount)
      if (date > b.last) b.last = date
      batches.set(key, b)
    }
    mine.set(date, day)
    days.set(r.contractor_id, mine)
  }
  // A transfer that declared less than its orders: the gap is short on the batch's last round.
  for (const b of batches.values()) {
    if (b.declared === null || b.declared >= b.covered) continue
    const day = days.get(b.contractor)?.get(b.last)
    if (day) day.sent -= b.covered - b.declared
  }
  return new Map([...days].map(([k, m]) => [k, [...m.values()].sort((a, b) => a.date.localeCompare(b.date))]))
}

type Db = { from: (t: string) => any } // eslint-disable-line @typescript-eslint/no-explicit-any

/** Delivered Juice orders since the system went live (paged: a month is ~1,300 rows). */
export async function loadJuiceDays(db: Db, contractorId?: string): Promise<Map<string, JuiceDay[]>> {
  const rows: JuiceRow[] = []
  for (let from = 0; from < 50_000; from += 1000) {
    let q = db.from('deliveries').select('contractor_id, active_date, payment_juice, juice_transferred_at, juice_transfer_amount')
      .eq('status', 'delivered').gt('payment_juice', 0).gte('active_date', SYSTEM_LIVE_FROM)
    if (contractorId) q = q.eq('contractor_id', contractorId)
    const { data, error } = await q.order('id').range(from, from + 999)
    if (error) throw new Error('Could not read the Juice payments')
    rows.push(...((data ?? []) as JuiceRow[]))
    if ((data?.length ?? 0) < 1000) break
  }
  return juiceDaysByContractor(rows)
}
