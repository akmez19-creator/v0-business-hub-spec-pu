import type { SupabaseClient } from '@supabase/supabase-js'
import { muToday } from './business-date'
import { nextWorkingDay, type Holiday } from './orders/quick-order'
import { loadRiderPay, mondayOf } from './rider-pay'
import { DAY_START, minutesMU, roundClock, toMinutes, type RoundClock } from './round-clock'
import { hhmm } from './time-windows'
import { isPayoutEligible } from './types'

/**
 * DELIVERIES TV WALL (owner, 16 Nov): the existing TV Mode is the Sales / Ads wall; this one is the day's round on
 * the road. Everything here is read-only and built from the same columns the riders and the storekeeper write:
 * status (delivered / cms = client not reached / nwd = refused / pending + assigned = still out), the stock-out
 * tick, the payment split, and the cash / Juice collection flags.
 */

export type TvOrder = {
  id: string
  status: string
  rider_id: string | null
  qty: number | null
  amount: number | string | null
  stock_out: boolean | null
  no_stock: boolean | null
  delivered_at: string | null
  payment_method: string | null
  payment_cash: number | string | null
  payment_juice: number | string | null
  payment_bank: number | string | null
  cash_collected: boolean | null
  juice_collected: boolean | null
  locality?: string | null
  status_updated_at?: string | null
  customer_name?: string | null
  contact_1?: string | null
  sales_type?: string | null
  /** On the rider's printed sheet of the day (the opening round). */
  onSheet?: boolean
  /** For status 'postponed': the day it was moved to. */
  postponedTo?: string | null
}

export type TvRider = {
  id: string
  name: string
  orders: number
  units: number
  delivered: number
  notReached: number
  refused: number
  /** Moved to a later day during the round. */
  postponed: number
  out: number
  /** Value of the orders delivered. */
  value: number
  cash: number
  juice: number
  /** Results entered (delivered + not reached + refused) out of all his orders, 0-100. */
  donePct: number
  /** Delivered out of his orders that have a result, 0-100; null while none has a result. */
  successPct: number | null
  lastDeliveredAt: string | null
}

export type TvSummary = {
  /** Every order of the day's round, postponed ones included, cancelled ones not. */
  orders: number
  /** Of those, on the riders' printed sheets: the opening round. Equals `orders` when no sheet was printed. */
  opening: number
  /** Put on the round after the sheets were printed. */
  added: number
  /** Orders of the day cancelled since (not in `orders`). */
  cancelled: number
  units: number
  value: number
  delivered: number
  deliveredValue: number
  /** Delivered out of all the day's orders, 0-100: the day's result. */
  dayPct: number
  notReached: number
  refused: number
  postponed: number
  /** Where the postponed orders went, most first. */
  postponedTo: { day: string; orders: number }[]
  out: number
  /** Still out with no stock-out tick: not on a van yet. */
  notLoaded: number
  noStock: number
  unassigned: number
  money: { cash: number; juice: number; bank: number; cashCollected: number; juiceCollected: number }
  /** Deliveries per hour (Mauritius), 8:00 to 20:00. */
  hourly: { hour: number; delivered: number }[]
  riders: TvRider[]
}

const num = (v: number | string | null | undefined) => Number(v) || 0
const unitsOf = (o: TvOrder) => Math.max(1, Number(o.qty) || 0)
const OPEN = new Set(['pending', 'assigned'])

/** The money of one delivered order: the recorded split, or the whole amount on its payment method. */
export function paymentSplit(o: TvOrder): { cash: number; juice: number; bank: number } {
  const cash = num(o.payment_cash), juice = num(o.payment_juice), bank = num(o.payment_bank)
  if (cash + juice + bank > 0) return { cash, juice, bank }
  const amount = num(o.amount)
  const method = (o.payment_method ?? '').toLowerCase()
  if (method.startsWith('juice')) return { cash: 0, juice: amount, bank: 0 }
  if (method === 'bank' || method === 'already_paid') return { cash: 0, juice: 0, bank: amount }
  return { cash: amount, juice: 0, bank: 0 }
}

