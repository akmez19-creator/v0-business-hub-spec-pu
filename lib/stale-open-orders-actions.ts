'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { checkAddressShortcuts, loadAddressReviews, ADDRESS_CHECK_UNAVAILABLE, ADDRESS_CHECK_REQUIRED, type AddressCandidate } from '@/lib/dispatch-address'
import { checkConfirmationShortcuts } from '@/lib/stock/confirmation-shortcut-review'
import { muToday } from '@/lib/business-date'
import { isNonWorkingDay, nextWorkingDay, type Holiday } from '@/lib/orders/quick-order'
import { ALREADY_CALLED_REASON, isEarlierRoundConfirmation, scheduledCallRetry, type RetryCall } from '@/lib/confirmation-calls'
import { isAiAgent } from '@/lib/inbox-ai-agent/identity'
import { AHEAD_DAYS, OPEN_ORDER_BATCH_LIMIT, staleWindowStart, type OpenOrderBatchMode, type OpenOrderRevision, type StaleOpenOrders, type StaleOrder } from '@/lib/stale-open-orders'

const ROLES = ['storekeeper', 'admin', 'manager']

async function requireStaff() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const admin = createAdminClient()
  const { data: profile } = await admin.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role) || (profile.approved !== true && profile.role !== 'admin') || await isAiAgent(user.id)) return null
  return { user, admin }
}

