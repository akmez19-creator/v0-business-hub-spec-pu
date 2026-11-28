import 'server-only'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { cancellationCase, summarizeCancellationReview, type CancellationOrder, type CancellationCase } from '@/lib/cancellation-review'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'

type Db = ReturnType<typeof createAdminClient>

export async function cancellationReviewAccess() {
  const client = await createClient()
  const { data: { user } } = await client.auth.getUser()
  if (!user) return { status: 401 } as const
  if (user.email?.toLowerCase() === AI_AGENT_EMAIL) return { status: 403 } as const
  const db = createAdminClient()
  const { data: profile, error } = await db.from('profiles').select('role, approved').eq('id', user.id).maybeSingle()
  if (error) return { status: 503 } as const
  if (!profile || !(profile.role === 'admin' || (profile.role === 'manager' && profile.approved))) return { status: 403 } as const
  return { status: 200, db } as const
}

export async function defaultCancellationReviewDay(db: Db) {
  const today = muToday()
  const { data, error } = await db.from('deliveries').select('active_date, order_confirmation_calls!inner()')
    .eq('order_confirmation_calls.outcome', 'cancelled').in('status', ['pending', 'assigned'])
    .gte('active_date', today).order('active_date').limit(1).maybeSingle()
  if (error) throw new Error('Could not find the next round with open cancellations')
  return data?.active_date ?? today
}

export async function loadCancellationReview(db: Db, day: string, detail = false) {
  const orders: CancellationOrder[] = []
  const callColumns = `outcome, result_reason, note${detail ? ', called_at' : ''}`
  const columns = `id, status, rider_id, stock_out, replacement_from_van, reschedule_stock_mode, no_stock, picked_up_at, cancel_reason, order_confirmation_calls(${callColumns}), cancel_call:order_confirmation_calls()${detail ? ', order_code, products, cancelled_at, stock_out_at, riders(name)' : ''}`
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from('deliveries').select(columns).eq('active_date', day)
      .eq('cancel_call.outcome', 'cancelled').or('status.eq.cancelled,cancel_call.not.is.null')
      .order('id').range(offset, offset + 499)
    if (error) throw new Error('Could not read cancellation records')
    orders.push(...((data ?? []) as unknown as CancellationOrder[]))
    if ((data?.length ?? 0) < 500) break
  }
  const openIds = new Set(orders.filter(row => row.status === 'pending' || row.status === 'assigned').map(row => row.id))
  const printed = new Set<string>()
  if (openIds.size) {
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await db.from('rider_sheet_issues').select('orders').eq('sheet_date', day).order('id').range(offset, offset + 499)
      if (error) throw new Error('Could not verify rider sheets for this round')
      for (const sheet of data ?? []) {
        if (!Array.isArray(sheet.orders)) continue
        for (const row of sheet.orders) if (openIds.has(row?.id)) printed.add(row.id)
      }
      if ((data?.length ?? 0) < 500) break
    }
  }
  const cases = orders.map(row => cancellationCase(row, printed.has(row.id))).filter((row): row is CancellationCase => row !== null)
  cases.sort((a, b) => Number(b.handoverFlag) - Number(a.handoverFlag) || Number(b.assigned) - Number(a.assigned) || (b.calledAt ?? b.cancelledAt ?? '').localeCompare(a.calledAt ?? a.cancelledAt ?? ''))
  return { day, summary: summarizeCancellationReview(cases), cases }
}