const hourMU = (iso: string) => Number(new Date(iso).toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', hour: '2-digit', hour12: false })) % 24

export function summariseRound(orders: TvOrder[], riderNames: Map<string, string>): TvSummary {
  const live = orders.filter((o) => o.status !== 'cancelled')
  const s: TvSummary = {
    orders: 0, opening: 0, added: 0, cancelled: orders.length - live.length, units: 0, value: 0, delivered: 0, deliveredValue: 0, dayPct: 0,
    notReached: 0, refused: 0, postponed: 0, postponedTo: [], out: 0, notLoaded: 0, noStock: 0, unassigned: 0,
    money: { cash: 0, juice: 0, bank: 0, cashCollected: 0, juiceCollected: 0 },
    hourly: Array.from({ length: 13 }, (_, i) => ({ hour: 8 + i, delivered: 0 })),
    riders: [],
  }
  const anySheet = orders.some((o) => o.onSheet)
  const postponedTo = new Map<string, number>()
  const riders = new Map<string, TvRider>()
  for (const o of live) {
    s.orders++
    if (!anySheet || o.onSheet) s.opening++
    else s.added++
    s.units += unitsOf(o)
    s.value += num(o.amount)
    if (!o.rider_id) s.unassigned++
    const r = o.rider_id ? (riders.get(o.rider_id) ?? { id: o.rider_id, name: riderNames.get(o.rider_id) ?? 'Unknown rider', orders: 0, units: 0, delivered: 0, notReached: 0, refused: 0, postponed: 0, out: 0, value: 0, cash: 0, juice: 0, donePct: 0, successPct: null, lastDeliveredAt: null }) : null
    if (r) { riders.set(r.id, r); r.orders++; r.units += unitsOf(o) }
    if (o.status === 'delivered') {
      const pay = paymentSplit(o)
      s.delivered++
      s.deliveredValue += num(o.amount)
      s.money.cash += pay.cash
      s.money.juice += pay.juice
      s.money.bank += pay.bank
      if (o.cash_collected) s.money.cashCollected += pay.cash
      if (o.juice_collected) s.money.juiceCollected += pay.juice
      if (o.delivered_at) {
        const slot = s.hourly.find((h) => h.hour === hourMU(o.delivered_at!))
        if (slot) slot.delivered++
      }
      if (r) {
        r.delivered++
        r.value += num(o.amount)
        r.cash += pay.cash
        r.juice += pay.juice
        if (o.delivered_at && (!r.lastDeliveredAt || o.delivered_at > r.lastDeliveredAt)) r.lastDeliveredAt = o.delivered_at
      }
    } else if (o.status === 'cms') { s.notReached++; if (r) r.notReached++ }
    else if (o.status === 'nwd') { s.refused++; if (r) r.refused++ }
    else if (o.status === 'postponed') {
      s.postponed++
      if (r) r.postponed++
      if (o.postponedTo) postponedTo.set(o.postponedTo, (postponedTo.get(o.postponedTo) ?? 0) + 1)
    }
    else if (OPEN.has(o.status)) {
      s.out++
      if (r) r.out++
      if (o.no_stock) s.noStock++
      else if (!o.stock_out) s.notLoaded++
    }
  }
  // A postponement is a result: the rider dealt with the order and it left today's round.
  for (const r of riders.values()) {
    const done = r.delivered + r.notReached + r.refused + r.postponed
    r.donePct = r.orders ? Math.round((done / r.orders) * 100) : 0
    r.successPct = done ? Math.round((r.delivered / done) * 100) : null
  }
  s.dayPct = s.orders ? Math.round((s.delivered / s.orders) * 100) : 0
  s.postponedTo = [...postponedTo.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([day, n]) => ({ day, orders: n }))
  s.riders = [...riders.values()].sort((a, b) => b.donePct - a.donePct || b.delivered - a.delivered || a.name.localeCompare(b.name))
  return s
}

type PreparationOrder = Pick<TvOrder, 'status' | 'rider_id' | 'no_stock'> & {
  delivery_date?: string | null
  order_confirmation_calls?: { outcome: string } | null
}

export type DeliveryPreparation = {
  scheduled: number
  movedIn: number
  withRider: number
  needsRider: number
  stockCheck: number
  stockFlagged: number
  cancellationReview: number | null
  cancelled: number
}

export function summarisePreparation(orders: PreparationOrder[], day: string, includeCancellationReview: boolean): DeliveryPreparation {
  const total: DeliveryPreparation = {
    scheduled: 0, movedIn: 0, withRider: 0, needsRider: 0, stockCheck: 0, stockFlagged: 0,
    cancellationReview: includeCancellationReview ? 0 : null, cancelled: 0,
  }
  for (const order of orders) {
    if (order.status === 'cancelled') total.cancelled++
    if (!OPEN.has(order.status)) continue
    total.scheduled++
    if (order.delivery_date && order.delivery_date !== day) total.movedIn++
    if (order.no_stock) total.stockFlagged++
    if (total.cancellationReview !== null && order.order_confirmation_calls?.outcome === 'cancelled') total.cancellationReview++
    else if (order.no_stock) total.stockCheck++
    else if (order.rider_id) total.withRider++
    else total.needsRider++
  }
  return total
}

export type DeliveriesTvData = {
  day: string
  isToday: boolean
  today: string
  defaultDay: string
  upcomingDay: string | null
  /** Days with orders, newest first, for the day picker. */
  recentDays: string[]
  round: TvSummary
  preparation: DeliveryPreparation | null
  clock: RoundClock
  nextDay: { day: string; orders: number; unassigned: number }
  week: { monday: string; deliveries: number; riderPay: number }
  /** Rider id -> what he is paid for the day and the month. */
  payouts: Record<string, RiderPayout>
  /** All riders: the day's pay, the month earned, and still to pay for the month. */
  payTotals: { day: number; dayDeliveries: number; month: string; monthEarned: number; monthToPay: number }
  /** All contractors: earned today / this week / this month, and still to pay for the week and the month. */
  dues: DuesLine & { weekFrom: string; weekTo: string; monthKey: string }
  /** Every contractor's dues for the round's month, most due first (same rule as Rider pay). */
  contractorDues: ({ name: string; deliveries: number; earned: number; toPay: number; salary: number; rateMissing: boolean } & DuesLine)[]
  generatedAt: string
}

type Page = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
async function readAll<T>(what: string, page: (from: number, to: number) => Page): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < 200_000; from += 1000) {
    const { data, error } = await page(from, from + 999)
    if (error) throw new Error(`Could not read ${what}: ${error.message}`)
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < 1000) break
  }
  return out
}

