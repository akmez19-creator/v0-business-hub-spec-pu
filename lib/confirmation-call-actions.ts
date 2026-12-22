'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { CALL_CHANNELS, CONFIRM_OUTCOMES, callReasonLabel, confirmationCallTime, nextConfirmRetry, nextUnansweredAttempt, scheduledCallRetry, stillToCall, type CallChannel, type ConfirmOutcome, type RetryCall, type UnansweredAttempt } from '@/lib/confirmation-calls'
import { muToday } from '@/lib/business-date'
import { confirmationLocationError, type ConfirmedLocation } from '@/lib/confirmation-location'
import { isAiAgent } from '@/lib/inbox-ai-agent/identity'
import { ADDRESS_CHECK_UNAVAILABLE, checkAddressShortcuts } from '@/lib/dispatch-address'
import { checkConfirmationShortcuts } from '@/lib/stock/confirmation-shortcut-review'
import { printedOnSheet } from '@/lib/rider-sheet-changes'
import type { AddressRevision } from '@/lib/delivery-address'

const ROLES = ['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office']

export type ConfirmCallInput = {
  deliveryId: string
  outcome: ConfirmOutcome
  receiptName?: string | null
  location?: ConfirmedLocation
  revision?: AddressRevision
  pinRequested?: boolean
  upsellOffered?: boolean
  upsellNote?: string | null
  hotlineGiven?: boolean
  note?: string | null
  reason?: string
  channel?: CallChannel
  expectedCallAt?: string | null
}

export async function recordAlreadyCalled(input: { deliveryId: string; day: string; updatedAt: string | null; expectedCallAt: string | null }): Promise<{ success?: true; error?: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  if (await isAiAgent(user.id)) return { error: 'Only approved staff can record an earlier confirmation.' }
  if (!input || typeof input.deliveryId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.deliveryId) || typeof input.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.day)) return { error: 'Refresh the order before saving.' }
  const db = createAdminClient()
  const { data: staff } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!staff || !ROLES.includes(staff.role) || (!staff.approved && staff.role !== 'admin')) return { error: 'Only approved staff can record an earlier confirmation.' }
  const review = await checkAddressShortcuts(db, [input.deliveryId])
  const reason = review.holds.get(input.deliveryId.toLowerCase())
  if (reason || review.unavailable) return { error: reason ?? ADDRESS_CHECK_UNAVAILABLE }
  const conflict = await checkConfirmationShortcuts(db, [input.deliveryId], 'single')
  if (conflict) return { error: conflict.error }
  const { data, error } = await db.rpc('record_already_called_for_round', {
    p_id: input.deliveryId, p_actor: user.id, p_day: input.day,
    p_expected_at: input.updatedAt, p_expected_call_at: input.expectedCallAt,
  })
  if (error || !data?.ok) return { error: data?.error ?? 'Could not save the earlier confirmation. Refresh and try again.' }
  revalidatePath('/dashboard/inbox/confirmations')
  revalidatePath('/dashboard/storekeeper/assign-day')
  revalidatePath('/dashboard/storekeeper/opening-stock')
  revalidatePath('/dashboard/storekeeper/stock-out')
  return { success: true }
}