const ymd = (day: string) => new Date(`${day}T00:00:00`)
const addDays = (day: string, n: number) => {
  const d = ymd(day)
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Orders that are on the rider's printed sheet for their day (any issue of that day carries them). */
async function onPrintedSheet(admin: ReturnType<typeof createAdminClient>, rows: { id: unknown; rider_id: unknown; active_date: unknown }[], from: string): Promise<Set<string>> {
  const days = [...new Set(rows.map((r) => String(r.active_date).slice(0, 10)).filter((d) => d >= from))]
  const hit = new Set<string>()
  if (!days.length) return hit
  const { data } = await admin.from('rider_sheet_issues').select('sheet_date, rider_id, orders').in('sheet_date', days)
  const printed = new Map<string, Set<string>>()
  for (const issue of data ?? []) {
    const key = `${String(issue.sheet_date).slice(0, 10)}|${issue.rider_id}`
    const set = printed.get(key) ?? new Set<string>()
    for (const o of (issue.orders ?? []) as { id?: string }[]) if (o.id) set.add(o.id)
    printed.set(key, set)
  }
  for (const r of rows) if (printed.get(`${String(r.active_date).slice(0, 10)}|${r.rider_id}`)?.has(r.id as string)) hit.add(r.id as string)
  return hit
}

export async function loadStaleOpenOrders(): Promise<StaleOpenOrders | { error: string }> {
  const staff = await requireStaff()
  if (!staff) return { error: 'Not allowed' }
  const { admin } = staff
  const today = muToday()
  const windowStart = staleWindowStart(today)

  // Earlier days with no result, then today and the coming days (they can be postponed too).
  const rows: Record<string, unknown>[] = []
  for (let from = 0; from < 5000; from += 1000) {
    const { data, error } = await admin
      .from('deliveries')
      .select('id, order_code, customer_name, contact_1, products, qty, amount, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, active_date, rescheduled_to, reschedule_at, updated_at, status, rider_id, stock_out, sales_type, order_confirmation_calls(outcome, attempts, retry_at, called_at, result_reason)')
      .in('status', ['pending', 'assigned'])
      .lte('active_date', addDays(today, AHEAD_DAYS))
      .gte('active_date', windowStart)
      .or('sales_type.is.null,sales_type.neq.free_item')
      .order('active_date', { ascending: false })
      .order('created_at')
      .range(from, from + 999)
    if (error) return { error: error.message }
    rows.push(...(data ?? []))
    if ((data ?? []).length < 1000) break
  }

  const riderIds = [...new Set(rows.map((r) => r.rider_id as string | null).filter(Boolean))] as string[]
  const [{ data: riders }, older] = await Promise.all([
    riderIds.length ? admin.from('riders').select('id, name').in('id', riderIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    admin.from('deliveries').select('id', { count: 'exact', head: true }).in('status', ['pending', 'assigned']).lt('active_date', windowStart),
  ])
  const riderName = new Map((riders ?? []).map((r) => [r.id as string, r.name as string]))
  const sheet = await onPrintedSheet(admin, rows as { id: unknown; rider_id: unknown; active_date: unknown }[], today)

  const addressReviews = await loadAddressReviews(admin, rows as (AddressCandidate & Record<string, unknown>)[], undefined, sheet)
  const now = Date.now()
  type RawCall = { outcome: RetryCall['outcome']; attempts: number; retry_at: string | null; called_at: string; result_reason: string | null }
  const orders: StaleOrder[] = rows.map((r) => {
    const records = r.order_confirmation_calls as RawCall | RawCall[] | null
    const raw = Array.isArray(records) ? records[0] : records
    const call: RetryCall | null = raw ? { outcome: raw.outcome, attempts: raw.attempts, retryAt: raw.retry_at, calledAt: raw.called_at } : null
    const earlier = isEarlierRoundConfirmation(call, r.reschedule_at as string | null)
    const retryAt = scheduledCallRetry(call)
    const review = call?.outcome === 'cancelled' || call?.outcome === 'wrong_number'
    const id = r.id as string
    const addressReview = review ? undefined : addressReviews.holds.get(id)
    const callStatus = review ? 'review' : r.sales_type === 'refund' ? 'not_required' : call?.outcome === 'confirmed' && !earlier && !addressReview ? 'confirmed'
      : retryAt && Date.parse(retryAt) > now ? 'scheduled' : 'to_call'
    const callLabel = callStatus === 'review' ? (call?.outcome === 'cancelled' ? 'Client cancelled' : 'Wrong number')
      : callStatus === 'not_required' ? 'No call required'
      : callStatus === 'confirmed' ? (raw?.result_reason === ALREADY_CALLED_REASON ? 'Confirmed · already called' : 'Confirmed')
      : callStatus === 'scheduled' ? 'Call scheduled' : addressReview ? 'Verify address' : 'To call'
    const day = String(r.active_date).slice(0, 10)
    return {
      id, day, callStatus, callLabel, retryAt,
      addressReview,
      revision: { id, day, updated_at: r.updated_at as string | null, call_at: raw?.called_at ?? null, call_outcome: raw?.outcome ?? null },
      code: (r.order_code as string | null) ?? null,
      customer: (r.customer_name as string | null) ?? '',
      phone: (r.contact_1 as string | null) ?? '',
      product: (r.products as string | null) ?? '',
      qty: Number(r.qty) || 1,
      amount: Number(r.amount) || 0,
      locality: (r.locality as string | null) ?? '',
      delivery_verified_addresses: r.delivery_verified_addresses as StaleOrder['delivery_verified_addresses'],
      address_pin_recheck: r.address_pin_recheck === true,
      status: r.status as 'pending' | 'assigned',
      riderName: r.rider_id ? riderName.get(r.rider_id as string) ?? null : null,
      onVan: r.stock_out === true && !!r.rider_id,
      onSheet: sheet.has(id),
      postponedBefore: !!r.rescheduled_to,
    }
  })
  const { data: settings } = await admin.from('extension_settings').select('holidays').eq('id', 1).single()
  const holidays: Holiday[] = Array.isArray(settings?.holidays) ? (settings.holidays as Holiday[]) : []
  const workingDays: string[] = []
  for (let i = 0; i <= AHEAD_DAYS + 7; i++) {
    const d = addDays(today, i)
    if (!isNonWorkingDay(ymd(d), holidays)) workingDays.push(d)
  }
  return {
    today,
    addressCheckUnavailable: addressReviews.unavailable,
    windowStart,
    windowDays: Math.round((ymd(today).getTime() - ymd(windowStart).getTime()) / 86400000),
    suggestedDay: nextWorkingDay(today, holidays),
    todayIsWorking: !isNonWorkingDay(ymd(today), holidays),
    workingDays,
    orders,
    olderThanWindow: older.count ?? 0,
  }
}

type OpenOrderBatchResult = { ok: true; processed: number; moved: number; skipped: number; toCall: number } | { ok: false; error: string; blockedIds?: string[] }
const isYmd = (day: unknown): day is string => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T00:00:00Z`).toJSON()?.slice(0, 10) === day
const isRevisionTime = (value: unknown) => value === null || (typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)))

export async function scheduleOpenOrderBatch(input: { orders: OpenOrderRevision[]; target: string; mode: OpenOrderBatchMode }): Promise<OpenOrderBatchResult> {
  const staff = await requireStaff()
  if (!staff) return { ok: false, error: 'Only approved Store Ops staff can schedule orders.' }
  if (!input || (input.mode !== 'confirm' && input.mode !== 'request_call') || !isYmd(input.target)) return { ok: false, error: 'Choose a valid working delivery day.' }
  if (!Array.isArray(input.orders) || !input.orders.length || input.orders.length > OPEN_ORDER_BATCH_LIMIT) return { ok: false, error: `Select between 1 and ${OPEN_ORDER_BATCH_LIMIT.toLocaleString('en-GB')} orders per batch.` }
  const revisions = new Map<string, OpenOrderRevision>()
  for (const item of input.orders) {
    if (!item || typeof item.id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(item.id)
      || !isYmd(item.day) || !isRevisionTime(item.updated_at) || !isRevisionTime(item.call_at)
      || (item.call_outcome !== null && !['confirmed', 'no_answer', 'callback', 'cancelled', 'wrong_number'].includes(item.call_outcome))) {
      return { ok: false, error: 'An order has invalid details. Refresh the list before scheduling.' }
    }
    revisions.set(item.id, { id: item.id, day: item.day, updated_at: item.updated_at, call_at: item.call_at, call_outcome: item.call_outcome })
  }
  if (input.mode === 'confirm') {
    const review = await checkAddressShortcuts(staff.admin, [...revisions.keys()])
    if (review.unavailable) return { ok: false, error: ADDRESS_CHECK_UNAVAILABLE }
    if (review.holds.size) return { ok: false, error: `${review.holds.size} selected order(s) need an address check. Refresh the list and exclude them from this batch. ${ADDRESS_CHECK_REQUIRED}` }
    const conflict = await checkConfirmationShortcuts(staff.admin, [...revisions.keys()], 'batch')
    if (conflict) return { ok: false, ...conflict }
  }
  const { data, error } = await staff.admin.rpc('schedule_storekeeper_call_batch', {
    p_actor: staff.user.id, p_day: input.target, p_already_called: input.mode === 'confirm', p_orders: [...revisions.values()],
  })
  if (error) {
    console.error('Could not save Store Ops call batch', { code: error.code, mode: input.mode, count: revisions.size })
    return { ok: false, error: 'Could not save the batch. Try again or contact support if the problem continues.' }
  }
  if (!data?.ok) return { ok: false, error: data?.error ?? 'Could not verify the batch. Refresh and check the orders before trying again.' }
  for (const path of ['/dashboard/storekeeper', '/dashboard/storekeeper/open-orders', '/dashboard/storekeeper/assign-day', '/dashboard/storekeeper/opening-stock', '/dashboard/storekeeper/stock-out', '/dashboard/deliveries', '/dashboard/inbox/confirmations']) revalidatePath(path)
  return { ok: true, processed: data.processed, moved: data.moved, skipped: revisions.size - data.processed, toCall: data.toCall }
}