const COLUMNS = 'id, status, rider_id, qty, amount, stock_out, no_stock, delivered_at, payment_method, payment_cash, payment_juice, payment_bank, cash_collected, juice_collected, locality, status_updated_at, customer_name, contact_1, sales_type'

export type RiderPayout = {
  /** Contractor the rider is paid through; month figures are the contractor's (shared when he has several riders). */
  contractor: string
  shared: boolean
  rate: number
  rateMissing: boolean
  salary: number
  /** Paid deliveries of the day (one per client; exchanges etc. not paid) and what they earn. */
  dayDeliveries: number
  dayPay: number
  /** The pay week (Monday-Saturday) of the round. */
  weekDeliveries: number
  weekEarned: number
  weekPaid: number
  weekToPay: number
  /** The calendar month of the round. */
  monthDeliveries: number
  monthEarned: number
  monthPaid: number
  /** Still to pay for the weeks of that month, after payments recorded in Finance. */
  monthToPay: number
}

export type DuesLine = { day: number; dayDeliveries: number; week: number; weekToPay: number; month: number; monthToPay: number }

/** Same rule as lib/rider-pay.ts, for one day's orders: one paid delivery per client per rider. */
export function paidDeliveriesByRider(orders: TvOrder[]): Map<string, number> {
  const keys = new Map<string, Set<string>>()
  for (const o of orders) {
    if (o.status !== 'delivered' || !o.rider_id || !isPayoutEligible(o.sales_type)) continue
    const name = (o.customer_name ?? '').trim().toLowerCase()
    const phone = (o.contact_1 ?? '').trim()
    const key = name || phone ? `${name}|${phone}` : `order:${o.id}`
    if (!keys.has(o.rider_id)) keys.set(o.rider_id, new Set())
    keys.get(o.rider_id)!.add(key)
  }
  return new Map([...keys].map(([id, set]) => [id, set.size]))
}
const nowMinutesMU = () => minutesMU(new Date().toISOString())

