import type { SupabaseClient } from '@supabase/supabase-js'
import { SYSTEM_LIVE_FROM } from './business-date'
import { isPayoutEligible, normalizeSalesType } from './types'

/**
 * WHAT A RIDER IS OWED FOR HIS DELIVERIES - the one place that counts it (16 Nov).
 *
 * Finance > Payments read every delivered order in ONE request. The API returns at most 1,000 rows per request,
 * so with 1,664 payable orders on file it showed 937 deliveries for November where 1,494 were made. It also
 * filed an order under the day it was first booked for, so orders postponed from October and delivered in
 * November were "last month".
 *
 * The rule itself is unchanged: one paid delivery per client per day per rider (two parcels at one door are one
 * journey); exchanges, trade-ins, drop-offs, refunds and free items are not paid. What changed: every row is
 * read (paged), a delivery belongs to the day it was delivered, a fixed salary is set against each month's
 * deliveries, and the trial orders before SYSTEM_LIVE_FROM are left out.
 */

/** Used when no rate was saved for a contractor (the column defaults to 0). */
export const STANDARD_RATE = 90

const NOT_PAID_LABEL: Record<string, string> = { exchange: 'exchange', trade_in: 'trade-in', drop_off: 'drop-off', refund: 'refund', free_item: 'free item' }

export type PayOrder = { id: string; order_code?: string | null; rider_id: string | null; contractor_id: string | null; customer_name: string | null; contact_1: string | null; active_date: string | null; sales_type: string | null }
/** The export receives only the decision made by the existing count. Customer identity stays here. */
export type PayOrderLine = {
  contractorId: string; rider: string; day: string; reference: string; type: string
  result: 'Counted' | 'Same client and rider that day' | 'Excluded type'
}
export type PayTransaction = {
  contractorId: string; id: string; created_at: string; reference_date: string | null
  amount: number; status: string | null; processed_by: string | null
}
export type RiderPayDetail = { orders: PayOrderLine[]; payouts: PayTransaction[] }
export type PayContractor = { id: string; name: string; rate_per_delivery: number | string | null; monthly_salary: number | string | null; is_active?: boolean | null }
export type PayRider = { id: string; name: string; contractor_id: string | null }

export type PayDay = { day: string; orders: number; deliveries: number }
/** Days of one Monday-to-Saturday week that fall in the month; `from` / `to` are its first and last working day. */
export type PayWeek = { from: string; to: string; orders: number; deliveries: number; days: PayDay[] }
export type PayMonth = {
  /** 'YYYY-MM' */
  month: string
  orders: number
  deliveries: number
  /** deliveries x rate */
  value: number
  salary: number
  /** What the deliveries of this month add to the amount owed: all of `value`, or only the part above the salary. */
  due: number
  weeks: PayWeek[]
}

/**
 * ONE PAY WEEK (owner, 16 Nov: "payment is done by week"): Monday to Saturday, never cut at the end of a month.
 * What was paid out is set against the OLDEST unpaid week first, so a week reads paid once the money covers it.
 */
export type PayWeekDue = {
  /** Monday of the week, the week's id. */
  monday: string
  /** First and last day with deliveries. */
  from: string
  to: string
  orders: number
  deliveries: number
  value: number
  /** Covered by payments already made (oldest week first). 0 for a fixed-salary contractor. */
  paid: number
  /** Still to pay for this week. 0 for a fixed-salary contractor: his salary is settled by month. */
  toPay: number
  /** Newest first. */
  days: PayDay[]
}

export type ContractorPay = {
  contractorId: string
  name: string
  active: boolean
  rate: number
  /** No rate saved: STANDARD_RATE is used and the screens say so. */
  rateMissing: boolean
  /** Fixed monthly salary; 0 = paid per delivery only. */
  salary: number
  /** Delivered orders of every type. */
  orders: number
  /** Paid deliveries. */
  deliveries: number
  /** Orders that share a paid delivery with another order of the same client that day. */
  sameClient: number
  notPaid: { type: string; label: string; orders: number }[]
  value: number
  due: number
  paidOut: number
  toPay: number
  /** Newest first; weeks and days inside newest first. */
  months: PayMonth[]
  /** Pay weeks across months, newest first. */
  payWeeks: PayWeekDue[]
  riders: { id: string; name: string; deliveries: number }[]
}

