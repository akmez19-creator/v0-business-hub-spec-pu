import { createAdminClient, createClient } from '@/lib/supabase/server'
import { ALREADY_CALLED_REASON, CONFIRM_OUTCOMES, confirmationQueueScope, isEarlierRoundConfirmation, type ConfirmOutcome } from '@/lib/confirmation-calls'
import { CONFIRMATION_TV_ROLES, RECAP_INTERVAL_MS, recordedCallReason, summarizeConfirmationQueue, summarizeConfirmationRounds, type ConfirmationRecap, type ConfirmationWallData, type TvCall, type ReasonKey } from '@/lib/confirmation-tv'

export const RECAP_KEY = 'confirmation-tv:recap:v1'
type Db = ReturnType<typeof createAdminClient>

export async function confirmationTvAccess() {
  const client = await createClient()
  const { data: { user } } = await client.auth.getUser()
  if (!user) return { status: 401 } as const
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).maybeSingle()
  if (!profile || !CONFIRMATION_TV_ROLES.includes(profile.role) || (!profile.approved && profile.role !== 'admin')) return { status: 403 } as const
  return { status: 200, db } as const
}

export async function readCallActivity(db: Db, start: string, end: string) {
  const outcomes = { confirmed: 0, no_answer: 0, callback: 0, cancelled: 0, wrong_number: 0 }
  const reasons: Record<ReasonKey, number> = { address: 0, timing: 0, price: 0, product: 0, contact: 0, callback: 0, changed_mind: 0, unspecified: 0 }
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from('order_confirmation_calls').select('outcome, note, result_reason').gte('called_at', start).lt('called_at', end).order('called_at').order('delivery_id').range(offset, offset + 499)
    if (error) throw error
    for (const row of data ?? []) {
      const outcome = row.outcome as ConfirmOutcome
      if (!CONFIRM_OUTCOMES.includes(outcome) || row.result_reason === ALREADY_CALLED_REASON) continue
      if (outcome === 'callback' && !row.result_reason && /^postponed to .*call the client again/i.test(row.note ?? '')) continue
      outcomes[outcome]++
      if (outcome !== 'confirmed') reasons[recordedCallReason(row.note, outcome, row.result_reason)]++
    }
    if ((data?.length ?? 0) < 500) break
  }
  return { outcomes, reasons }
}

export async function readConfirmationRecap(db: Db): Promise<ConfirmationRecap | null> {
  const { data, error } = await db.from('inbox_sync_state').select('cursor').eq('key', RECAP_KEY).maybeSingle()
  if (error || !data?.cursor) return null
  try { return JSON.parse(data.cursor) as ConfirmationRecap } catch { return null }
}

async function readConfirmationQueue(db: Db, now: number) {
  const { today, earliestDay, filter } = confirmationQueueScope(now)
  const base = () => db.from('deliveries').select('id, active_date, delivery_date, reschedule_at, locality, followup:order_confirmation_calls()').in('status', ['pending', 'assigned']).gte('active_date', earliestDay).in('followup.outcome', ['no_answer', 'callback']).or(filter).or('sales_type.is.null,sales_type.neq.refund').order('active_date').order('created_at').order('id')
  const [first, windowsResult] = await Promise.all([base().range(0, 799), db.from('locality_time_windows').select('localities(name)')])
  if (first.error) throw first.error
  if (windowsResult.error) throw windowsResult.error
  const orders = first.data ?? []
  for (let pageSize = orders.length; pageSize === 800;) {
    const { data, error } = await base().range(orders.length, orders.length + 799)
    if (error) throw error
    pageSize = data?.length ?? 0
    if (data) orders.push(...data)
  }
  const results = await Promise.all(Array.from({ length: Math.ceil(orders.length / 200) }, (_, i) => db.from('order_confirmation_calls').select('delivery_id, outcome, attempts, retry_at, called_at, result_reason, note').in('delivery_id', orders.slice(i * 200, (i + 1) * 200).map((row) => row.id))))
  const calls = new Map<string, { call: TvCall; activity?: ConfirmOutcome }>()
  for (const { data, error } of results) {
    if (error) throw error
    for (const row of data ?? []) {
      const outcome = row.outcome as ConfirmOutcome
      if (!CONFIRM_OUTCOMES.includes(outcome)) continue
      const called = Date.parse(row.called_at)
      const isReset = outcome === 'callback' && !row.result_reason && /^postponed to .*call the client again/i.test(row.note ?? '')
      calls.set(row.delivery_id, {
        call: { outcome, attempts: row.attempts, retryAt: row.retry_at, calledAt: row.called_at },
        activity: !isReset && row.result_reason !== ALREADY_CALLED_REASON && called >= now - RECAP_INTERVAL_MS && called < now ? outcome : undefined,
      })
    }
  }
  const names = new Set((windowsResult.data ?? []).map(({ localities }) => (localities as unknown as { name: string } | null)?.name?.trim().toLowerCase()).filter(Boolean))
  return { today, orders: orders.map((row) => {
    const record = calls.get(row.id)
    const earlierRound = isEarlierRoundConfirmation(record?.call, row.reschedule_at)
    return { day: row.active_date as string, hasWindow: names.has((row.locality ?? '').trim().toLowerCase()), postponed: Boolean(row.delivery_date && row.active_date !== row.delivery_date), ...record, ...(earlierRound ? { call: undefined } : {}) }
  }) }
}

export async function loadConfirmationWall(db: Db, now = Date.now()): Promise<ConfirmationWallData> {
  const { today, orders } = await readConfirmationQueue(db, now)
  return { updatedAt: new Date(now).toISOString(), today, rounds: summarizeConfirmationRounds(orders, today, now) }
}

export async function loadConfirmationTv(db: Db, now = Date.now()) {
  const updatedAt = new Date(now).toISOString()
  const [{ today, orders }, recent, recap] = await Promise.all([
    readConfirmationQueue(db, now),
    readCallActivity(db, new Date(now - RECAP_INTERVAL_MS).toISOString(), updatedAt),
    readConfirmationRecap(db),
  ])
  return { updatedAt, today, queue: summarizeConfirmationQueue(orders, today, now), recent: recent.outcomes, recap }
}