type SheetIssue = { rider_id: string; issue_no: number; issued_at: string; orders: { id?: string }[] | null }

/**
 * The day's round as it STARTED, not only what is still dated that day. A postponed order gets a new date and
 * drops off the day (16 Nov 20:49: 209 "on the round" where the sheets held 325, 121 of them moved to 17-30 Nov).
 * Opening round = the riders' printed sheets (last issue printed before 16:00 Mauritius, the paper they carried -
 * same rule as the returns ledger), plus anything added after the print, plus anything postponed that day
 * (delivery_attempts). An order of the day now dated later is shown as POSTPONED under the rider who had it.
 */
async function loadRoundOrders(db: SupabaseClient, day: string, preparation: { includeCancellationReview: boolean } | null) {
  const cutoff = Date.parse(`${day}T16:00:00+04:00`)
  const columns = COLUMNS + (preparation ? ', delivery_date' : '') + (preparation?.includeCancellationReview ? ', order_confirmation_calls(outcome)' : '')
  const [current, issues, attempts] = await Promise.all([
    readAll<TvOrder & PreparationOrder>('the round', (a, b) => db.from('deliveries').select(columns).eq('active_date', day).order('id').range(a, b)),
    readAll<SheetIssue>('printed sheets', (a, b) => db.from('rider_sheet_issues').select('rider_id, issue_no, issued_at, orders').eq('sheet_date', day).order('issue_no').range(a, b)),
    readAll<{ delivery_id: string; rider_id: string | null }>('postponements', (a, b) => db.from('delivery_attempts').select('delivery_id, rider_id').eq('attempt_date', day).order('id').range(a, b)),
  ])

  const paper = new Map<string, SheetIssue>()
  for (const issue of issues) {
    const before = Date.parse(issue.issued_at) <= cutoff
    const held = paper.get(issue.rider_id)
    const heldBefore = held ? Date.parse(held.issued_at) <= cutoff : false
    // Latest issue printed before the cut-off; with none before it, the first one printed.
    if (!held || (before && (!heldBefore || issue.issue_no > held.issue_no))) paper.set(issue.rider_id, issue)
  }
  const sheetRider = new Map<string, string>()
  for (const issue of paper.values()) for (const line of issue.orders ?? []) if (line?.id) sheetRider.set(line.id, issue.rider_id)
  const attemptRider = new Map(attempts.map((a) => [a.delivery_id, a.rider_id]))

  const have = new Set(current.map((o) => o.id))
  const missing = [...new Set([...sheetRider.keys(), ...attemptRider.keys()])].filter((id) => !have.has(id))
  const moved: (TvOrder & { active_date: string | null })[] = []
  for (let i = 0; i < missing.length; i += 150) {
    const { data, error } = await db.from('deliveries').select(`${COLUMNS}, active_date`).in('id', missing.slice(i, i + 150))
    if (error) throw new Error(`Could not read the postponed orders: ${error.message}`)
    moved.push(...((data ?? []) as (TvOrder & { active_date: string | null })[]))
  }

  const out: TvOrder[] = current.map((o) => ({ ...o, onSheet: sheetRider.has(o.id) }))
  for (const o of moved) {
    const date = String(o.active_date ?? '').slice(0, 10)
    const rider = sheetRider.get(o.id) ?? attemptRider.get(o.id) ?? o.rider_id
    if (o.status === 'cancelled') out.push({ ...o, rider_id: rider, onSheet: sheetRider.has(o.id) })
    else if (date > day) out.push({ ...o, status: 'postponed', postponedTo: date, rider_id: rider, onSheet: sheetRider.has(o.id) })
    // Dated EARLIER than the day: it was brought forward and belongs to that day's round, not this one.
  }
  return { orders: out, preparation: preparation ? summarisePreparation(current, day, preparation.includeCancellationReview) : null }
}