export async function recordConfirmationCall(input: ConfirmCallInput): Promise<{ success?: true; warning?: string; error?: string; retryAt?: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, name, approved').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role) || (!profile.approved && profile.role !== 'admin') || await isAiAgent(user.id)) return { error: 'Only approved staff can record confirmation calls.' }
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.deliveryId ?? '') || !(CONFIRM_OUTCOMES as readonly string[]).includes(input.outcome)) return { error: 'Bad request' }

  const clip = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) || null : null
  const receiptName = clip(input.receiptName, 120)

  if (input.outcome === 'confirmed') {
    const { location, revision } = input
    const locationError = confirmationLocationError(location)
    if (!location || locationError) return { error: locationError ?? 'Confirm the delivery address first.' }
    if (!revision) return { error: 'Refresh this order before confirming.' }
    if (revision.day && revision.day < muToday()) return { error: 'The delivery date has passed. Check with Dispatch and update the delivery day before confirming.' }
    const { data, error } = await db.rpc('save_verified_delivery_address', {
      p_id: input.deliveryId, p_actor: user.id, p_locality: location.locality.trim(), p_detail: location.detail.trim(),
      p_expected_at: revision.updatedAt, p_expected_rider: revision.riderId, p_expected_day: revision.day,
      p_pin_conflict: location.pinConflict === true,
      p_call: { receipt_name: receiptName, pin_requested: !!input.pinRequested, upsell_offered: !!input.upsellOffered,
        upsell_note: clip(input.upsellNote, 300), hotline_given: !!input.hotlineGiven, note: clip(input.note, 500) },
    })
    if (error || !data?.ok) return { error: data?.error ?? 'Could not save the call and address. Refresh and try again.' }
    revalidatePath('/dashboard/inbox/confirmations')
    revalidatePath('/dashboard/deliveries/all')
    revalidatePath('/dashboard/storekeeper/assign-day')
  revalidatePath('/dashboard/storekeeper/opening-stock')
    revalidatePath('/dashboard/storekeeper/stock-out')
    return { success: true, ...(data.committed ? { warning: 'Address saved. This order is printed or loaded: tell dispatch and the rider about the change.' } : {}) }
  }

  const { outcome, reason, channel } = input
  const reasonLabel = callReasonLabel(outcome, reason)
  if (!reasonLabel) return { error: 'Choose a reason for this result.' }
  const note = clip(input.note, 500)
  if (reason === 'other' && !note) return { error: 'Add a call note to explain the other reason.' }
  if (outcome === 'no_answer' && (typeof channel !== 'string' || !Object.hasOwn(CALL_CHANNELS, channel))) return { error: 'Choose how you called.' }

  const [{ data: order, error: orderError }, { data: previous, error: previousError }] = await Promise.all([
    db.from('deliveries').select('id, status, rider_id, active_date, stock_out, picked_up_at').eq('id', input.deliveryId).maybeSingle(),
    db.from('order_confirmation_calls').select('outcome, attempts, retry_at, called_at, no_answer_history').eq('delivery_id', input.deliveryId).maybeSingle(),
  ])
  if (orderError || previousError) return { error: 'Could not load the order and its last call. Refresh and try again.' }
  if (!order || !['pending', 'assigned'].includes(order.status)) return { error: 'This order is no longer open.' }
  if (input.revision?.day !== order.active_date || (previous?.called_at ?? null) !== (input.expectedCallAt ?? null)) return { error: 'The order or its last call changed. Refresh before logging a new result.' }

  const now = Date.now()
  const last: RetryCall | null = previous && { outcome: previous.outcome, attempts: previous.attempts, calledAt: previous.called_at, retryAt: previous.retry_at }
  if (outcome === 'no_answer' && last?.outcome === 'no_answer' && !stillToCall(last, now)) {
    return { error: `Another unanswered attempt can be logged from ${confirmationCallTime(scheduledCallRetry(last)!)} (Mauritius time).` }
  }
  const attempts = outcome === 'no_answer' ? nextUnansweredAttempt(last, now) : 1
  const calledAt = new Date(now).toISOString()
  const retryAt = nextConfirmRetry(outcome, attempts, now)
  const data = {
    outcome,
    attempts,
    receipt_name: receiptName,
    pin_requested: !!input.pinRequested,
    upsell_offered: !!input.upsellOffered,
    upsell_note: clip(input.upsellNote, 300),
    hotline_given: !!input.hotlineGiven,
    note,
    result_reason: reason,
    retry_at: retryAt,
    called_by: user.id,
    called_by_name: (profile.name as string | null) ?? user.email ?? null,
    called_at: calledAt,
    ...(outcome === 'no_answer' && channel && reason ? {
      no_answer_history: [...(Array.isArray(previous?.no_answer_history) ? previous.no_answer_history as UnansweredAttempt[] : []), { at: calledAt, channel, reason, note }].slice(-12),
    } : {}),
  }
  const result = previous
    ? await db.from('order_confirmation_calls').update(data).eq('delivery_id', input.deliveryId).eq('called_at', previous.called_at).eq('outcome', previous.outcome).select('delivery_id').maybeSingle()
    : await db.from('order_confirmation_calls').insert({ delivery_id: input.deliveryId, ...data }).select('delivery_id').maybeSingle()
  if (result.error?.code === '23505' || (!result.error && !result.data)) return { error: 'Another result was saved first. Refresh before logging a new result.' }
  if (result.error) return { error: 'Could not save the call result. Try again.' }

  let warning: string | undefined
  // The client cancels on the call: the order is cancelled, so it leaves the rider's round, the results,
  // the Deliveries TV wall and the next day's sheets. Left open it was printed, loaded, found "not reached"
  // and postponed day after day (Nov 2026: ~260 such orders). An order that already left the store (printed,
  // loaded or picked up) is a physical parcel the van must bring back: only admin/manager cancels that one,
  // and the returns check keeps expecting the unit back.
  if (input.outcome === 'cancelled') {
    let handedOver = false
    if (order.rider_id) {
      const printed = order.active_date ? await printedOnSheet(db, input.deliveryId, order.active_date, order.rider_id) : null
      handedOver = Boolean(printed) || order.stock_out === true || Boolean(order.picked_up_at)
    }
    if (handedOver && !['admin', 'manager'].includes(profile.role)) {
      warning = 'This order is already printed or loaded for a rider, so it was not cancelled. Tell dispatch (admin or manager): the parcel has to come back.'
    } else {
      const reason = `Client cancelled on the confirmation call: ${reasonLabel}${note ? ` — ${note.slice(0, 200)}` : ''}`
      const { data: cancelled } = await db.from('deliveries').update({ status: 'cancelled', cancelled_at: calledAt, cancelled_by: user.id, cancel_reason: reason, updated_at: calledAt })
        .eq('id', input.deliveryId).in('status', ['pending', 'assigned']).eq('active_date', order.active_date).select('id').maybeSingle()
      if (cancelled) {
        await db.from('delivery_change_log').insert({ delivery_id: input.deliveryId, changed_by: user.id, field: 'status', old_value: order.status, new_value: 'cancelled', reason })
        if (handedOver) warning = 'Cancelled. The parcel was already printed or loaded: the rider must bring it back, and the returns check expects it.'
      } else {
        warning = 'The call was saved, but the order was not cancelled. Ask Dispatch to review it.'
      }
    }
  }
  revalidatePath('/dashboard/inbox/confirmations')
  revalidatePath('/dashboard/storekeeper/assign-day')
  revalidatePath('/dashboard/storekeeper/opening-stock')
  revalidatePath('/dashboard/storekeeper/stock-out')
  return { success: true, retryAt, ...(warning ? { warning } : {}) }
}