const amount = (v: number | string | null | undefined) => Math.max(0, Number(v) || 0)

export function mondayOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}

export function summariseRiderPay(input: {
  orders: PayOrder[]
  contractors: PayContractor[]
  riders: PayRider[]
  /** Money already paid out, per contractor id. */
  paidOut?: Record<string, number>
  liveFrom?: string
  onOrder?: (line: PayOrderLine) => void
}): { contractors: ContractorPay[]; unattributed: number; lastDay: string | null } {
  const liveFrom = input.liveFrom ?? SYSTEM_LIVE_FROM
  const riderOf = new Map(input.riders.map((r) => [r.id, r]))
  type Tally = { orders: number; eligible: number; keys: Set<string>; notPaid: Map<string, number>; days: Map<string, PayDay>; riders: Map<string, number> }
  const tallies = new Map<string, Tally>()
  const seen = new Set<string>()
  let unattributed = 0
  let lastDay: string | null = null

  for (const o of input.orders) {
    const day = (o.active_date ?? '').slice(0, 10)
    if (!day || day < liveFrom || seen.has(o.id)) continue
    seen.add(o.id)
    const contractorId = o.contractor_id ?? (o.rider_id ? riderOf.get(o.rider_id)?.contractor_id : null) ?? null
    if (!contractorId) { unattributed++; continue }
    if (!lastDay || day > lastDay) lastDay = day
    let t = tallies.get(contractorId)
    if (!t) { t = { orders: 0, eligible: 0, keys: new Set(), notPaid: new Map(), days: new Map(), riders: new Map() }; tallies.set(contractorId, t) }
    let d = t.days.get(day)
    if (!d) { d = { day, orders: 0, deliveries: 0 }; t.days.set(day, d) }
    t.orders++
    d.orders++
    const record = (result: PayOrderLine['result']) => input.onOrder?.({
      contractorId, day, reference: o.order_code || o.id,
      rider: o.rider_id ? riderOf.get(o.rider_id)?.name || 'Unknown rider' : 'No rider recorded',
      type: NOT_PAID_LABEL[normalizeSalesType(o.sales_type)] ?? normalizeSalesType(o.sales_type), result,
    })
    if (!isPayoutEligible(o.sales_type)) {
      const type = normalizeSalesType(o.sales_type)
      t.notPaid.set(type, (t.notPaid.get(type) ?? 0) + 1)
      record('Excluded type')
      continue
    }
    t.eligible++
    const name = (o.customer_name ?? '').trim().toLowerCase()
    const phone = (o.contact_1 ?? '').trim()
    // Nothing to recognise the client by: never fold two such orders into one delivery.
    const key = name || phone ? `${o.rider_id ?? ''}|${day}|${name}|${phone}` : `order:${o.id}`
    if (t.keys.has(key)) { record('Same client and rider that day'); continue }
    t.keys.add(key)
    record('Counted')
    d.deliveries++
    if (o.rider_id) t.riders.set(o.rider_id, (t.riders.get(o.rider_id) ?? 0) + 1)
  }

  const known = new Map(input.contractors.map((c) => [c.id, c]))
  const ids = new Set([...known.keys(), ...tallies.keys()])
  const contractors: ContractorPay[] = []
  for (const id of ids) {
    const c = known.get(id)
    const t = tallies.get(id)
    const saved = amount(c?.rate_per_delivery)
    const rate = saved > 0 ? saved : STANDARD_RATE
    const salary = amount(c?.monthly_salary)

    const byMonth = new Map<string, Map<string, PayDay[]>>()
    for (const d of t?.days.values() ?? []) {
      const month = d.day.slice(0, 7)
      if (!byMonth.has(month)) byMonth.set(month, new Map())
      const weeks = byMonth.get(month)!
      const monday = mondayOf(d.day)
      weeks.set(monday, [...(weeks.get(monday) ?? []), d])
    }
    const months: PayMonth[] = [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([month, weekMap]) => {
      const weeks: PayWeek[] = [...weekMap.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([, days]) => {
        const sorted = [...days].sort((a, b) => b.day.localeCompare(a.day))
        return { from: sorted[sorted.length - 1].day, to: sorted[0].day, orders: sorted.reduce((n, d) => n + d.orders, 0), deliveries: sorted.reduce((n, d) => n + d.deliveries, 0), days: sorted }
      })
      const deliveries = weeks.reduce((n, w) => n + w.deliveries, 0)
      const value = deliveries * rate
      return { month, orders: weeks.reduce((n, w) => n + w.orders, 0), deliveries, value, salary, due: salary > 0 ? Math.max(0, value - salary) : value, weeks }
    })

    const deliveries = t?.keys.size ?? 0
    const due = months.reduce((n, m) => n + m.due, 0)
    const paidOut = amount(input.paidOut?.[id])

    const byWeek = new Map<string, PayDay[]>()
    for (const d of t?.days.values() ?? []) { const monday = mondayOf(d.day); byWeek.set(monday, [...(byWeek.get(monday) ?? []), d]) }
    let unallocated = salary > 0 ? 0 : paidOut
    const payWeeks: PayWeekDue[] = [...byWeek.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([monday, days]) => {
      const sorted = [...days].sort((a, b) => b.day.localeCompare(a.day))
      const weekDeliveries = sorted.reduce((n, d) => n + d.deliveries, 0)
      const value = weekDeliveries * rate
      const paid = salary > 0 ? 0 : Math.min(unallocated, value)
      unallocated -= paid
      return { monday, from: sorted[sorted.length - 1].day, to: sorted[0].day, orders: sorted.reduce((n, d) => n + d.orders, 0), deliveries: weekDeliveries, value, paid, toPay: salary > 0 ? 0 : value - paid, days: sorted }
    }).reverse()
    contractors.push({
      contractorId: id,
      name: c?.name ?? 'Unknown contractor',
      active: c?.is_active !== false,
      rate,
      rateMissing: saved <= 0,
      salary,
      orders: t?.orders ?? 0,
      deliveries,
      sameClient: (t?.eligible ?? 0) - deliveries,
      notPaid: [...(t?.notPaid.entries() ?? [])].sort((a, b) => b[1] - a[1]).map(([type, orders]) => ({ type, label: NOT_PAID_LABEL[type] ?? type, orders })),
      value: deliveries * rate,
      due,
      paidOut,
      toPay: Math.max(0, due - paidOut),
      months,
      payWeeks,
      riders: [...(t?.riders.entries() ?? [])].sort((a, b) => b[1] - a[1]).map(([riderId, n]) => ({ id: riderId, name: riderOf.get(riderId)?.name ?? 'Unknown rider', deliveries: n })),
    })
  }
  contractors.sort((a, b) => b.toPay - a.toPay || b.value - a.value || a.name.localeCompare(b.name))
  return { contractors, unattributed, lastDay }
}