export async function loadDeliveriesTv(db: SupabaseClient, requestedDay?: string | null, includeCancellationReview = false): Promise<DeliveriesTvData> {
  const today = muToday()
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 21 * 86400000).toISOString().slice(0, 10)
  const [{ data: settings }, { data: riders }] = await Promise.all([
    db.from('extension_settings').select('holidays').eq('id', 1).single(),
    db.from('riders').select('id, name, contractor_id'),
  ])
  const [dayRows, upcoming] = await Promise.all([
    readAll<{ active_date: string }>('round days', (a, b) => db.from('deliveries').select('active_date').gte('active_date', from).lte('active_date', today).or(`rider_id.not.is.null,active_date.eq.${today}`).neq('status', 'cancelled').order('id').range(a, b)),
    db.from('deliveries').select('active_date').gt('active_date', today).in('status', ['pending', 'assigned']).order('active_date').limit(1).maybeSingle(),
  ])
  if (upcoming.error) throw upcoming.error
  const recentDays = [...new Set(dayRows.map((r) => r.active_date))].sort((a, b) => b.localeCompare(a))
  const valid = requestedDay && /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) && new Date(`${requestedDay}T00:00:00Z`).toJSON()?.slice(0, 10) === requestedDay ? requestedDay : null
  const upcomingDay: string | null = upcoming.data?.active_date ?? null
  const defaultDay = recentDays.includes(today) ? today : upcomingDay ?? recentDays[0] ?? today
  const day = valid ?? defaultDay

  const holidays: Holiday[] = Array.isArray(settings?.holidays) ? (settings!.holidays as Holiday[]) : []
  const next = day === today && upcomingDay ? upcomingDay : nextWorkingDay(day, holidays)
  const names = new Map((riders ?? []).map((r) => [r.id as string, r.name as string]))

  const [{ orders, preparation }, nextOrders, pay, windows, localities] = await Promise.all([
    loadRoundOrders(db, day, day > today ? { includeCancellationReview } : null),
    readAll<{ rider_id: string | null; status: string }>('the next round', (a, b) => db.from('deliveries').select('rider_id, status').eq('active_date', next).neq('status', 'cancelled').order('id').range(a, b)),
    loadRiderPay(db),
    readAll<{ locality_id: string; start_time: string }>('time windows', (a, b) => db.from('locality_time_windows').select('locality_id, start_time').order('locality_id').range(a, b)),
    readAll<{ id: string; name: string }>('localities', (a, b) => db.from('localities').select('id, name').order('id').range(a, b)),
  ])
  // Store Ops > Times: each locality's 3-hour window, matched on the order's locality name.
  const startById = new Map(windows.map((w) => [w.locality_id, hhmm(w.start_time)]))
  const startByName = new Map<string, string>()
  for (const l of localities) { const s = startById.get(l.id); if (s) startByName.set(l.name.trim().toLowerCase(), s) }
  const clock = roundClock(
    orders.map((o) => ({ rider_id: o.rider_id, status: o.status, locality: o.locality ?? null, delivered_at: o.delivered_at, status_updated_at: o.status_updated_at ?? null })),
    day === today ? nowMinutesMU() : day > today ? toMinutes(DAY_START) : null,
    (locality) => startByName.get((locality ?? '').trim().toLowerCase()) ?? null,
  )
  const monday = mondayOf(day)
  const weekOf = (c: (typeof pay.contractors)[number]) => c.payWeeks.find((w) => w.monday === monday)

  // Rider payout: the day's paid deliveries x his contractor's rate; the month from the shared pay rule.
  const month = day.slice(0, 7)
  const contractorOf = new Map<string, (typeof pay.contractors)[number]>()
  for (const c of pay.contractors) for (const r of c.riders) contractorOf.set(r.id, c)
  for (const r of riders ?? []) {
    const c = pay.contractors.find((x) => x.contractorId === (r as { contractor_id?: string | null }).contractor_id)
    if (c && !contractorOf.has(r.id as string)) contractorOf.set(r.id as string, c)
  }
  const paidToday = paidDeliveriesByRider(orders)
  const payouts: Record<string, RiderPayout> = {}
  const monthsCounted = new Set<string>()
  const payTotals = { day: 0, dayDeliveries: 0, month, monthEarned: 0, monthToPay: 0 }
  for (const riderId of new Set(orders.map((o) => o.rider_id).filter(Boolean) as string[])) {
    const c = contractorOf.get(riderId)
    if (!c) continue
    const m = c.months.find((x) => x.month === month)
    const monthToPay = c.payWeeks.filter((w) => w.from.startsWith(month)).reduce((n, w) => n + w.toPay, 0)
    const w = weekOf(c)
    const dayDeliveries = paidToday.get(riderId) ?? 0
    payouts[riderId] = {
      contractor: c.name,
      shared: c.riders.length > 1,
      rate: c.rate,
      rateMissing: c.rateMissing,
      salary: c.salary,
      dayDeliveries,
      dayPay: dayDeliveries * c.rate,
      weekDeliveries: w?.deliveries ?? 0,
      weekEarned: w?.value ?? 0,
      weekPaid: w?.paid ?? 0,
      weekToPay: w?.toPay ?? 0,
      monthDeliveries: m?.deliveries ?? 0,
      monthEarned: m?.due ?? 0,
      monthPaid: Math.max(0, (m?.due ?? 0) - monthToPay),
      monthToPay,
    }
    payTotals.day += dayDeliveries * c.rate
    payTotals.dayDeliveries += dayDeliveries
    if (!monthsCounted.has(c.contractorId)) {
      monthsCounted.add(c.contractorId)
      payTotals.monthEarned += m?.due ?? 0
      payTotals.monthToPay += monthToPay
    }
  }

  // Per contractor: today (his riders' paid deliveries of the round), the pay week, the month.
  const dayByContractor = new Map<string, { pay: number; deliveries: number }>()
  for (const [riderId, n] of paidToday) {
    const c = contractorOf.get(riderId)
    if (!c) continue
    const t = dayByContractor.get(c.contractorId) ?? { pay: 0, deliveries: 0 }
    t.pay += n * c.rate
    t.deliveries += n
    dayByContractor.set(c.contractorId, t)
  }
  const contractorDues = pay.contractors
    .map((c) => {
      const m = c.months.find((x) => x.month === month)
      const w = weekOf(c)
      const toPay = c.payWeeks.filter((x) => x.from.startsWith(month)).reduce((n, x) => n + x.toPay, 0)
      const today = dayByContractor.get(c.contractorId)
      return {
        name: c.name,
        deliveries: m?.deliveries ?? 0,
        earned: m?.due ?? 0,
        toPay,
        salary: c.salary,
        rateMissing: c.rateMissing,
        day: today?.pay ?? 0,
        dayDeliveries: today?.deliveries ?? 0,
        week: w?.value ?? 0,
        weekToPay: w?.toPay ?? 0,
        month: m?.due ?? 0,
        monthToPay: toPay,
      }
    })
    .filter((c) => c.deliveries > 0 || c.toPay > 0 || c.week > 0)
    .sort((a, b) => b.monthToPay - a.monthToPay || b.month - a.month || a.name.localeCompare(b.name))
  return {
    day,
    isToday: day === today,
    today,
    defaultDay,
    upcomingDay,
    recentDays: recentDays.slice(0, 12),
    round: summariseRound(orders, names),
    preparation,
    clock,
    nextDay: { day: next, orders: nextOrders.length, unassigned: nextOrders.filter((o) => !o.rider_id).length },
    week: {
      monday,
      deliveries: pay.contractors.reduce((n, c) => n + (weekOf(c)?.deliveries ?? 0), 0),
      riderPay: pay.contractors.reduce((n, c) => n + (weekOf(c)?.value ?? 0), 0),
    },
    payouts,
    payTotals,
    contractorDues,
    dues: {
      ...contractorDues.reduce<DuesLine>((t, c) => ({
        day: t.day + c.day, dayDeliveries: t.dayDeliveries + c.dayDeliveries, week: t.week + c.week, weekToPay: t.weekToPay + c.weekToPay,
        month: t.month + c.month, monthToPay: t.monthToPay + c.monthToPay,
      }), { day: 0, dayDeliveries: 0, week: 0, weekToPay: 0, month: 0, monthToPay: 0 }),
      weekFrom: monday,
      weekTo: new Date(Date.parse(`${monday}T00:00:00Z`) + 5 * 86400000).toISOString().slice(0, 10),
      monthKey: month,
    },
    generatedAt: new Date().toISOString(),
  }
}
