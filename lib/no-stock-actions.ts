'use server'

import { createClient, createAdminClient } from '@/lib/supabase/server'
import { nextWorkingDay, type Holiday } from '@/lib/orders/quick-order'
import { z } from 'zod'

const cancellationInput = z.object({
  deliveryId: z.string().uuid(),
  date: z.string().date(),
  updatedAt: z.string().datetime({ offset: true }).nullable(),
})

export async function cancelNoStockDelivery(input: z.input<typeof cancellationInput>) {
  const parsed = cancellationInput.safeParse(input)
  if (!parsed.success) return { error: 'Invalid order details. Reload Stock Out and try again.' }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Sign in again to cancel this order.' }

  const db = createAdminClient()
  const { data, error } = await db.rpc('cancel_unissued_no_stock_delivery', {
    p_delivery_id: parsed.data.deliveryId,
    p_view_date: parsed.data.date,
    p_expected_updated_at: parsed.data.updatedAt,
    p_actor: user.id,
  })
  if (error) {
    console.error('[stock-out] No-stock cancellation failed', error.code)
    return { error: 'Could not cancel the order. Try again or contact Dispatch.' }
  }
  switch (data) {
    case 'cancelled': return { success: true }
    case 'forbidden': return { error: 'Only approved Store Ops staff can cancel no-stock orders.' }
    case 'stale': return { error: 'This order changed or is no longer eligible. Reload Stock Out before trying again.' }
    case 'stock_or_sheet': return { error: 'This order is on a rider sheet or has stock to account for. Ask Dispatch to review it.' }
    case 'payment_or_special': return { error: 'This order has a payment record or is not a standard sale. Ask Dispatch to review it.' }
    default: return { error: 'Could not cancel the order. Try again or contact Dispatch.' }
  }
}

/**
 * Stock Out "no stock" for a product: the orders were NOT loaded, so the client is not visited today. The orders
 * roll to the next working day (same as the no-stock outcome on the Results page) and leave today's rider lists,
 * sheets and counts. Un-flagging (stock found after all) brings them back onto today.
 */
export async function setNoStockAtOpening(input: { deliveryIds: string[]; date: string; flag: boolean }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) return { error: 'Not allowed' }
  if (!input.deliveryIds.length) return { success: true, movedTo: null }

  const now = new Date().toISOString()
  const { data: rows, error: loadError } = await db.from('deliveries').select('id, delivery_date, rescheduled_to, reschedule_reason, rider_id').in('id', input.deliveryIds).neq('status', 'cancelled')
  if (loadError) return { error: 'Could not check these orders. Reload Stock Out before trying again.' }
  if (!rows?.length) return { error: 'These orders are no longer available. Reload Stock Out.' }

  if (input.flag) {
    const { data: s } = await db.from('extension_settings').select('holidays').eq('id', 1).single()
    const holidays = Array.isArray(s?.holidays) ? (s!.holidays as Holiday[]) : []
    const next = nextWorkingDay(input.date, holidays)
    const reason = `Not loaded on ${input.date} (no stock at store)`
    for (const r of rows) {
      const { data: changed, error } = await db.from('deliveries').update({
        no_stock: true, no_stock_at: now, no_stock_by: user.id, stock_out: false, stock_out_at: null, stock_out_by: null, replacement_from_van: false, reschedule_stock_mode: null,
        rescheduled_to: next, reschedule_requested_to: null, reschedule_reason: reason, reschedule_by: user.id, reschedule_at: now,
        reschedule_validated_by: user.id, reschedule_validated_at: now, reschedule_declined_at: null, status_updated_at: now, updated_at: now,
      }).eq('id', r.id).neq('status', 'cancelled').select('id').maybeSingle()
      if (error || !changed) return { error: 'An order could not be postponed. Reload Stock Out and review its status.' }
      const { data: prior } = await db.from('delivery_attempts').select('attempt_no').eq('delivery_id', r.id).order('attempt_no', { ascending: false }).limit(1)
      await db.from('delivery_attempts').upsert({ delivery_id: r.id, attempt_no: (prior?.[0]?.attempt_no ?? 0) + 1, attempt_date: input.date, status: 'not_attempted', rider_id: r.rider_id, notes: reason }, { onConflict: 'delivery_id,attempt_no' })
    }
    // stock-out is NOT revalidated here: the storekeeper is mid-count on it and a forced refresh reset his screen
  // after every No-stock tap (owner, 6 Nov). His view updates locally; other roles' pages refresh.
  // No revalidatePath at all: every page that reads these rows is force-dynamic already, and any revalidation here
  // makes Next refetch the Stock Out page the storekeeper is standing on (the "refresh once more", 6 Nov).
    return { success: true, movedTo: next }
  }

  // Stock found after all: back onto today (only undo a reschedule this flag created).
  for (const r of rows) {
    const createdByFlag = typeof r.reschedule_reason === 'string' && r.reschedule_reason.startsWith(`Not loaded on ${input.date} (no stock at store)`)
    const { data: changed, error } = await db.from('deliveries').update({
      no_stock: false, no_stock_at: null, no_stock_by: null, status_updated_at: now, updated_at: now,
      ...(createdByFlag ? { rescheduled_to: r.delivery_date === input.date ? null : input.date, reschedule_reason: null } : {}),
    }).eq('id', r.id).neq('status', 'cancelled').select('id').maybeSingle()
    if (error || !changed) return { error: 'An order could not be updated. Reload Stock Out and review its status.' }
    if (createdByFlag) await db.from('delivery_attempts').delete().eq('delivery_id', r.id).eq('attempt_date', input.date).eq('status', 'not_attempted').like('notes', `Not loaded on ${input.date}%`)
  }
  // stock-out is NOT revalidated here: the storekeeper is mid-count on it and a forced refresh reset his screen
  // after every No-stock tap (owner, 6 Nov). His view updates locally; other roles' pages refresh.
  // No revalidatePath at all: every page that reads these rows is force-dynamic already, and any revalidation here
  // makes Next refetch the Stock Out page the storekeeper is standing on (the "refresh once more", 6 Nov).
  return { success: true, movedTo: null }
}