/**
 * A contractor's money for ONE calendar month, built day by day. A pay week
 * can straddle two months (Mon 30 Nov - Sat 5 Dec): summing whole weeks by
 * their first day put 1-2 Dec under November, so December showed its deliveries
 * as already "paid" when nothing was (2 Dec: Hishaam Rs 8,280 "paid", Rs 0 paid
 * out). Payouts cover the oldest days first, as they do across weeks.
 */
export function monthPay(c: Pick<ContractorPay, 'rate' | 'salary' | 'payWeeks'>, month: string) {
  let deliveries = 0
  let earned = 0
  let paid = 0
  for (const w of [...c.payWeeks].sort((a, b) => a.monday.localeCompare(b.monday))) {
    let paidLeft = w.paid
    for (const d of [...w.days].sort((a, b) => a.day.localeCompare(b.day))) {
      const value = d.deliveries * c.rate
      const p = Math.min(paidLeft, value)
      paidLeft -= p
      if (!d.day.startsWith(month)) continue
      deliveries += d.deliveries
      earned += value
      paid += p
    }
  }
  return { deliveries, earned, paid, toPay: c.salary > 0 ? 0 : earned - paid }
}

const PAGE = 1000

type Page = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>

/** Every row, 1,000 at a time. A failed page throws: a smaller figure must never pass for the real one. */
async function readAll<T>(what: string, page: (from: number, to: number) => Page): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < 1_000_000; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1)
    if (error) throw new Error(`Could not read ${what}: ${error.message}`)
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < PAGE) break
  }
  return out
}

type PayoutRow = Omit<PayTransaction, 'contractorId' | 'amount'> & { amount: number | string | null; wallets: { owner_type: string; owner_id: string } | { owner_type: string; owner_id: string }[] | null }

/** Deliveries since the live date, the contractors' pay terms, and every payout recorded on a contractor's wallet. */
export async function loadRiderPay(db: SupabaseClient, detail?: RiderPayDetail): Promise<ReturnType<typeof summariseRiderPay> & { liveFrom: string }> {
  const orderFields = 'id, rider_id, contractor_id, customer_name, contact_1, active_date, sales_type'
  const payoutFields = 'amount, wallets (owner_type, owner_id)'
  const [contractors, riders, orders, payouts] = await Promise.all([
    readAll<PayContractor>('contractors', (a, b) => db.from('contractors').select('id, name, rate_per_delivery, monthly_salary, is_active').order('id').range(a, b)),
    readAll<PayRider>('riders', (a, b) => db.from('riders').select('id, name, contractor_id').order('id').range(a, b)),
    readAll<PayOrder>('delivered orders', (a, b) => db.from('deliveries').select(detail ? orderFields + ', order_code' : orderFields).eq('status', 'delivered').gte('active_date', SYSTEM_LIVE_FROM).order('id').range(a, b)),
    readAll<PayoutRow>('payouts', (a, b) => db.from('payment_transactions').select(detail ? payoutFields + ', id, created_at, reference_date, status, processed_by' : payoutFields).eq('transaction_type', 'payout').order('id').range(a, b)),
  ])
  const paidOut: Record<string, number> = {}
  for (const p of payouts) {
    const wallet = Array.isArray(p.wallets) ? p.wallets[0] : p.wallets
    if (wallet?.owner_type !== 'contractor') continue
    const value = Math.abs(Number(p.amount) || 0)
    paidOut[wallet.owner_id] = (paidOut[wallet.owner_id] ?? 0) + value
    detail?.payouts.push({ contractorId: wallet.owner_id, id: p.id, created_at: p.created_at,
      reference_date: p.reference_date, status: p.status, processed_by: p.processed_by, amount: value })
  }
  return { ...summariseRiderPay({ orders, contractors, riders, paidOut, onOrder: detail ? row => detail.orders.push(row) : undefined }), liveFrom: SYSTEM_LIVE_FROM }
}

/** The running week is payable too. Fixed monthly salaries stay in Finance. */
export function handoverAmounts(c: ContractorPay, throughMonday: string, due: number) {
  const owed = c.salary > 0 ? 0 : c.payWeeks.filter(w => w.monday <= throughMonday).reduce((n, w) => n + w.toPay, 0)
  const running = c.salary > 0 ? 0 : c.payWeeks.filter(w => w.monday > throughMonday).reduce((n, w) => n + w.toPay, 0)
  const deducted = Math.min(due, owed)
  return { owed, running, deducted, handOver: owed - deducted, left: due - deducted }
}
